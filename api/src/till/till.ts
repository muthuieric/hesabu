import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
import { Needs } from '../common/access';
import { Org, OwnerOnly, zId, zMoney, zName, zPercent, zPrice, Zod, zOptional } from '../common/http';
import { todayHere } from '../common/jobs';
import { dec, str } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Documents } from '../documents/documents';
import { env } from '../env';
import { Ledger } from '../ledger/ledger';
import { Payments } from '../payments/payments';

const Till = z.object({
  name: zName(60),
  locationId: zId.nullish(),
  cashAccountId: zId,
  mpesaAccountId: zId.nullish(),
  cardAccountId: zId.nullish(),
  isActive: z.boolean().default(true),
});
type TillInput = z.infer<typeof Till>;
const Sale = z.object({
  id: zId,
  shiftId: zId,
  contactId: zId.nullish(),
  method: z.enum(['cash', 'mpesa', 'card']),
  tendered: zMoney.nullish(),
  reference: zOptional(40),
  soldAt: z.iso.datetime().nullish(),
  /** What the till showed the customer. The sale is refused if the books would come to anything else. */
  total: zMoney,
  lines: z
    .array(
      z.object({
        itemId: zId,
        quantity: zPrice.refine((q) => Number(q) > 0, 'Must be more than zero'),
        unitPrice: zPrice,
        discountPercent: zPercent.nullish(),
      }),
    )
    .min(1, 'Add something to sell')
    .max(100),
});
type SaleInput = z.infer<typeof Sale>;

/** A sale at the counter is an invoice and its payment in one step, so stock, VAT, eTIMS and every report treat it like any other sale. */
@Injectable()
export class Tills {
  constructor(
    private readonly docs: Documents,
    private readonly payments: Payments,
    private readonly ledger: Ledger,
  ) {}

  private async walkIn(tx: Tx, ctx: Ctx) {
    const c = (await tx.query('SELECT id FROM contacts WHERE is_walk_in')).rows[0];
    if (c) return c.id as string;
    return (
      await tx.query(
        `INSERT INTO contacts (org_id, kind, name, is_walk_in, no_reminders) VALUES ($1, 'customer', 'Walk-in customer', true, true)
         ON CONFLICT (org_id) WHERE is_walk_in DO UPDATE SET is_walk_in = true RETURNING id`,
        [ctx.orgId],
      )
    ).rows[0].id as string;
  }

  async sell(tx: Tx, ctx: Ctx, b: SaleInput) {
    // The same sale sent again, for example after the connection dropped, gives back the first answer.
    await tx.query('SELECT pg_advisory_xact_lock(7203310, hashtext($1))', [b.id]);
    const before = (
      await tx.query('SELECT s.document_id, d.number, d.total FROM till_sales s JOIN documents d ON d.id = s.document_id WHERE s.id = $1', [
        b.id,
      ])
    ).rows[0];
    if (before) return { id: before.document_id as string, number: before.number as string, total: before.total as string, again: true };
    // A sale made offline can arrive after its shift was closed. It then counts in the shift that is open now.
    const shift = (
      await tx.query(
        `SELECT h.*, t.location_id, t.cash_account_id, t.mpesa_account_id, t.card_account_id FROM till_shifts h JOIN tills t ON t.id = h.till_id
         WHERE h.closed_at IS NULL AND h.till_id = (SELECT till_id FROM till_shifts WHERE id = $1) FOR UPDATE OF h`,
        [b.shiftId],
      )
    ).rows[0];
    if (!shift) throw new ConflictException('This till is closed. Open it first.');
    const accountId = shift[`${b.method}_account_id`];
    if (!accountId) throw new BadRequestException('This till does not take that kind of payment.');
    const items = new Map(
      (
        await tx.query('SELECT id, name, income_account_id, tax_rate_id FROM items WHERE id = ANY($1) AND is_active', [
          b.lines.map((l) => l.itemId),
        ])
      ).rows.map((i) => [i.id as string, i]),
    );
    if (b.lines.some((l) => !items.has(l.itemId))) throw new BadRequestException('One of the products is no longer sold.');
    let date = todayHere();
    if (b.soldAt && new Date(b.soldAt) < new Date() && new Date(b.soldAt) >= new Date(Date.now() - 7 * 86_400_000))
      date = new Date(b.soldAt).toLocaleDateString('en-CA', { timeZone: env.timeZone });
    const contactId = b.contactId ?? (await this.walkIn(tx, ctx));
    const id = await this.docs.save(tx, ctx, {
      kind: 'invoice',
      contactId,
      issueDate: date,
      dueDate: date,
      reference: b.method === 'cash' ? null : b.reference,
      notes: null,
      locationId: shift.location_id,
      lines: b.lines.map((l) => {
        const i = items.get(l.itemId)!;
        return {
          description: i.name,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          discountPercent: l.discountPercent,
          accountId: i.income_account_id,
          taxRateId: i.tax_rate_id,
          itemId: l.itemId,
        };
      }),
    });
    const { number } = await this.docs.post(tx, ctx, id, { paidNow: true });
    const total = (await tx.query('SELECT total FROM documents WHERE id = $1', [id])).rows[0].total as string;
    if (!dec(total).equals(b.total)) throw new ConflictException(`The total is ${total}, not ${b.total}. Refresh the till and try again.`);
    if (b.method === 'cash' && b.tendered && dec(b.tendered).lessThan(total))
      throw new BadRequestException('The cash given is less than the total.');
    const p = await this.payments.create(tx, ctx, {
      kind: 'received',
      contactId,
      date,
      accountId,
      method: b.method,
      reference: b.reference,
      wht: '0',
      vatWithheld: '0',
      allocations: [{ documentId: id, amount: total }],
    });
    await tx.query(
      'INSERT INTO till_sales (id, org_id, shift_id, document_id, payment_id, method, tendered, sold_at, sold_by) VALUES ($1,$2,$3,$4,$5,$6,$7,coalesce($8, now()),$9)',
      [b.id, ctx.orgId, shift.id, id, p.id, b.method, b.method === 'cash' ? (b.tendered ?? null) : null, b.soldAt ?? null, ctx.userId],
    );
    return { id, number, total, again: false };
  }

  /** What a shift took, by how it was paid. Sales that were voided later do not count. */
  async count(tx: Tx, shiftId: string) {
    const rows = (
      await tx.query(
        `SELECT s.method, count(*)::int AS sales, sum(p.amount)::numeric(18,2) AS total FROM till_sales s JOIN payments p ON p.id = s.payment_id WHERE s.shift_id = $1 AND p.status = 'posted' GROUP BY s.method`,
        [shiftId],
      )
    ).rows;
    const of = (m: string) => (rows.find((r) => r.method === m)?.total ?? '0.00') as string;
    return { cash: of('cash'), mpesa: of('mpesa'), card: of('card'), sales: rows.reduce((a, r) => a + r.sales, 0) as number };
  }

  async close(tx: Tx, ctx: Ctx, id: string, b: { counted: string; paidOut: string; note: string | null }) {
    const s = (
      await tx.query(
        'SELECT h.*, t.name AS till, t.cash_account_id, t.location_id FROM till_shifts h JOIN tills t ON t.id = h.till_id WHERE h.id = $1 FOR UPDATE OF h',
        [id],
      )
    ).rows[0];
    if (!s) throw new NotFoundException('Not found.');
    if (s.closed_at) throw new ConflictException('This till is already closed.');
    const c = await this.count(tx, id),
      expected = dec(s.float).plus(c.cash).minus(b.paidOut);
    if (expected.isNegative()) throw new BadRequestException('More was taken out than the till held.');
    const over = dec(b.counted).minus(expected);
    let entryId: string | null = null;
    if (!over.isZero()) {
      const difference = await this.ledger.systemAccount(tx, 'till_difference');
      entryId = await this.ledger.post(tx, ctx, {
        date: todayHere(),
        memo: `${s.till} was ${over.isNegative() ? 'short' : 'over'} when it closed`,
        sourceType: 'till',
        sourceId: id,
        lines: [
          { accountId: s.cash_account_id, [over.isNegative() ? 'credit' : 'debit']: over.abs(), locationId: s.location_id },
          { accountId: difference, [over.isNegative() ? 'debit' : 'credit']: over.abs(), locationId: s.location_id },
        ],
      });
    }
    await tx.query(
      'UPDATE till_shifts SET closed_by = $2, closed_at = now(), expected = $3, counted = $4, paid_out = $5, note = $6, entry_id = $7 WHERE id = $1',
      [id, ctx.userId, str(expected), b.counted, b.paidOut, b.note, entryId],
    );
    await audit(tx, ctx, 'closed', 'till', id, { number: s.till, difference: str(over) });
    return { expected: str(expected), counted: str(dec(b.counted)), difference: str(over), ...c };
  }
}

const Close = z.object({ counted: zMoney, paidOut: zMoney.default('0'), note: zOptional(300) });

@Needs('sales')
@Controller('till')
export class TillController {
  constructor(
    private readonly db: Db,
    private readonly tills: Tills,
    private readonly ledger: Ledger,
  ) {}

  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT t.*, l.name AS location, h.id AS shift_id, h.opened_at, h.float, u.name AS opened_by FROM tills t LEFT JOIN locations l ON l.id = t.location_id
             LEFT JOIN till_shifts h ON h.till_id = t.id AND h.closed_at IS NULL LEFT JOIN users u ON u.id = h.opened_by ORDER BY NOT t.is_active, t.name`,
          )
        ).rows,
    );
  }
  private async check(tx: Tx, b: TillInput) {
    await this.ledger.checkAccounts(
      tx,
      [b.cashAccountId, b.mpesaAccountId, b.cardAccountId].filter((a) => !!a) as string[],
      (a) => a.subtype === 'bank',
      'Choose bank, M-Pesa or cash accounts.',
    );
    if (b.locationId && !(await tx.query('SELECT 1 FROM locations WHERE id = $1 AND is_active', [b.locationId])).rowCount)
      throw new BadRequestException('Choose an active branch.');
  }
  @OwnerOnly()
  @Post()
  add(@Org() ctx: Ctx, @Body(new Zod(Till as z.ZodType<TillInput>)) b: TillInput) {
    return this.db.run(ctx, async (tx) => {
      await this.check(tx, b);
      const r = await tx.query(
        'INSERT INTO tills (org_id, name, location_id, cash_account_id, mpesa_account_id, card_account_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [ctx.orgId, b.name, b.locationId ?? null, b.cashAccountId, b.mpesaAccountId ?? null, b.cardAccountId ?? null, b.isActive],
      );
      await audit(tx, ctx, 'added', 'till', r.rows[0].id, { number: b.name });
      return r.rows[0];
    });
  }
  @OwnerOnly()
  @Put(':id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Till as z.ZodType<TillInput>)) b: TillInput) {
    return this.db.run(ctx, async (tx) => {
      await this.check(tx, b);
      if ((await tx.query('SELECT 1 FROM till_shifts WHERE till_id = $1 AND closed_at IS NULL', [id])).rowCount)
        throw new ConflictException('Close the till before changing it.');
      const r = await tx.query(
        'UPDATE tills SET name=$2, location_id=$3, cash_account_id=$4, mpesa_account_id=$5, card_account_id=$6, is_active=$7 WHERE id=$1',
        [id, b.name, b.locationId ?? null, b.cashAccountId, b.mpesaAccountId ?? null, b.cardAccountId ?? null, b.isActive],
      );
      if (!r.rowCount) throw new NotFoundException('Till not found.');
      await audit(tx, ctx, 'updated', 'till', id, { number: b.name });
      return { id };
    });
  }

  /** Only what the counter needs. Costs and profit are left out, because a till keeps this list on the device for when the internet is down. */
  @Get('items')
  items(@Org() ctx: Ctx, @Query(new Zod(z.object({ tillId: zId }))) q: { tillId: string }) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT i.id, i.sku, i.name, i.barcode, i.kind, i.sale_price, coalesce(r.rate, 0) AS tax_rate,
                    (SELECT coalesce(sum(m.quantity), 0) FROM stock_moves m WHERE m.item_id = i.id AND m.location_id IS NOT DISTINCT FROM (SELECT location_id FROM tills WHERE id = $1)) AS quantity
             FROM items i LEFT JOIN tax_rates r ON r.id = i.tax_rate_id WHERE i.is_active ORDER BY i.name`,
            [q.tillId],
          )
        ).rows,
    );
  }

  @Post('shifts')
  open(@Org() ctx: Ctx, @Body(new Zod(z.object({ tillId: zId, float: zMoney }))) b: { tillId: string; float: string }) {
    return this.db.run(ctx, async (tx) => {
      const t = (await tx.query('SELECT name FROM tills WHERE id = $1 AND is_active FOR UPDATE', [b.tillId])).rows[0];
      if (!t) throw new NotFoundException('Till not found.');
      if ((await tx.query('SELECT 1 FROM till_shifts WHERE till_id = $1 AND closed_at IS NULL', [b.tillId])).rowCount)
        throw new ConflictException('This till is already open.');
      const r = await tx.query('INSERT INTO till_shifts (org_id, till_id, opened_by, float) VALUES ($1,$2,$3,$4) RETURNING id', [
        ctx.orgId,
        b.tillId,
        ctx.userId,
        b.float,
      ]);
      await audit(tx, ctx, 'opened', 'till', r.rows[0].id, { number: t.name });
      return r.rows[0];
    });
  }
  @Get('shifts')
  shifts(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT h.id, t.name AS till, h.opened_at, a.name AS opened_by, h.closed_at, b.name AS closed_by, h.float, h.paid_out, h.expected, h.counted, h.counted - h.expected AS difference, h.note,
                    (SELECT count(*)::int FROM till_sales s WHERE s.shift_id = h.id) AS sales, (SELECT coalesce(sum(p.amount), 0)::numeric(18,2) FROM till_sales s JOIN payments p ON p.id = s.payment_id WHERE s.shift_id = h.id AND p.status = 'posted') AS total
             FROM till_shifts h JOIN tills t ON t.id = h.till_id JOIN users a ON a.id = h.opened_by LEFT JOIN users b ON b.id = h.closed_by ORDER BY h.opened_at DESC LIMIT 1000`,
          )
        ).rows,
    );
  }
  @Get('shifts/:id')
  shift(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT id, float, opened_at, closed_at FROM till_shifts WHERE id = $1', [id])).rows[0];
      if (!s) throw new NotFoundException('Not found.');
      return { ...s, ...(await this.tills.count(tx, id)) };
    });
  }
  @HttpCode(200)
  @Post('shifts/:id/close')
  close(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(Close as z.ZodType<z.infer<typeof Close>>)) b: z.infer<typeof Close>,
  ) {
    return this.db.run(ctx, (tx) => this.tills.close(tx, ctx, id, b));
  }
  @Post('sales')
  sell(@Org() ctx: Ctx, @Body(new Zod(Sale as z.ZodType<SaleInput>)) b: SaleInput) {
    return this.db.run(ctx, (tx) => this.tills.sell(tx, ctx, b));
  }
}
