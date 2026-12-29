import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, Zod, zDate, zId, zMoney, zOptional, zText, zVoid } from '../common/http';
import { dec, Decimal, str, sum } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';

export interface Line {
  accountId: string;
  debit?: Decimal;
  credit?: Decimal;
  contactId?: string | null;
  description?: string | null;
  projectId?: string | null;
  locationId?: string | null;
}
export interface Entry {
  date: string;
  memo: string;
  lines: Line[];
  sourceType:
    | 'manual'
    | 'invoice'
    | 'bill'
    | 'payment'
    | 'expense'
    | 'credit_note'
    | 'payroll'
    | 'stock'
    | 'supplier_credit'
    | 'asset'
    | 'loan'
    | 'till'
    | 'opening';
  sourceId?: string;
  reversalOf?: string;
}

const Manual = z.object({
  date: zDate,
  memo: zText(300),
  locationId: zId.nullish(),
  lines: z
    .array(z.object({ accountId: zId, description: zOptional(300), debit: zMoney.default('0'), credit: zMoney.default('0') }))
    .min(2)
    .max(200),
});

/** The only place in the system that writes to the ledger. */
@Injectable()
export class Ledger {
  async post(tx: Tx, ctx: Ctx, e: Entry): Promise<string> {
    const zero = dec(0);
    const lines = e.lines
      .map((l) => ({ ...l, debit: l.debit ?? zero, credit: l.credit ?? zero }))
      .filter((l) => !l.debit.isZero() || !l.credit.isZero());
    if (lines.some((l) => !l.debit.isZero() && !l.credit.isZero()))
      throw new BadRequestException('Each line needs a debit or a credit, not both.');
    const debits = sum(lines.map((l) => l.debit));
    const credits = sum(lines.map((l) => l.credit));
    if (lines.length < 2 || !debits.equals(credits)) {
      throw new BadRequestException(`Debits (${str(debits)}) and credits (${str(credits)}) must be equal, on at least two lines.`);
    }
    const no = await nextNumber(tx, ctx.orgId, 'journal');
    const {
      rows: [entry],
    } = await tx.query(
      `INSERT INTO journal_entries (org_id, entry_no, entry_date, memo, source_type, source_id, reversal_of, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ctx.orgId, no, e.date, e.memo, e.sourceType, e.sourceId ?? null, e.reversalOf ?? null, ctx.userId],
    );
    for (const [i, l] of lines.entries()) {
      await tx.query(
        `INSERT INTO journal_lines (org_id, entry_id, line_no, account_id, contact_id, description, debit, credit, project_id, location_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          ctx.orgId,
          entry.id,
          i + 1,
          l.accountId,
          l.contactId ?? null,
          l.description ?? null,
          str(l.debit),
          str(l.credit),
          l.projectId ?? null,
          l.locationId ?? null,
        ],
      );
    }
    return entry.id;
  }

  /** Cancels an entry with an equal and opposite one. The original stays in the books. */
  async reverse(tx: Tx, ctx: Ctx, entryId: string, date: string): Promise<string> {
    const e = (await tx.query('SELECT * FROM journal_entries WHERE id = $1', [entryId])).rows[0];
    if (!e) throw new NotFoundException('Journal entry not found.');
    if (date < e.entry_date) throw new BadRequestException(`The date cannot be before the original (${e.entry_date}).`);
    const lines = (await tx.query('SELECT * FROM journal_lines WHERE entry_id = $1 ORDER BY line_no', [entryId])).rows;
    // Same lock as bank matching, so an entry cannot be matched and reversed at the same moment.
    await tx.query('SELECT 1 FROM accounts WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE', [lines.map((l) => l.account_id)]);
    if ((await tx.query('SELECT 1 FROM bank_cleared WHERE journal_line_id = ANY($1)', [lines.map((l) => l.id)])).rowCount) {
      throw new ConflictException('This is matched to a bank statement. Undo the match in Banking first.');
    }
    return this.post(tx, ctx, {
      date,
      memo: `Reversal: ${e.memo}`,
      sourceType: e.source_type,
      sourceId: e.source_id,
      reversalOf: e.id,
      lines: lines.map((l) => ({
        accountId: l.account_id,
        contactId: l.contact_id,
        description: l.description,
        projectId: l.project_id,
        locationId: l.location_id,
        debit: dec(l.credit),
        credit: dec(l.debit),
      })),
    });
  }

  async systemAccount(tx: Tx, key: string): Promise<string> {
    const r = await tx.query('SELECT id FROM accounts WHERE system_key = $1', [key]);
    if (!r.rowCount) throw new Error(`Missing system account ${key}`);
    return r.rows[0].id;
  }

  /** Checks that accounts exist, are active and are of an allowed kind. */
  async checkAccounts(
    tx: Tx,
    ids: string[],
    allowed: (a: { type: string; subtype: string; system_key: string | null }) => boolean,
    message: string,
  ) {
    const unique = [...new Set(ids)];
    const r = await tx.query('SELECT id, type, subtype, system_key FROM accounts WHERE id = ANY($1) AND is_active', [unique]);
    if (r.rowCount !== unique.length || !r.rows.every(allowed)) throw new BadRequestException(message);
  }
}

/** An entry typed by a person. Accounts that must agree with a list of their own, such as what customers owe, cannot be used here. */
export async function postManual(ledger: Ledger, tx: Tx, ctx: Ctx, b: z.infer<typeof Manual>) {
  await ledger.checkAccounts(
    tx,
    b.lines.map((l) => l.accountId),
    (a) => !['receivable', 'payable', 'stock', 'staff_loans'].includes(a.system_key ?? ''),
    'Use active accounts. Accounts Receivable, Accounts Payable, stock and staff loans change only through their own screens.',
  );
  if (b.locationId && !(await tx.query('SELECT 1 FROM locations WHERE id = $1', [b.locationId])).rowCount)
    throw new BadRequestException('Choose an active branch.');
  const id = await ledger.post(tx, ctx, {
    date: b.date,
    memo: b.memo,
    sourceType: 'manual',
    lines: b.lines.map((l) => ({
      accountId: l.accountId,
      description: l.description,
      debit: dec(l.debit),
      credit: dec(l.credit),
      locationId: b.locationId,
    })),
  });
  await audit(tx, ctx, 'posted', 'journal', id);
  return { id };
}

const List = z.object({ ...listFields, source: z.string().max(20).optional() });
const SORT = {
  number: 'e.entry_no',
  date: 'e.entry_date',
  memo: 'lower(e.memo)',
  source: 'e.source_type',
  by: 'lower(u.name)',
  total: 'x.total',
};

@Needs('accounting')
@Controller('journal')
export class JournalController {
  constructor(
    private readonly db: Db,
    private readonly ledger: Ledger,
  ) {}

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size),
      where = new Where().search(q.q, ['e.entry_no::text', 'e.memo'], 'x.total').dates('e.entry_date', q.from, q.to);
    if (q.source) where.add('e.source_type = ?', q.source);
    const from = `FROM journal_entries e JOIN users u ON u.id = e.created_by CROSS JOIN LATERAL (SELECT sum(debit) AS total FROM journal_lines l WHERE l.entry_id = e.id) x ${where}`;
    return this.db.run(ctx, async (tx) => {
      const rows = await tx.query(
        `SELECT e.id, e.entry_no, e.entry_date, e.memo, e.source_type, e.reversal_of, u.name AS created_by, x.total,
                EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of = e.id) AS reversed
         ${from} ${orderBy(SORT, q, 'e.entry_date DESC, e.entry_no DESC', 'e.entry_no DESC')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n);
    });
  }

  @Get(':id')
  one(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const e = (
        await tx.query(
          `SELECT e.id, e.entry_no, e.entry_date, e.memo, e.source_type, e.source_id, e.reversal_of, e.created_at, u.name AS created_by,
                EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of = e.id) AS reversed
         FROM journal_entries e JOIN users u ON u.id = e.created_by WHERE e.id = $1`,
          [id],
        )
      ).rows[0];
      if (!e) throw new NotFoundException('Journal entry not found.');
      const lines = await tx.query(
        `SELECT l.line_no, l.description, l.debit, l.credit, a.id AS account_id, a.code, a.name AS account, c.name AS contact
         FROM journal_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN contacts c ON c.id = l.contact_id
         WHERE l.entry_id = $1 ORDER BY l.line_no`,
        [id],
      );
      return { ...e, lines: lines.rows };
    });
  }

  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Manual)) b: z.infer<typeof Manual>) {
    return this.db.run(ctx, async (tx) => {
      const out = await tx.query(`SELECT id FROM accounts WHERE id = ANY($1) AND subtype = 'bank'`, [b.lines.map((l) => l.accountId)]),
        banks = new Set(out.rows.map((r) => r.id)),
        amount = sum(b.lines.filter((l) => banks.has(l.accountId)).map((l) => l.credit));
      return gate(tx, ctx, { kind: 'journal', area: 'accounting', amount, summary: `Journal: ${b.memo}`, payload: b }, () =>
        postManual(this.ledger, tx, ctx, b),
      );
    });
  }

  @Post(':id/reverse')
  reverse(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, async (tx) => {
      const e = (await tx.query('SELECT source_type, reversal_of FROM journal_entries WHERE id = $1', [id])).rows[0];
      if (!e) throw new NotFoundException('Journal entry not found.');
      if (e.source_type === 'till' || e.source_type === 'opening' || e.source_type === 'loan' || e.source_type === 'asset')
        throw new BadRequestException('Correct this on the screen it came from, so its list stays right.');
      if (e.source_type === 'stock') throw new BadRequestException('Make an opposite stock adjustment instead.');
      if (e.source_type !== 'manual')
        throw new BadRequestException(`Void the ${e.source_type.replace('_', ' ')} instead, so its status stays correct.`);
      if (e.reversal_of) throw new BadRequestException('This entry is already a reversal.');
      const rid = await this.ledger.reverse(tx, ctx, id, b.date);
      await audit(tx, ctx, 'reversed', 'journal', id);
      return { id: rid };
    });
  }
}
