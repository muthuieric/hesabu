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
import { areaOf, need, Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, Zod, zDate, zId, zMoney, zOptional, zRate, zVoid } from '../common/http';
import { dec, Decimal, round2, str, sum } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { Ledger } from '../ledger/ledger';

const zKind = z.enum(['received', 'made', 'refund', 'refund_in']);
/** What each kind of payment settles, and which way the money moves. A refund pays a customer back for a credit note, and refund_in is a supplier paying you back. */
const KIND = {
  received: { document: 'invoice', control: 'receivable', moneyIn: true, prefix: 'RCT', word: 'from' },
  made: { document: 'bill', control: 'payable', moneyIn: false, prefix: 'PAY', word: 'to' },
  refund: { document: 'credit_note', control: 'receivable', moneyIn: false, prefix: 'REF', word: 'refunded to' },
  refund_in: { document: 'supplier_credit', control: 'payable', moneyIn: true, prefix: 'RFS', word: 'refunded by' },
} as const;
const Input = z
  .object({
    kind: zKind,
    contactId: zId,
    date: zDate,
    accountId: zId,
    method: z.enum(['mpesa', 'bank', 'cash', 'cheque', 'card']),
    reference: zOptional(100),
    // Tax kept back by whoever is paying. The allocations are what the payment settles, so the cash is that total less these.
    wht: zMoney.default('0'),
    vatWithheld: zMoney.default('0'),
    // For documents in another currency: what one unit was worth on the day the money moved. Amounts above are in that currency.
    fxRate: zRate.nullish(),
    allocations: z
      .array(z.object({ documentId: zId, amount: zMoney.refine((a) => Number(a) > 0, 'Must be more than zero') }))
      .min(1, 'Choose what this pays for')
      .max(200),
  })
  .refine((p) => new Set(p.allocations.map((a) => a.documentId)).size === p.allocations.length, 'Each document can appear only once');
export type PaymentInput = z.infer<typeof Input>;

@Injectable()
export class Payments {
  constructor(private readonly ledger: Ledger) {}

  async create(tx: Tx, ctx: Ctx, b: PaymentInput) {
    const k = KIND[b.kind];
    await this.ledger.checkAccounts(tx, [b.accountId], (a) => a.subtype === 'bank', 'Choose an active bank, M-Pesa or cash account.');
    // Locked in a fixed order, so two payments at once cannot overpay or deadlock.
    const docs = (
      await tx.query('SELECT * FROM documents WHERE id = ANY($1) AND kind = $2 AND contact_id = $3 ORDER BY id FOR UPDATE', [
        b.allocations.map((a) => a.documentId),
        k.document,
        b.contactId,
      ])
    ).rows;
    const contact = (await tx.query('SELECT name FROM contacts WHERE id = $1', [b.contactId])).rows[0];
    for (const a of b.allocations) {
      const d = docs.find((x) => x.id === a.documentId);
      if (!d || !contact)
        throw new BadRequestException(
          `One of the documents does not belong to this ${areaOf(b.kind) === 'purchases' ? 'supplier' : 'customer'}.`,
        );
      if (d.status !== 'posted') throw new ConflictException('Only posted documents can be paid.');
      if (b.date < d.issue_date) throw new BadRequestException(`The payment date is before ${d.number} was issued (${d.issue_date}).`);
      const due = dec(d.total).minus(d.amount_paid);
      if (due.lessThan(a.amount)) throw new ConflictException(`${d.number} has only ${str(due)} left to pay.`);
    }
    const home = (await tx.query('SELECT currency FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].currency as string,
      currency = docs[0].currency as string;
    if (docs.some((d) => d.currency !== currency)) throw new BadRequestException('Pay documents in different currencies separately.');
    const fx = currency === home ? '1' : b.fxRate;
    if (!fx) throw new BadRequestException(`Enter how much one ${currency} was worth in ${home} that day.`);
    // Each document leaves the books at the rate it was recorded at. The last payment clears what is left, so no cents stay behind.
    const relief = b.allocations.map((a) => {
      const d = docs.find((x) => x.id === a.documentId)!,
        open = dec(d.base_total).minus(d.base_paid);
      return dec(d.total).minus(d.amount_paid).equals(a.amount) ? open : Decimal.min(open, round2(dec(a.amount).times(d.fx_rate)));
    });
    const settled = round2(sum(b.allocations.map((a) => a.amount)).times(fx)),
      wht = round2(dec(b.wht).times(fx)),
      vatKept = round2(dec(b.vatWithheld).times(fx));
    const cleared = sum(relief),
      difference = settled.minus(cleared);
    const amount = settled.minus(wht).minus(vatKept);
    if (b.kind.startsWith('refund') && !amount.equals(settled)) throw new BadRequestException('Tax is not withheld from refunds.');
    if (!amount.greaterThan(0)) throw new BadRequestException('The tax withheld must be less than the payment.');
    const number = `${k.prefix}-${String(await nextNumber(tx, ctx.orgId, `payment_${b.kind}`)).padStart(5, '0')}`;
    const control = await this.ledger.systemAccount(tx, k.control);
    const {
      rows: [{ id }],
    } = await tx.query('SELECT gen_random_uuid() AS id');
    const bank = { accountId: b.accountId, [k.moneyIn ? 'debit' : 'credit']: amount };
    const other = { accountId: control, contactId: b.contactId, [k.moneyIn ? 'credit' : 'debit']: cleared };
    // Money worth more than recorded is a gain when it comes in and a loss when it goes out.
    const gain = k.moneyIn ? difference : difference.negated();
    const exchange = { accountId: await this.ledger.systemAccount(tx, 'fx'), [gain.isNegative() ? 'debit' : 'credit']: gain.abs() };
    // Kept from a supplier: you owe it to KRA. Kept by a customer: it counts towards your own tax.
    const kept = [
      { accountId: await this.ledger.systemAccount(tx, k.moneyIn ? 'wht_credit' : 'wht_payable'), [k.moneyIn ? 'debit' : 'credit']: wht },
      {
        accountId: await this.ledger.systemAccount(tx, k.moneyIn ? 'vat_wh_credit' : 'vat_wh_payable'),
        [k.moneyIn ? 'debit' : 'credit']: vatKept,
      },
    ];
    const entryId = await this.ledger.post(tx, ctx, {
      date: b.date,
      memo: `Payment ${number} ${k.word} ${contact.name}`,
      sourceType: 'payment',
      sourceId: id,
      lines: k.moneyIn ? [bank, ...kept, other, exchange] : [other, ...kept, bank, exchange],
    });
    await tx.query(
      `INSERT INTO payments (id, org_id, kind, number, contact_id, payment_date, account_id, method, reference, amount, entry_id, created_by, wht, vat_withheld, currency, fx_rate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        id,
        ctx.orgId,
        b.kind,
        number,
        b.contactId,
        b.date,
        b.accountId,
        b.method,
        b.reference,
        str(amount),
        entryId,
        ctx.userId,
        str(wht),
        str(vatKept),
        currency,
        fx,
      ],
    );
    for (const [i, a] of b.allocations.entries()) {
      await tx.query('INSERT INTO payment_allocations (org_id, payment_id, document_id, amount, base_amount) VALUES ($1,$2,$3,$4,$5)', [
        ctx.orgId,
        id,
        a.documentId,
        a.amount,
        str(relief[i]),
      ]);
      await tx.query('UPDATE documents SET amount_paid = amount_paid + $2, base_paid = base_paid + $3 WHERE id = $1', [
        a.documentId,
        a.amount,
        str(relief[i]),
      ]);
    }
    await audit(tx, ctx, 'recorded', 'payment', id, { number, amount: str(amount) });
    return { id, number, entryId };
  }

  async void(tx: Tx, ctx: Ctx, id: string, date: string) {
    // Documents first, then the payment: the same lock order as create().
    const allocations = (await tx.query('SELECT document_id, amount, base_amount FROM payment_allocations WHERE payment_id = $1', [id]))
      .rows;
    await tx.query('SELECT 1 FROM documents WHERE id = ANY($1) ORDER BY id FOR UPDATE', [allocations.map((a) => a.document_id)]);
    const p = (await tx.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!p) throw new NotFoundException('Payment not found.');
    if (p.status !== 'posted') throw new ConflictException('This payment is already void.');
    await this.ledger.reverse(tx, ctx, p.entry_id, date);
    for (const a of allocations)
      await tx.query('UPDATE documents SET amount_paid = amount_paid - $2, base_paid = base_paid - $3 WHERE id = $1', [
        a.document_id,
        a.amount,
        a.base_amount,
      ]);
    await tx.query(`UPDATE payments SET status = 'void' WHERE id = $1`, [id]);
    await audit(tx, ctx, 'voided', 'payment', id, { number: p.number });
    return { id };
  }
}

const List = z.object({ ...listFields, kind: zKind, method: z.string().max(20).optional(), accountId: zId.optional() });
const SORT = {
  number: 'p.number',
  date: 'p.payment_date',
  contact: 'lower(c.name)',
  method: 'p.method',
  account: 'lower(a.name)',
  amount: 'p.amount',
};

@Needs('sales', 'purchases')
@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly db: Db,
    private readonly payments: Payments,
  ) {}

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    need(ctx, areaOf(q.kind), 'view');
    const p = paging(q.page, q.size),
      documents = `(SELECT string_agg(d.number, ', ' ORDER BY d.number) FROM payment_allocations pa JOIN documents d ON d.id = pa.document_id WHERE pa.payment_id = p.id)`;
    const where = new Where()
      .add('p.kind = ANY(?)', q.kind === 'made' ? ['made', 'refund', 'refund_in'] : [q.kind])
      .search(q.q, ['p.number', 'p.reference', 'c.name', documents], 'p.amount')
      .dates('p.payment_date', q.from, q.to);
    if (q.method) where.add('p.method = ?', q.method);
    if (q.accountId) where.add('p.account_id = ?', q.accountId);
    const from = `FROM payments p JOIN contacts c ON c.id = p.contact_id JOIN accounts a ON a.id = p.account_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const rows = await tx.query(
        `SELECT p.id, p.kind, p.number, p.status, p.payment_date, p.method, p.reference, p.amount, p.wht, p.vat_withheld, c.name AS contact, a.name AS account, ${documents} AS documents
         ${from} ${orderBy(SORT, q, 'p.payment_date DESC, p.created_at DESC', 'p.created_at DESC, p.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n);
    });
  }
  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Input as z.ZodType<PaymentInput>)) b: PaymentInput) {
    need(ctx, areaOf(b.kind), 'edit');
    if (b.kind !== 'made' && b.kind !== 'refund') return this.db.run(ctx, (tx) => this.payments.create(tx, ctx, b));
    return this.db.run(ctx, async (tx) => {
      const name = (await tx.query('SELECT name FROM contacts WHERE id = $1', [b.contactId])).rows[0]?.name ?? 'someone',
        amount = sum(b.allocations.map((a) => a.amount)).times(b.fxRate ?? '1');
      return gate(tx, ctx, { kind: 'payment', area: areaOf(b.kind), amount, summary: `Payment to ${name}`, payload: b }, () =>
        this.payments.create(tx, ctx, b),
      );
    });
  }
  @Post(':id/void')
  void(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, async (tx) => {
      need(ctx, areaOf((await tx.query('SELECT kind FROM payments WHERE id = $1', [id])).rows[0]?.kind ?? ''), 'edit');
      return this.payments.void(tx, ctx, id, b.date);
    });
  }
}
