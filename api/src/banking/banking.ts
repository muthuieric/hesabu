import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { Needs } from '../common/access';
import { Org, OwnerOnly, Zod, zDate, zId, zMoney, zOptional, zText } from '../common/http';
import { dec, str, sum } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { pastChoice } from '../expenses/history';
import { Expenses } from '../expenses/expenses';
import { Ledger } from '../ledger/ledger';
import { Payments } from '../payments/payments';

const zSigned = z.string().regex(/^-?\d{1,13}(\.\d{1,2})?$/, 'Enter an amount like "-1500.00"');
const Import = z.object({
  filename: zText(200),
  rows: z
    .array(
      z.object({
        date: zDate,
        description: zText(500),
        reference: zOptional(100),
        amount: zSigned.refine((a) => Number(a) !== 0, 'Cannot be zero'),
      }),
    )
    .min(1, 'The file has no transactions')
    .max(5000, 'Import at most 5,000 rows at a time'),
});
const Lines = z.object({ ...listFields, status: z.enum(['unmatched', 'matched', 'ignored']), side: z.enum(['in', 'out']).optional() });
const SORT = { date: 'b.line_date', description: 'lower(b.description)', amount: 'b.amount' };
const Match = z.object({
  pairs: z
    .array(
      z.object({
        bankLineId: zId,
        journalLineIds: z
          .array(z.string().regex(/^\d{1,18}$/))
          .min(1)
          .max(50),
      }),
    )
    .min(1)
    .max(200),
});
const Pay = z.object({
  contactId: zId,
  allocations: z
    .array(z.object({ documentId: zId, amount: zMoney }))
    .min(1)
    .max(50),
});
const Categorise = z.object({ lineIds: z.array(zId).min(1).max(200), accountId: zId, taxRateId: zId.nullable() });
const Clear = z.object({
  journalLineIds: z
    .array(z.string().regex(/^\d{1,18}$/))
    .min(1)
    .max(200),
});
const Reconcile = z.object({ date: zDate, balance: zSigned });

/** Ledger lines on an account the bank has not confirmed. Voided entries and their reversals cancel out, so both are left out. */
const OUTSTANDING = `
  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
  WHERE l.account_id = $1 AND e.reversal_of IS NULL
    AND NOT EXISTS (SELECT 1 FROM bank_cleared b WHERE b.journal_line_id = l.id)
    AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of = e.id)`;

@Injectable()
export class Banking {
  constructor(
    private readonly ledger: Ledger,
    private readonly payments: Payments,
    private readonly expenses: Expenses,
  ) {}

  /** Everything that changes matches on an account goes through this lock, one at a time. */
  async lockAccount(tx: Tx, id: string) {
    const a = (await tx.query(`SELECT id, name, code FROM accounts WHERE id = $1 AND subtype = 'bank' FOR NO KEY UPDATE`, [id])).rows[0];
    if (!a) throw new NotFoundException('Bank account not found.');
    return a as { id: string; name: string; code: string };
  }
  async reconciledTo(tx: Tx, accountId: string): Promise<string | null> {
    return (await tx.query('SELECT max(end_date) AS d FROM reconciliations WHERE account_id = $1', [accountId])).rows[0].d;
  }

  async import(tx: Tx, ctx: Ctx, accountId: string, b: z.infer<typeof Import>) {
    await this.lockAccount(tx, accountId);
    const done = await this.reconciledTo(tx, accountId);
    const seen = new Map<string, number>();
    const rows = b.rows.map((r, i) => {
      const amount = str(dec(r.amount));
      const key = JSON.stringify([r.date, amount, r.reference, r.description]);
      // M-Pesa gives a payment and its charge the same receipt number, and two equal rows can both be real.
      // So a row is a repeat only if everything matches, counting how many times it appears in the file.
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      return { ...r, amount, position: i, fingerprint: createHash('sha256').update(`${key}#${n}`).digest('hex') };
    });
    const fresh = rows.filter((r) => !done || r.date > done);
    const {
      rows: [imp],
    } = await tx.query('INSERT INTO bank_imports (org_id, account_id, filename, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [
      ctx.orgId,
      accountId,
      b.filename,
      ctx.userId,
    ]);
    const added =
      (
        await tx.query(
          `INSERT INTO bank_lines (org_id, account_id, import_id, line_date, position, description, reference, amount, fingerprint)
       SELECT $1, $2, $3, * FROM unnest($4::date[], $5::int[], $6::text[], $7::text[], $8::numeric[], $9::text[]) ON CONFLICT (org_id, account_id, fingerprint) DO NOTHING`,
          [
            ctx.orgId,
            accountId,
            imp.id,
            fresh.map((r) => r.date),
            fresh.map((r) => r.position),
            fresh.map((r) => r.description),
            fresh.map((r) => r.reference),
            fresh.map((r) => r.amount),
            fresh.map((r) => r.fingerprint),
          ],
        )
      ).rowCount ?? 0;
    const result = { id: imp.id, added, repeats: fresh.length - added, beforeReconciled: rows.length - fresh.length };
    if (added) await audit(tx, ctx, 'imported', 'bank statement', imp.id, { number: b.filename, added });
    else await tx.query('DELETE FROM bank_imports WHERE id = $1', [imp.id]);
    return result;
  }

  /** Statement lines still waiting to be dealt with, locked along with their account. */
  async open(tx: Tx, ids: string[]) {
    const find = () =>
      tx.query(
        `SELECT b.*, EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id) AS matched FROM bank_lines b WHERE b.id = ANY($1) ORDER BY b.line_date, b.position`,
        [ids],
      );
    const first = (await find()).rows;
    if (first.length !== new Set(ids).size) throw new NotFoundException('Statement line not found.');
    if (new Set(first.map((l) => l.account_id)).size !== 1) throw new BadRequestException('Choose lines from one account.');
    const account = await this.lockAccount(tx, first[0].account_id);
    const lines = (await find()).rows; // read again now that nobody else can change them
    if (lines.length !== first.length) throw new NotFoundException('Statement line not found.');
    if (lines.some((l) => l.matched)) throw new ConflictException('One of these is already matched.');
    if (lines.some((l) => l.is_ignored)) throw new ConflictException('One of these is ignored. Restore it first.');
    return { account, lines };
  }

  async match(tx: Tx, ctx: Ctx, pairs: z.infer<typeof Match>['pairs']) {
    const { account, lines } = await this.open(
      tx,
      pairs.map((p) => p.bankLineId),
    );
    for (const p of pairs) {
      const line = lines.find((l) => l.id === p.bankLineId);
      const found = (
        await tx.query(`SELECT l.id, l.debit - l.credit AS amount ${OUTSTANDING} AND l.id = ANY($2)`, [account.id, p.journalLineIds])
      ).rows;
      if (found.length !== new Set(p.journalLineIds).size)
        throw new ConflictException('One of those records is already matched or was voided.');
      const total = sum(found.map((f) => f.amount));
      if (!total.equals(line.amount))
        throw new BadRequestException(`The records add up to ${str(total)}, but the statement says ${line.amount}.`);
      for (const f of found)
        await tx.query('INSERT INTO bank_cleared (journal_line_id, org_id, bank_line_id, cleared_on, created_by) VALUES ($1,$2,$3,$4,$5)', [
          f.id,
          ctx.orgId,
          line.id,
          line.line_date,
          ctx.userId,
        ]);
    }
    await audit(tx, ctx, 'matched', 'bank lines', account.id, { count: pairs.length });
    return { matched: pairs.length };
  }

  private async clearEntry(tx: Tx, ctx: Ctx, entryId: string, line: { id: string; account_id: string; line_date: string }) {
    await tx.query(
      `INSERT INTO bank_cleared (journal_line_id, org_id, bank_line_id, cleared_on, created_by)
       SELECT id, $2, $3, $4, $5 FROM journal_lines WHERE entry_id = $1 AND account_id = $6`,
      [entryId, ctx.orgId, line.id, line.line_date, ctx.userId, line.account_id],
    );
  }

  /** Records the payment for an invoice or bill straight from the statement line, and matches it. */
  async pay(tx: Tx, ctx: Ctx, id: string, b: z.infer<typeof Pay>) {
    const {
      account,
      lines: [line],
    } = await this.open(tx, [id]);
    const amount = dec(line.amount);
    if (!sum(b.allocations.map((a) => a.amount)).equals(amount.abs()))
      throw new BadRequestException(`The amounts must add up to ${str(amount.abs())}.`);
    const p = await this.payments.create(tx, ctx, {
      kind: amount.isPositive() ? 'received' : 'made',
      contactId: b.contactId,
      date: line.line_date,
      accountId: account.id,
      method: /m-?pesa/i.test(account.name) ? 'mpesa' : 'bank',
      reference: line.reference,
      wht: '0',
      vatWithheld: '0',
      allocations: b.allocations,
    });
    await this.clearEntry(tx, ctx, p.entryId, line);
    return { number: p.number };
  }

  /** Records lines that are not an invoice or bill: charges, spending, transfers, owner's money and so on. */
  async categorise(tx: Tx, ctx: Ctx, b: z.infer<typeof Categorise>) {
    const { account, lines } = await this.open(tx, b.lineIds);
    const target = (await tx.query('SELECT id, type, subtype, system_key FROM accounts WHERE id = $1 AND is_active', [b.accountId]))
      .rows[0];
    if (!target || ['receivable', 'payable', 'stock'].includes(target.system_key) || target.id === account.id)
      throw new BadRequestException('Choose another active account. Customer and supplier payments go against an invoice or bill.');
    const spending = !target.system_key && (target.type === 'expense' || (target.type === 'asset' && target.subtype !== 'bank'));
    if (b.taxRateId && !(spending && lines.every((l) => dec(l.amount).isNegative())))
      throw new BadRequestException('VAT can only be split out of money you spent.');
    for (const line of lines) {
      const amount = dec(line.amount);
      let entryId: string;
      if (amount.isNegative() && spending) {
        entryId = (
          await this.expenses.create(tx, ctx, {
            date: line.line_date,
            payee: line.description.slice(0, 160),
            description: null,
            reference: line.reference,
            paidFromId: account.id,
            accountId: target.id,
            taxRateId: b.taxRateId,
            total: str(amount.abs()),
            fileIds: [],
          })
        ).entryId;
      } else {
        const side = (positive: boolean) => (positive ? { debit: amount.abs() } : { credit: amount.abs() });
        entryId = await this.ledger.post(tx, ctx, {
          date: line.line_date,
          memo: [line.description, line.reference].filter(Boolean).join(', ').slice(0, 300),
          sourceType: 'manual',
          lines: [
            { accountId: account.id, ...side(amount.isPositive()) },
            { accountId: target.id, ...side(!amount.isPositive()) },
          ],
        });
        await audit(tx, ctx, 'posted', 'journal', entryId);
      }
      await this.clearEntry(tx, ctx, entryId, line);
    }
    return { recorded: lines.length };
  }

  async position(tx: Tx, accountId: string, date: string) {
    const one = async (sql: string) => (await tx.query(sql, [accountId, date])).rows[0].v;
    return {
      ledger: str(
        dec(
          await one(
            'SELECT coalesce(sum(l.debit - l.credit),0) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = $1 AND e.entry_date <= $2',
          ),
        ),
      ),
      cleared: str(
        dec(
          await one(
            'SELECT coalesce(sum(l.debit - l.credit),0) AS v FROM bank_cleared c JOIN journal_lines l ON l.id = c.journal_line_id WHERE l.account_id = $1 AND c.cleared_on <= $2',
          ),
        ),
      ),
      unmatched: (await one(
        'SELECT count(*)::int AS v FROM bank_lines b WHERE account_id = $1 AND line_date <= $2 AND NOT is_ignored AND NOT EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id)',
      )) as number,
    };
  }
}

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !['ltd', 'limited', 'the', 'and', 'sample'].includes(w)),
  );
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

@Needs('banking')
@Controller('banking')
export class BankingController {
  constructor(
    private readonly db: Db,
    private readonly banking: Banking,
  ) {}

  @Cached()
  @Get()
  accounts(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT a.id, a.code, a.name,
              coalesce((SELECT sum(l.debit - l.credit) FROM journal_lines l WHERE l.account_id = a.id), 0)::numeric(18,2) AS balance,
              (SELECT count(*)::int FROM bank_lines b WHERE b.account_id = a.id AND NOT b.is_ignored AND NOT EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id)) AS unmatched,
              (SELECT max(line_date) FROM bank_lines b WHERE b.account_id = a.id) AS last_line,
              (SELECT max(end_date) FROM reconciliations r WHERE r.account_id = a.id) AS reconciled_to
       FROM accounts a WHERE a.subtype = 'bank' AND a.is_active ORDER BY a.code`,
          )
        ).rows,
    );
  }

  @Post(':id/import')
  import(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Import)) b: z.infer<typeof Import>) {
    return this.db.run(ctx, (tx) => this.banking.import(tx, ctx, id, b));
  }

  @Get(':id/imports')
  imports(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT i.id, i.filename, i.created_at, u.name AS "user", count(b.id)::int AS lines, count(c.bank_line_id)::int AS matched
       FROM bank_imports i JOIN users u ON u.id = i.created_by LEFT JOIN bank_lines b ON b.import_id = i.id
       LEFT JOIN (SELECT DISTINCT bank_line_id FROM bank_cleared) c ON c.bank_line_id = b.id
       WHERE i.account_id = $1 GROUP BY i.id, u.name ORDER BY i.created_at DESC LIMIT 20`,
            [id],
          )
        ).rows,
    );
  }

  @HttpCode(204)
  @Delete('imports/:id')
  undoImport(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const i = (await tx.query('SELECT * FROM bank_imports WHERE id = $1', [id])).rows[0];
      if (!i) throw new NotFoundException('Import not found.');
      await this.banking.lockAccount(tx, i.account_id);
      if ((await tx.query('SELECT 1 FROM bank_cleared c JOIN bank_lines b ON b.id = c.bank_line_id WHERE b.import_id = $1', [id])).rowCount)
        throw new ConflictException('Some of its lines are matched. Undo those matches first.');
      await tx.query('DELETE FROM bank_lines WHERE import_id = $1', [id]);
      await tx.query('DELETE FROM bank_imports WHERE id = $1', [id]);
      await audit(tx, ctx, 'removed', 'bank statement', id, { number: i.filename });
    });
  }

  /** One page of statement lines. Unmatched ones come with suggestions: records already in the books first, then unpaid documents. */
  @Get(':id/lines')
  lines(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query(new Zod(Lines)) q: z.infer<typeof Lines>) {
    const p = paging(q.page, q.size);
    const matched = 'EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id)';
    const where = new Where()
      .add('b.account_id = ?', id)
      .add({ unmatched: `NOT b.is_ignored AND NOT ${matched}`, matched, ignored: 'b.is_ignored' }[q.status])
      .search(q.q, ['b.description', 'b.reference'], 'abs(b.amount)')
      .dates('b.line_date', q.from, q.to);
    if (q.side) where.add(q.side === 'in' ? 'b.amount > 0' : 'b.amount < 0');
    return this.db.run(ctx, async (tx) => {
      const total = (await tx.query(`SELECT count(*)::int AS n FROM bank_lines b ${where}`, where.args)).rows[0].n;
      const rows = (
        await tx.query(
          `SELECT b.id, b.line_date, b.description, b.reference, b.amount,
                (SELECT string_agg(e.memo, '; ' ORDER BY e.entry_no) FROM bank_cleared c JOIN journal_lines l ON l.id = c.journal_line_id JOIN journal_entries e ON e.id = l.entry_id WHERE c.bank_line_id = b.id) AS matched_to
         FROM bank_lines b ${where} ${orderBy(SORT, q, 'b.line_date, b.position', 'b.line_date, b.position, b.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
          where.args,
        )
      ).rows;
      if (q.status !== 'unmatched' || !rows.length) return p.result(rows, total);

      const records = (
        await tx.query(
          `SELECT l.id, l.debit - l.credit AS amount, e.entry_date, e.memo, coalesce(p.reference, x.reference) AS reference ${OUTSTANDING.replace('WHERE', 'LEFT JOIN payments p ON p.entry_id = e.id LEFT JOIN expenses x ON x.entry_id = e.id WHERE')}
           AND (l.debit - l.credit) = ANY($2::numeric[])`,
          [id, rows.map((r) => r.amount)],
        )
      ).rows;
      const open = (
        await tx.query(
          `SELECT d.id, d.kind, d.number, d.reference, d.issue_date, d.due_date, d.contact_id, c.name AS contact, d.total - d.amount_paid AS balance
         FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.kind IN ('invoice','bill') AND d.status = 'posted' AND d.amount_paid < d.total AND d.currency = (SELECT currency FROM organizations WHERE id = d.org_id) ORDER BY d.due_date LIMIT 2000`,
        )
      ).rows;
      const before = await pastChoice(
        tx,
        rows.filter((r) => dec(r.amount).isNegative()).map((r) => r.description),
      );
      const used = new Set<string>();
      const same = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
      const suggest = (r: any) => {
        const record =
          records
            .filter(
              (c) =>
                !used.has(c.id) &&
                dec(c.amount).equals(r.amount) &&
                (same(c.reference, r.reference) || days(c.entry_date, r.line_date) <= 14),
            )
            .sort(
              (a, b) =>
                Number(same(b.reference, r.reference)) - Number(same(a.reference, r.reference)) ||
                days(a.entry_date, r.line_date) - days(b.entry_date, r.line_date),
            )[0] ?? null;
        if (record) used.add(record.id);
        const abs = dec(r.amount).abs(),
          text = `${r.description} ${r.reference ?? ''}`.toLowerCase(),
          has = words(text);
        const documents = open
          .filter(
            (d) =>
              d.kind === (dec(r.amount).isPositive() ? 'invoice' : 'bill') &&
              d.issue_date <= r.line_date &&
              dec(d.balance).greaterThanOrEqualTo(abs),
          )
          .map((d) => {
            const named = [...words(d.contact)].filter((w) => has.has(w)).length;
            const score =
              (text.includes(d.number.toLowerCase()) || (d.reference && d.reference.length > 3 && text.includes(d.reference.toLowerCase()))
                ? 8
                : 0) +
              (dec(d.balance).equals(abs) ? 4 : 0) +
              Math.min(named, 2) * 2;
            return { id: d.id, number: d.number, contactId: d.contact_id, contact: d.contact, balance: d.balance, score };
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, 30);
        return { record, documents, likely: (documents[0]?.score ?? 0) >= 4 && documents[0].score > (documents[1]?.score ?? 0) };
      };
      // Lines whose receipt number is already in the books choose first.
      const order = [...rows].sort(
        (a, b) => Number(records.some((c) => same(c.reference, b.reference))) - Number(records.some((c) => same(c.reference, a.reference))),
      );
      const made = new Map(order.map((r) => [r.id, suggest(r)]));
      return p.result(
        rows.map((r) => ({ ...r, ...made.get(r.id), before: before.get(r.description) ?? null })),
        total,
      );
    });
  }

  @Post('match')
  match(@Org() ctx: Ctx, @Body(new Zod(Match)) b: z.infer<typeof Match>) {
    return this.db.run(ctx, (tx) => this.banking.match(tx, ctx, b.pairs));
  }
  @Post('categorise')
  categorise(@Org() ctx: Ctx, @Body(new Zod(Categorise)) b: z.infer<typeof Categorise>) {
    return this.db.run(ctx, (tx) => this.banking.categorise(tx, ctx, b));
  }
  @Post('lines/:id/pay')
  pay(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Pay)) b: z.infer<typeof Pay>) {
    return this.db.run(ctx, (tx) => this.banking.pay(tx, ctx, id, b));
  }

  /** Undoes a match only. The payment or expense stays in the books. */
  @Post('lines/:id/unmatch')
  unmatch(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const l = (await tx.query('SELECT account_id FROM bank_lines WHERE id = $1', [id])).rows[0];
      if (!l) throw new NotFoundException('Statement line not found.');
      await this.banking.lockAccount(tx, l.account_id);
      if (!(await tx.query('DELETE FROM bank_cleared WHERE bank_line_id = $1', [id])).rowCount)
        throw new ConflictException('This line is not matched.');
      await audit(tx, ctx, 'undid match on', 'bank line', id);
      return { id };
    });
  }
  @Post('lines/:id/ignore')
  ignore(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.banking.open(tx, [id]);
      await tx.query('UPDATE bank_lines SET is_ignored = true WHERE id = $1', [id]);
      await audit(tx, ctx, 'ignored', 'bank line', id);
      return { id };
    });
  }
  @Post('lines/:id/restore')
  restore(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const l = (await tx.query('SELECT account_id, line_date FROM bank_lines WHERE id = $1 AND is_ignored', [id])).rows[0];
      if (!l) throw new NotFoundException('Statement line not found.');
      await this.banking.lockAccount(tx, l.account_id);
      const done = await this.banking.reconciledTo(tx, l.account_id);
      if (done && l.line_date <= done)
        throw new ConflictException(`This account is reconciled up to ${done}. Undo that reconciliation first.`);
      await tx.query('UPDATE bank_lines SET is_ignored = false WHERE id = $1', [id]);
      return { id };
    });
  }

  @Get(':id/outstanding')
  outstanding(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => ({
      waiting: (
        await tx.query(
          `SELECT l.id, e.id AS entry_id, e.entry_date, e.memo, l.debit - l.credit AS amount, count(*) OVER ()::int AS total ${OUTSTANDING} ORDER BY e.entry_date, e.entry_no LIMIT 500`,
          [id],
        )
      ).rows,
      byHand: (
        await tx.query(
          `SELECT l.id, e.id AS entry_id, e.entry_date, e.memo, l.debit - l.credit AS amount FROM bank_cleared c JOIN journal_lines l ON l.id = c.journal_line_id JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = $1 AND c.bank_line_id IS NULL AND c.cleared_on > coalesce((SELECT max(end_date) FROM reconciliations WHERE account_id = $1), '-infinity') ORDER BY e.entry_date LIMIT 500`,
          [id],
        )
      ).rows,
    }));
  }
  /** Ticks off records without a statement line, such as the opening balance or accounts kept by hand. */
  @Post(':id/clear')
  clear(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Clear)) b: z.infer<typeof Clear>) {
    return this.db.run(ctx, async (tx) => {
      await this.banking.lockAccount(tx, id);
      const r = await tx.query(
        `INSERT INTO bank_cleared (journal_line_id, org_id, cleared_on, created_by) SELECT l.id, $3, e.entry_date, $4 ${OUTSTANDING} AND l.id = ANY($2)`,
        [id, b.journalLineIds, ctx.orgId, ctx.userId],
      );
      if (r.rowCount !== new Set(b.journalLineIds).size)
        throw new ConflictException('One of those records is already matched or was voided.');
      await audit(tx, ctx, 'ticked off', 'bank records', id, { count: r.rowCount });
      return { cleared: r.rowCount };
    });
  }
  @Post(':id/unclear')
  unclear(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Clear)) b: z.infer<typeof Clear>) {
    return this.db.run(ctx, async (tx) => {
      await this.banking.lockAccount(tx, id);
      await tx.query(
        'DELETE FROM bank_cleared c USING journal_lines l WHERE l.id = c.journal_line_id AND l.account_id = $1 AND c.bank_line_id IS NULL AND l.id = ANY($2)',
        [id, b.journalLineIds],
      );
      await audit(tx, ctx, 'unticked', 'bank records', id);
      return { ok: true };
    });
  }

  @Get(':id/reconcile')
  status(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query(new Zod(z.object({ date: zDate }))) q: { date: string }) {
    return this.db.run(ctx, async (tx) => ({
      ...(await this.banking.position(tx, id, q.date)),
      history: (
        await tx.query(
          'SELECT r.id, r.end_date, r.balance, r.created_at, u.name AS "user" FROM reconciliations r JOIN users u ON u.id = r.created_by WHERE r.account_id = $1 ORDER BY r.end_date DESC LIMIT 24',
          [id],
        )
      ).rows,
    }));
  }
  @Post(':id/reconcile')
  reconcile(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Reconcile)) b: z.infer<typeof Reconcile>) {
    return this.db.run(ctx, async (tx) => {
      const account = await this.banking.lockAccount(tx, id);
      const done = await this.banking.reconciledTo(tx, id);
      if (done && b.date <= done) throw new ConflictException(`This account is already reconciled up to ${done}.`);
      const p = await this.banking.position(tx, id, b.date);
      if (p.unmatched)
        throw new ConflictException(
          `${p.unmatched} statement ${p.unmatched === 1 ? 'line is' : 'lines are'} still unmatched up to that date.`,
        );
      if (!dec(p.cleared).equals(b.balance))
        throw new ConflictException(
          `Confirmed records come to ${p.cleared}, which is ${str(dec(b.balance).minus(p.cleared).abs())} away from the statement.`,
        );
      await tx.query('INSERT INTO reconciliations (org_id, account_id, end_date, balance, created_by) VALUES ($1,$2,$3,$4,$5)', [
        ctx.orgId,
        id,
        b.date,
        b.balance,
        ctx.userId,
      ]);
      await audit(tx, ctx, 'reconciled', 'account', id, { number: account.name, date: b.date, balance: b.balance });
      return { ok: true };
    });
  }
  @OwnerOnly()
  @Post(':id/reconcile/undo')
  undo(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const account = await this.banking.lockAccount(tx, id);
      const r = await tx.query(
        'DELETE FROM reconciliations WHERE account_id = $1 AND end_date = (SELECT max(end_date) FROM reconciliations WHERE account_id = $1) RETURNING end_date',
        [id],
      );
      if (!r.rowCount) throw new NotFoundException('Nothing to undo.');
      await audit(tx, ctx, 'undid reconciliation of', 'account', id, { number: account.name, date: r.rows[0].end_date });
      return { ok: true };
    });
  }
}
