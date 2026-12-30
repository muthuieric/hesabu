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
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { Org, Zod, zDate, zId, zOptional, zPercent, zPrice, zRate, zText, zVoid } from '../common/http';
import { dec, Decimal, lineAmounts, money, round2, str, sum } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { acceptOnPosting, release } from '../etims/accept';
import { queueForKra } from '../etims/queue';
import { Stock } from '../stock/stock';
import { Ledger, Line } from '../ledger/ledger';
import { Deposit, depositOf, depositParts, depositTotal, inForce, mayVoid, released, restPrice, waits } from './deposits';

const zKind = z.enum(['invoice', 'bill', 'quote', 'credit_note', 'order', 'supplier_credit']);
export type Kind = z.infer<typeof zKind>;
export const zLines = z
  .array(
    z.object({
      description: zText(300),
      quantity: zPrice.refine((q) => Number(q) > 0, 'Must be more than zero'),
      unitPrice: zPrice,
      discountPercent: zPercent.nullish(),
      accountId: zId,
      taxRateId: zId.nullable(),
      itemId: zId.nullish(),
      batch: zOptional(60),
      expiresOn: zDate.nullish(),
    }),
  )
  .min(1, 'Add at least one line')
  .max(200);
export const zDepositPercent = z.number().int('Use a whole number').min(1).max(90);
const Input = z
  .object({
    kind: zKind,
    sourceId: zId.nullish(),
    contactId: zId,
    issueDate: zDate,
    dueDate: zDate,
    reference: zOptional(100),
    notes: zOptional(1000),
    projectId: zId.nullish(),
    locationId: zId.nullish(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, 'Use a code like USD')
      .nullish(),
    fxRate: zRate.nullish(),
    etimsNo: zOptional(60),
    /** On a quote: how much of it the customer pays on accepting. */
    depositPercent: zDepositPercent.nullish(),
    lines: zLines,
  })
  .refine((d) => d.dueDate >= d.issueDate, 'The due date cannot be before the issue date');
type LineInput = z.infer<typeof zLines>[number];
export type DocumentInput = Omit<z.infer<typeof Input>, 'etimsNo' | 'lines'> & {
  etimsNo?: string | null;
  lines: (Omit<LineInput, 'batch'> & { batch?: string | null })[];
};
const List = z.object({
  ...listFields,
  kind: zKind,
  contactId: zId.optional(),
  size: z.coerce.number().int().min(1).max(500).optional(),
  status: z.enum(['draft', 'open', 'overdue', 'paid', 'void', 'issued', 'accepted', 'declined', 'expired']).optional(),
  today: zDate.optional(),
});

const SORT = {
  number: 'd.number',
  contact: 'lower(c.name)',
  date: 'd.issue_date',
  due: 'd.due_date',
  total: 'd.total * d.fx_rate',
  left: '(d.total - d.amount_paid) * d.fx_rate',
};
export const LABEL = {
  invoice: 'Invoice',
  bill: 'Bill',
  quote: 'Quote',
  credit_note: 'Credit note',
  order: 'Purchase order',
  supplier_credit: 'Supplier credit',
};
/** Kinds that deal with a supplier. */
const BUYING = ['bill', 'order', 'supplier_credit'];
const PREFIX = { invoice: 'INV', bill: 'BILL', quote: 'QUO', credit_note: 'CN', order: 'LPO', supplier_credit: 'SCN' };

/** Invoices, bills, quotes and credit notes have the same shape, so they share one implementation. */
@Injectable()
export class Documents {
  constructor(
    private readonly ledger: Ledger,
    private readonly stock: Stock,
  ) {}

  async save(tx: Tx, ctx: Ctx, b: DocumentInput, id?: string, deposit?: Deposit | null): Promise<string> {
    const contactKind = BUYING.includes(b.kind) ? 'supplier' : 'customer';
    const c = await tx.query('SELECT 1 FROM contacts WHERE id = $1 AND kind = $2', [b.contactId, contactKind]);
    if (!c.rowCount) throw new BadRequestException(`Choose a ${contactKind}.`);
    const items = new Map(
      (await tx.query('SELECT id, kind FROM items WHERE id = ANY($1) AND is_active', [b.lines.flatMap((l) => l.itemId ?? [])])).rows.map(
        (i) => [i.id as string, i.kind as string],
      ),
    );
    if (b.lines.some((l) => l.itemId && !items.has(l.itemId))) throw new BadRequestException('Choose an active product.');
    const stockAccount = await this.ledger.systemAccount(tx, 'stock');
    // Goods you buy to sell always go to the stock account, whatever the screen sent.
    const goods = (l: { itemId?: string | null }) => BUYING.includes(b.kind) && !!l.itemId && items.get(l.itemId) === 'stock';
    if (b.projectId && !(await tx.query('SELECT 1 FROM projects WHERE id = $1 AND is_active', [b.projectId])).rowCount)
      throw new BadRequestException('Choose an active project.');
    if (b.locationId && !(await tx.query('SELECT 1 FROM locations WHERE id = $1 AND is_active', [b.locationId])).rowCount)
      throw new BadRequestException('Choose an active branch.');
    const home = (await tx.query('SELECT currency FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].currency as string;
    const currency = b.currency ?? home,
      fx = currency === home ? '1' : b.fxRate;
    if (!fx) throw new BadRequestException(`Enter how much one ${currency} is worth in ${home}.`);
    if (!BUYING.includes(b.kind)) {
      await this.ledger.checkAccounts(
        tx,
        b.lines.map((l) => l.accountId),
        (a) => a.type === 'income' && !a.system_key,
        'Each line needs an active income account.',
      );
    } else {
      await this.ledger.checkAccounts(
        tx,
        b.lines.filter((l) => !goods(l)).map((l) => l.accountId),
        (a) => !a.system_key && (a.type === 'expense' || (a.type === 'asset' && a.subtype !== 'bank')),
        'Bill lines need an active expense or asset account.',
      );
    }
    if (b.sourceId) {
      const s = (await tx.query('SELECT kind, status, contact_id, currency, fx_rate FROM documents WHERE id = $1', [b.sourceId])).rows[0];
      const fits =
        s?.contact_id === b.contactId &&
        ((b.kind === 'credit_note' && s.kind === 'invoice' && s.status === 'posted') ||
          (b.kind === 'invoice' && s.kind === 'quote' && s.status !== 'draft') ||
          (b.kind === 'bill' && s.kind === 'order' && s.status !== 'draft') ||
          (b.kind === 'supplier_credit' && s.kind === 'bill' && s.status === 'posted'));
      if (!fits) throw new BadRequestException('The original document does not match.');
      if (!id && b.kind === 'invoice' && !deposit && inForce(await depositOf(tx, b.sourceId)))
        throw new ConflictException(
          'A deposit was invoiced for this quote. Open the quote and choose Create invoice, so that it is taken off.',
        );
      if (['credit_note', 'supplier_credit'].includes(b.kind) && (s.currency !== currency || !dec(s.fx_rate).equals(fx)))
        throw new BadRequestException('Use the same currency and exchange rate as the original.');
    }
    const rates = new Map((await tx.query('SELECT id, rate FROM tax_rates')).rows.map((r) => [r.id, r.rate as string]));
    const lines = b.lines.map((l) => {
      const rate = l.taxRateId ? rates.get(l.taxRateId) : '0';
      if (rate === undefined) throw new BadRequestException('Choose a valid tax rate.');
      const a = lineAmounts(l.quantity, l.unitPrice, rate, l.discountPercent ?? '0');
      return {
        ...l,
        accountId: goods(l) ? stockAccount : l.accountId,
        rate,
        ...a,
        baseNet: round2(a.net.times(fx)),
        baseTax: round2(a.tax.times(fx)),
      };
    });
    const subtotal = sum(lines.map((l) => l.net));
    const tax = sum(lines.map((l) => l.tax));
    const values = [
      b.contactId,
      b.issueDate,
      b.dueDate,
      b.reference,
      b.notes,
      str(subtotal),
      str(tax),
      str(subtotal.plus(tax)),
      b.projectId ?? null,
      currency,
      fx,
      str(sum(lines.flatMap((l) => [l.baseNet, l.baseTax]))),
      b.kind === 'bill' || b.kind === 'supplier_credit' ? (b.etimsNo ?? null) : null,
      b.locationId ?? null,
      b.kind === 'quote' ? (b.depositPercent ?? null) : null,
    ];
    if (id) {
      const d = await this.lock(tx, id);
      if (d.status !== 'draft') throw new ConflictException('Only drafts can be edited. Void it and create a new one.');
      if (d.kind !== b.kind) throw new BadRequestException('The type cannot be changed.');
      await tx.query(
        'UPDATE documents SET contact_id=$2, issue_date=$3, due_date=$4, reference=$5, notes=$6, subtotal=$7, tax_total=$8, total=$9, project_id=$10, currency=$11, fx_rate=$12, base_total=$13, etims_no=$14, location_id=$15, deposit_percent=$16 WHERE id=$1',
        [id, ...values],
      );
      await tx.query('DELETE FROM document_lines WHERE document_id = $1', [id]);
    } else {
      id = (
        await tx.query(
          `INSERT INTO documents (org_id, kind, created_by, source_id, contact_id, issue_date, due_date, reference, notes, subtotal, tax_total, total, project_id, currency, fx_rate, base_total, etims_no, location_id, deposit_percent, deposit_invoice_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
          [ctx.orgId, b.kind, ctx.userId, b.sourceId ?? null, ...values, deposit?.id ?? null],
        )
      ).rows[0].id as string;
    }
    for (const [i, l] of lines.entries()) {
      await tx.query(
        `INSERT INTO document_lines (org_id, document_id, line_no, description, quantity, unit_price, account_id, tax_rate_id, tax_rate, net, tax, base_net, base_tax, item_id, discount_percent, batch, expires_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          ctx.orgId,
          id,
          i + 1,
          l.description,
          l.quantity,
          l.unitPrice,
          l.accountId,
          l.taxRateId,
          l.rate,
          str(l.net),
          str(l.tax),
          str(l.baseNet),
          str(l.baseTax),
          l.itemId ?? null,
          l.discountPercent ?? '0',
          l.itemId ? (l.batch ?? null) : null,
          l.itemId ? (l.expiresOn ?? null) : null,
        ],
      );
    }
    await audit(tx, ctx, 'saved draft', b.kind, id);
    return id;
  }

  /** Gives the document its number and writes it to the ledger. */
  async post(tx: Tx, ctx: Ctx, id: string, o: { paidNow?: boolean; opening?: boolean } = {}) {
    const d = await this.lock(tx, id);
    if (d.status !== 'draft') throw new ConflictException('This has already been posted.');
    const total = dec(d.base_total);
    if (total.isZero()) throw new BadRequestException('The total must be more than zero.');
    const kind = d.kind as Kind;
    const number = `${PREFIX[kind]}-${String(await nextNumber(tx, ctx.orgId, kind)).padStart(5, '0')}`;

    if (kind === 'quote' || kind === 'order') {
      await tx.query(`UPDATE documents SET status = 'issued', number = $2 WHERE id = $1`, [id, number]);
      await audit(tx, ctx, 'issued', kind, id, { number });
      return { id, number };
    }

    if (kind === 'invoice' && !o.paidNow && !o.opening) await this.checkCredit(tx, ctx, d);

    const byAccount = new Map<string, Decimal>();
    for (const l of (await tx.query('SELECT account_id, base_net AS net FROM document_lines WHERE document_id = $1 ORDER BY line_no', [id]))
      .rows) {
      byAccount.set(l.account_id, (byAccount.get(l.account_id) ?? dec(0)).plus(l.net));
    }
    let amounts = [...byAccount].map(([accountId, amount]) => ({ accountId, amount }));
    const net = sum(amounts.map((a) => a.amount)),
      tax = total.minus(net);
    const held = (await waits(tx, d)) || d.deposit_invoice_id ? await this.ledger.systemAccount(tx, 'customer_deposits') : null;
    // A deposit is not income yet, and neither is money given back out of one.
    if (held && !d.deposit_invoice_id) amounts = [{ accountId: held, amount: net }];
    const earned = held && d.deposit_invoice_id ? await released(tx, d.deposit_invoice_id) : [];
    const moves = await this.stock.plan(tx, d);
    const lines: Line[] =
      kind === 'invoice'
        ? [
            { accountId: await this.ledger.systemAccount(tx, 'receivable'), contactId: d.contact_id, debit: total },
            ...amounts.map((a) => ({ accountId: a.accountId, credit: a.amount })),
            { accountId: await this.ledger.systemAccount(tx, 'vat_output'), credit: tax },
            // The deposit was invoiced and taxed before. Now that the work is done, it becomes income.
            ...(earned.length ? [{ accountId: held!, debit: sum(earned.map((e) => e.net)) }] : []),
            ...earned.map((e) => ({ accountId: e.account_id, credit: dec(e.net) })),
          ]
        : kind === 'credit_note'
          ? [
              ...amounts.map((a) => ({ accountId: a.accountId, debit: a.amount })),
              { accountId: await this.ledger.systemAccount(tx, 'vat_output'), debit: tax },
              { accountId: await this.ledger.systemAccount(tx, 'receivable'), contactId: d.contact_id, credit: total },
            ]
          : kind === 'supplier_credit'
            ? [
                { accountId: await this.ledger.systemAccount(tx, 'payable'), contactId: d.contact_id, debit: total },
                ...amounts.map((a) => ({ accountId: a.accountId, credit: a.amount })),
                { accountId: await this.ledger.systemAccount(tx, 'vat_input'), credit: tax },
              ]
            : [
                ...amounts.map((a) => ({ accountId: a.accountId, debit: a.amount })),
                { accountId: await this.ledger.systemAccount(tx, 'vat_input'), debit: tax },
                { accountId: await this.ledger.systemAccount(tx, 'payable'), contactId: d.contact_id, credit: total },
              ];
    const entryId = await this.ledger.post(tx, ctx, {
      date: d.issue_date,
      memo: `${LABEL[kind]} ${number}, ${d.contact}`,
      sourceType: kind,
      sourceId: id,
      lines: [...lines, ...(await this.stock.costLines(tx, kind, moves, id))].map((l) => ({
        ...l,
        projectId: d.project_id,
        locationId: d.location_id,
      })),
    });
    await this.stock.record(tx, ctx, moves, {
      date: d.issue_date,
      note: `${LABEL[kind]} ${number}`,
      documentId: id,
      entryId,
      reason: kind,
    });
    await tx.query(`UPDATE documents SET status = 'posted', number = $2, entry_id = $3 WHERE id = $1`, [id, number, entryId]);
    if (!o.opening) await queueForKra(tx, ctx, d);
    if (kind === 'bill' || kind === 'supplier_credit') await acceptOnPosting(tx, ctx, id);
    await audit(tx, ctx, 'posted', kind, id, { number });
    return { id, number };
  }

  /** An unpaid invoice or bill from before the business used Hesabu. Its VAT and its income are in the old books, so it goes against Opening Balances. */
  async opening(
    tx: Tx,
    ctx: Ctx,
    b: { kind: 'invoice' | 'bill'; contactId: string; issued: string; due: string; number: string; amount: string; accountId: string },
  ) {
    const home = (await tx.query('SELECT currency FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].currency;
    const id = (
      await tx.query(
        `INSERT INTO documents (org_id, kind, created_by, contact_id, issue_date, due_date, reference, subtotal, total, base_total, currency) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$8,$9) RETURNING id`,
        [ctx.orgId, b.kind, ctx.userId, b.contactId, b.issued, b.due, b.number, b.amount, home],
      )
    ).rows[0].id as string;
    await tx.query(
      `INSERT INTO document_lines (org_id, document_id, line_no, description, quantity, unit_price, account_id, net, tax, base_net) VALUES ($1,$2,1,$3,1,$4,$5,$4,0,$4)`,
      [ctx.orgId, id, `Still owed on ${b.number}, from before Hesabu`, b.amount, b.accountId],
    );
    return this.post(tx, ctx, id, { opening: true });
  }

  /** What a customer already owes, plus this invoice, against the limit set for them. An owner may go over it. */
  private async checkCredit(tx: Tx, ctx: Ctx, d: any) {
    const c = (await tx.query('SELECT name, credit_limit FROM contacts WHERE id = $1 FOR NO KEY UPDATE', [d.contact_id])).rows[0];
    if (c.credit_limit === null || ctx.role === 'owner') return;
    const owes = dec(
      (
        await tx.query(
          `SELECT coalesce(sum(CASE WHEN kind = 'invoice' THEN base_total - base_paid ELSE base_paid - base_total END), 0) AS v FROM documents WHERE contact_id = $1 AND status = 'posted' AND kind IN ('invoice','credit_note')`,
          [d.contact_id],
        )
      ).rows[0].v,
    );
    if (owes.plus(d.base_total).greaterThan(c.credit_limit))
      throw new ConflictException(
        `${c.name} already owes ${str(owes)}, and this would pass their credit limit of ${str(dec(c.credit_limit))}. Only an owner can go over it.`,
      );
  }

  async void(tx: Tx, ctx: Ctx, id: string, date: string) {
    const d = await this.lock(tx, id);
    if (d.status !== 'posted') throw new ConflictException('Only posted documents can be voided.');
    if ((await tx.query('SELECT 1 FROM etims_submissions WHERE document_id = $1', [id])).rowCount) {
      throw new ConflictException(
        d.kind === 'invoice'
          ? 'KRA does not allow sent invoices to be cancelled. Create a credit note for it instead.'
          : 'KRA does not allow sent credit notes to be cancelled.',
      );
    }
    await mayVoid(tx, d);
    await release(tx, 'document_id', id);
    if (!dec(d.amount_paid).isZero()) throw new ConflictException('This has payments or credits against it. Undo those first.');
    // Otherwise a report for a date in between would show the payment but not what it paid for.
    const last = (
      await tx.query(
        `SELECT greatest((SELECT max(r.entry_date) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id JOIN journal_entries r ON r.reversal_of = p.entry_id WHERE pa.document_id = $1),
                       (SELECT max(removed_on) FROM credit_applications WHERE credit_id = $1 OR invoice_id = $1)) AS d`,
        [id],
      )
    ).rows[0].d;
    if (last && date < last) throw new BadRequestException(`Use ${last} or later, which is when its last payment or credit was undone.`);
    const entryId = await this.ledger.reverse(tx, ctx, d.entry_id, date);
    await this.stock.undo(tx, ctx, id, entryId, date, `Void ${d.number}`);
    // Hours and expenses on it can be billed again.
    await tx.query('UPDATE time_entries SET document_id = NULL WHERE document_id = $1', [id]);
    await tx.query('DELETE FROM expenses_billed WHERE document_id = $1', [id]);
    await tx.query(`UPDATE documents SET status = 'void' WHERE id = $1`, [id]);
    await audit(tx, ctx, 'voided', d.kind, id, { number: d.number });
    return { id };
  }

  async setQuoteStatus(tx: Tx, ctx: Ctx, id: string, status: 'accepted' | 'declined') {
    const d = await this.lock(tx, id);
    if (!['quote', 'order'].includes(d.kind) || d.status === 'draft')
      throw new BadRequestException('Only issued quotes and orders can be accepted or declined.');
    if ((await tx.query(`SELECT 1 FROM documents WHERE source_id = $1 AND kind = 'invoice' AND status <> 'void'`, [id])).rowCount)
      throw new ConflictException('This quote already has an invoice.');
    if (
      status === 'declined' &&
      (await tx.query(`SELECT 1 FROM documents WHERE source_id = $1 AND kind = 'bill' AND status <> 'void'`, [id])).rowCount
    )
      throw new ConflictException('This order already has a bill.');
    const deposit = status === 'declined' && d.kind === 'quote' ? await depositOf(tx, id) : null;
    if (deposit && dec(deposit.credited).lessThan(deposit.total))
      throw new ConflictException(`Deposit invoice ${deposit.number} was made for this quote. Void or credit it first.`);
    await tx.query('UPDATE documents SET status = $2 WHERE id = $1', [id, status]);
    await audit(tx, ctx, status, d.kind === 'order' ? 'purchase order' : 'quote', id, { number: d.number });
    return { id };
  }

  /** Makes the invoice for a deposit on a quote, and posts it. The money may be on its way already, or the customer pays it like any other invoice. */
  async deposit(tx: Tx, ctx: Ctx, id: string, b: { date: string; dueDays?: number; percent?: number | null; paidNow?: boolean }) {
    const d = await this.lock(tx, id);
    if (d.kind !== 'quote' || !['issued', 'accepted'].includes(d.status))
      throw new BadRequestException('A deposit can only be taken on an issued quote.');
    if ((await tx.query(`SELECT 1 FROM documents WHERE source_id = $1 AND kind = 'invoice' AND status <> 'void'`, [id])).rowCount)
      throw new ConflictException('This quote already has an invoice.');
    const old = await depositOf(tx, id);
    if (old) throw new ConflictException(`Deposit invoice ${old.number} was already made for this quote.`);
    const percent = b.percent ?? d.deposit_percent;
    if (!percent) throw new BadRequestException('Choose how much of the quote to ask for.');
    const lines = (await tx.query('SELECT * FROM document_lines WHERE document_id = $1 ORDER BY line_no', [id])).rows,
      parts = depositParts(lines, percent);
    if (!parts.length) throw new BadRequestException('This quote is too small for a deposit.');
    if (d.status === 'issued') await this.setQuoteStatus(tx, ctx, id, 'accepted');
    const names = new Map(
      (await tx.query('SELECT id, name FROM accounts WHERE id = ANY($1)', [parts.map((p) => p.accountId)])).rows.map((a) => [a.id, a.name]),
    );
    const invoice = await this.save(tx, ctx, {
      kind: 'invoice',
      contactId: d.contact_id,
      issueDate: b.date,
      dueDate: addDays(b.date, b.dueDays ?? 0),
      reference: d.number,
      notes: null,
      projectId: d.project_id,
      locationId: d.location_id,
      currency: d.currency,
      fxRate: dec(d.fx_rate).toString(),
      lines: parts.map((p) => ({
        description: `${percent}% deposit on quote ${d.number}${parts.length > 1 ? `, ${names.get(p.accountId)} at ${dec(p.rate).toString()}% VAT` : ''}`,
        quantity: '1',
        unitPrice: str(p.net),
        accountId: p.accountId,
        taxRateId: p.taxRateId,
      })),
    });
    await tx.query('UPDATE documents SET deposit_for = $2, deposit_percent = $3 WHERE id = $1', [invoice, id, percent]);
    return this.post(tx, ctx, invoice, { paidNow: b.paidNow });
  }

  /** Copies a quote into a draft invoice, less any deposit, or an order into a draft bill. An order can be billed in parts, so it can have several bills. */
  async convert(tx: Tx, ctx: Ctx, id: string, date: string, dueDays: number) {
    await this.setQuoteStatus(tx, ctx, id, 'accepted');
    const d = await this.lock(tx, id),
      order = d.kind === 'order';
    const lines = (await tx.query('SELECT * FROM document_lines WHERE document_id = $1 ORDER BY line_no', [id])).rows;
    const deposit = order ? null : inForce(await depositOf(tx, id)),
      off = deposit?.percent ?? 0;
    return {
      id: await this.save(
        tx,
        ctx,
        {
          kind: order ? 'bill' : 'invoice',
          etimsNo: null,
          sourceId: id,
          contactId: d.contact_id,
          issueDate: date,
          dueDate: addDays(date, dueDays),
          reference: order ? null : d.number,
          notes:
            [deposit && `Less the ${off}% deposit of ${d.currency} ${money(deposit.total)} on invoice ${deposit.number}.`, d.notes]
              .filter(Boolean)
              .join('\n') || null,
          projectId: d.project_id,
          locationId: d.location_id,
          currency: d.currency,
          fxRate: dec(d.fx_rate).toString(),
          lines: lines.map((l) => ({
            description: deposit ? `${l.description.slice(0, 275)} (remaining ${100 - off}%)` : l.description,
            quantity: l.quantity,
            unitPrice: deposit ? restPrice(l, off) : l.unit_price,
            accountId: l.account_id,
            taxRateId: l.tax_rate_id,
            itemId: l.item_id,
            discountPercent: l.discount_percent,
            batch: l.batch,
            expiresOn: l.expires_on,
          })),
        },
        undefined,
        deposit,
      ),
    };
  }

  /** Everything needed to show or print one document. */
  async read(tx: Tx, id: string) {
    const d = (
      await tx.query(
        `SELECT d.id, d.kind, d.number, d.status, d.contact_id, d.issue_date, d.due_date, d.reference, d.notes, d.subtotal, d.tax_total, d.total,
              d.currency, d.fx_rate, d.base_total, d.project_id, (SELECT name FROM projects WHERE id = d.project_id) AS project, d.location_id, (SELECT name FROM locations WHERE id = d.location_id) AS location,
              d.amount_paid, d.total - d.amount_paid AS balance, d.entry_id, d.etims_no, d.etims_exempt, d.source_id, s.number AS source_number, s.kind AS source_kind,
              d.deposit_percent, d.deposit_for, (SELECT q.number FROM documents q WHERE q.id = d.deposit_for) AS deposit_for_number,
              (SELECT json_build_object('id', x.id, 'number', x.number, 'total', x.total::text, 'percent', x.deposit_percent) FROM documents x WHERE x.id = d.deposit_invoice_id) AS deposit_off,
              c.name AS contact, c.email, c.phone, c.tax_pin, c.address,
              (SELECT json_build_object('status', q.status, 'error', q.error, 'environment', q.environment, 'receipt_no', q.receipt_no, 'internal_data', q.internal_data,
                 'signature', q.signature, 'signed_at', q.signed_at, 'scu_id', q.scu_id, 'qr_url', q.qr_url) FROM etims_submissions q WHERE q.document_id = d.id) AS etims,
              (SELECT i.id FROM documents i WHERE i.source_id = d.id AND i.kind = 'invoice' AND i.status <> 'void') AS invoice_id,
              (SELECT json_agg(json_build_object('id', i.id, 'number', i.number, 'status', i.status) ORDER BY i.created_at) FROM documents i WHERE i.source_id = d.id AND i.kind = 'bill') AS bills
       FROM documents d JOIN contacts c ON c.id = d.contact_id LEFT JOIN documents s ON s.id = d.source_id WHERE d.id = $1`,
        [id],
      )
    ).rows[0];
    if (!d) throw new NotFoundException('Not found.');
    const lines = (
      await tx.query(
        `SELECT l.id, l.description, l.quantity, l.unit_price, l.account_id, a.name AS account, l.tax_rate_id, l.tax_rate, l.net, l.tax, l.item_id, l.discount_percent, l.batch, l.expires_on, (SELECT track_batches FROM items WHERE id = l.item_id) AS track_batches
       FROM document_lines l JOIN accounts a ON a.id = l.account_id WHERE l.document_id = $1 ORDER BY l.line_no`,
        [id],
      )
    ).rows;
    const deposit = d.kind === 'quote' ? await depositOf(tx, id) : null;
    return {
      ...d,
      lines,
      /** The deposit invoice of a quote, when there is one, and what the customer is asked for on accepting. */
      deposit,
      deposit_total: deposit ? deposit.total : d.kind === 'quote' && d.deposit_percent ? str(depositTotal(lines, d.deposit_percent)) : null,
    };
  }

  async lock(tx: Tx, id: string) {
    const d = (
      await tx.query(
        'SELECT d.*, c.name AS contact FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1 FOR UPDATE OF d',
        [id],
      )
    ).rows[0];
    if (!d) throw new NotFoundException('Not found.');
    return d;
  }
}

export const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const Convert = z.object({ date: zDate, dueDays: z.number().int().min(0).max(365) });
const TakeDeposit = Convert.extend({ percent: zDepositPercent });

@Needs('sales', 'purchases')
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly db: Db,
    private readonly docs: Documents,
  ) {}

  /** What deals with a supplier belongs to purchases, and everything else to sales. */
  private async mine(tx: Tx, ctx: Ctx, id: string, level: 'view' | 'edit') {
    const d = (await tx.query('SELECT kind FROM documents WHERE id = $1', [id])).rows[0];
    if (!d) throw new NotFoundException('Not found.');
    need(ctx, areaOf(d.kind), level);
  }

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    need(ctx, areaOf(q.kind), 'view');
    const p = paging(q.page, q.size),
      today = q.today ?? new Date().toISOString().slice(0, 10);
    const where = new Where()
      .add('d.kind = ?', q.kind)
      .search(q.q, ['d.number', 'd.reference', 'c.name'], 'd.total')
      .dates('d.issue_date', q.from, q.to);
    if (q.contactId) where.add('d.contact_id = ?', q.contactId);
    // A quote nobody answered in time is not waiting any more.
    if (q.kind === 'quote' && (q.status === 'issued' || q.status === 'expired'))
      where.add(`d.status = 'issued' AND d.due_date ${q.status === 'issued' ? '>=' : '<'} ?`, today);
    else if (q.status && ['draft', 'void', 'issued', 'accepted', 'declined'].includes(q.status)) where.add('d.status = ?', q.status);
    if (q.status === 'open' || q.status === 'overdue') where.add(`d.status = 'posted' AND d.amount_paid < d.total`);
    if (q.status === 'overdue') where.add('d.due_date < ?', today);
    if (q.status === 'paid') where.add(`d.status = 'posted' AND d.amount_paid = d.total`);
    const from = `FROM documents d JOIN contacts c ON c.id = d.contact_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const n = (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n;
      const rows = await tx.query(
        `SELECT d.id, d.kind, d.number, d.status, d.issue_date, d.due_date, d.reference, d.currency, d.fx_rate, d.subtotal, d.total, d.amount_paid, d.total - d.amount_paid AS balance,
                (SELECT coalesce(sum(l.net), 0) FROM document_lines l WHERE l.document_id = d.id AND l.tax > 0) AS taxed, c.id AS contact_id, c.name AS contact
         ${from} ${orderBy(SORT, q, 'd.issue_date DESC, d.created_at DESC', 'd.created_at DESC, d.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, n);
    });
  }

  @Get(':id')
  one(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'view');
      const d = await this.docs.read(tx, id);
      const payments = await tx.query(
        `SELECT p.id, p.number, p.payment_date, p.method, p.reference, p.status, p.wht, p.vat_withheld, pa.amount
         FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id WHERE pa.document_id = $1 ORDER BY p.payment_date, p.number`,
        [id],
      );
      const credits = await tx.query(
        `SELECT ca.id, ca.applied_on, ca.amount, o.id AS other_id, o.number AS other_number, o.kind AS other_kind
         FROM credit_applications ca JOIN documents o ON o.id = CASE WHEN ca.credit_id = $1 THEN ca.invoice_id ELSE ca.credit_id END
         WHERE (ca.credit_id = $1 OR ca.invoice_id = $1) AND ca.removed_on IS NULL ORDER BY ca.applied_on`,
        [id],
      );
      const emails = await tx.query('SELECT id, recipient, error, at FROM email_log WHERE document_id = $1 ORDER BY id DESC LIMIT 10', [
        id,
      ]);
      const requests = await tx.query(
        'SELECT id, phone, amount, status, detail, created_at FROM mpesa_requests WHERE document_id = $1 ORDER BY created_at DESC LIMIT 5',
        [id],
      );
      const link = (
        await tx.query(
          'SELECT created_at, seen_at, answer, answered_by, answer_note, answered_at FROM document_links WHERE document_id = $1',
          [id],
        )
      ).rows[0];
      const files = await tx.query('SELECT id, filename, size FROM attachments WHERE document_id = $1 ORDER BY created_at', [id]);
      return {
        ...d,
        link: link ?? null,
        files: files.rows,
        requests: requests.rows,
        payments: payments.rows,
        credits: credits.rows,
        emails: emails.rows,
      };
    });
  }

  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Input)) b: DocumentInput) {
    need(ctx, areaOf(b.kind), 'edit');
    return this.db.run(ctx, async (tx) => ({ id: await this.docs.save(tx, ctx, b) }));
  }
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Input)) b: DocumentInput) {
    need(ctx, areaOf(b.kind), 'edit');
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return { id: await this.docs.save(tx, ctx, b, id) };
    });
  }
  @Post(':id/post')
  post(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.post(tx, ctx, id);
    });
  }
  @Post(':id/accept')
  accept(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.setQuoteStatus(tx, ctx, id, 'accepted');
    });
  }
  @Post(':id/decline')
  decline(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.setQuoteStatus(tx, ctx, id, 'declined');
    });
  }
  @Post(':id/convert')
  convert(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Convert)) b: z.infer<typeof Convert>) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.convert(tx, ctx, id, b.date, b.dueDays);
    });
  }
  @Post(':id/deposit')
  deposit(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(TakeDeposit)) b: z.infer<typeof TakeDeposit>) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.deposit(tx, ctx, id, b);
    });
  }
  @Post(':id/void')
  void(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      return this.docs.void(tx, ctx, id, b.date);
    });
  }
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      const d = await this.docs.lock(tx, id);
      if (d.status !== 'draft') throw new ConflictException('Only drafts can be deleted. Void it instead.');
      await tx.query('DELETE FROM documents WHERE id = $1', [id]);
      await audit(tx, ctx, 'deleted draft', d.kind, id);
    });
  }
}
