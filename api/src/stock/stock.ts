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
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { Needs } from '../common/access';
import { Org, zDate, zId, zName, Zod, zOptional, zPrice, zText } from '../common/http';
import { dec, Decimal, round2, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { queueStock, Reason, tryUnsentAgain } from '../etims/queue';
import { Ledger, Line } from '../ledger/ledger';

export interface Move {
  itemId: string;
  name: string;
  costAccountId: string;
  quantity: Decimal;
  value: Decimal;
  locationId?: string | null;
  batch?: string | null;
  expiresOn?: string | null;
}

const Item = z.object({
  sku: zText(40),
  name: zName(160),
  kind: z.enum(['stock', 'service']),
  salePrice: zPrice,
  purchasePrice: zPrice,
  incomeAccountId: zId,
  expenseAccountId: zId,
  taxRateId: zId.nullable(),
  reorderLevel: zPrice,
  barcode: zOptional(60),
  trackBatches: z.boolean().default(false),
  // Left as it is when not sent.
  etimsClass: z
    .string()
    .trim()
    .regex(/^(\d{8,10})?$/, 'A KRA item class has 8 to 10 digits')
    .optional(),
  isActive: z.boolean(),
});
const Adjust = z.object({
  date: zDate,
  quantity: z
    .string()
    .regex(/^-?\d{1,11}(\.\d{1,4})?$/, 'Enter a number like 5 or -2')
    .refine((q) => Number(q) !== 0, 'Enter how many to add or remove'),
  unitCost: zPrice.nullish(),
  accountId: zId,
  discarded: z.boolean().optional(),
  note: zText(200),
  locationId: zId.nullish(),
  batch: zOptional(60),
  expiresOn: zDate.nullish(),
});
const Transfer = z
  .object({
    date: zDate,
    fromId: zId.nullable(),
    toId: zId.nullable(),
    note: zOptional(200),
    lines: z
      .array(z.object({ itemId: zId, quantity: zPrice.refine((q) => Number(q) > 0, 'Must be more than zero') }))
      .min(1)
      .max(200),
  })
  .refine((t) => t.fromId !== t.toId, 'Choose two different branches');

/** Stock is valued at weighted average cost, using the average at the moment of posting. */
@Injectable()
export class Stock {
  constructor(private readonly ledger: Ledger) {}

  private async lock(tx: Tx, ids: string[]) {
    return new Map(
      (
        await tx.query(
          `SELECT id, name, quantity, value, expense_account_id, track_batches FROM items WHERE id = ANY($1) AND kind = 'stock' ORDER BY id FOR NO KEY UPDATE`,
          [ids],
        )
      ).rows.map((r) => [r.id as string, r]),
    );
  }

  /** What one branch holds of a product, by batch. The one that expires first comes first, and goods without a date come last. */
  private async held(tx: Tx, itemId: string, locationId: string | null) {
    return (
      await tx.query(
        `SELECT batch, expires_on, sum(quantity) AS quantity FROM stock_moves WHERE item_id = $1 AND location_id IS NOT DISTINCT FROM $2
         GROUP BY batch, expires_on HAVING sum(quantity) <> 0 ORDER BY expires_on NULLS LAST, batch NULLS LAST`,
        [itemId, locationId],
      )
    ).rows as { batch: string | null; expires_on: string | null; quantity: string }[];
  }

  /**
   * Takes goods out of one branch, first to expire first. The cost is the average over the whole business, so moving goods between branches never changes profit.
   * Works on the locked row in memory as well, so two lines with the same product see each other.
   */
  private async takeOut(
    tx: Tx,
    i: any,
    quantity: Decimal,
    o: { locationId: string | null; date: string; batch?: string | null; expiredToo?: boolean },
  ): Promise<Move[]> {
    i.places ??= new Map();
    const place = o.locationId ?? '';
    if (!i.places.has(place)) i.places.set(place, await this.held(tx, i.id, o.locationId));
    const all = i.places.get(place) as Awaited<ReturnType<Stock['held']>>,
      fits = all.filter(
        (h) =>
          (!o.batch || h.batch === o.batch) && (o.expiredToo || o.batch || !i.track_batches || !h.expires_on || h.expires_on >= o.date),
      );
    const there = sum(fits.map((h) => h.quantity));
    if (there.lessThan(quantity)) {
      const expired = sum(all.map((h) => h.quantity)).minus(there);
      const where = o.locationId ? ` at ${(await tx.query('SELECT name FROM locations WHERE id = $1', [o.locationId])).rows[0]?.name}` : '';
      throw new ConflictException(
        `Only ${there.toString()} of ${i.name} in stock${o.batch ? ` in batch ${o.batch}` : ''}${where}${!o.batch && expired.greaterThan(0) ? `, and ${expired.toString()} that has expired` : ''}.`,
      );
    }
    const out: Move[] = [];
    let left = quantity;
    for (const h of fits) {
      if (left.isZero()) break;
      const q = Decimal.min(left, h.quantity),
        held = dec(i.quantity);
      // Selling the last ones takes whatever value is left, so rounding never leaves cents behind.
      const value = held.equals(q) ? dec(i.value) : Decimal.min(i.value, round2(dec(i.value).times(q).div(held)));
      i.quantity = held.minus(q).toString();
      i.value = dec(i.value).minus(value).toString();
      h.quantity = dec(h.quantity).minus(q).toString();
      left = left.minus(q);
      out.push({ ...this.base(i, o.locationId), batch: h.batch, expiresOn: h.expires_on, quantity: q.negated(), value: value.negated() });
    }
    return out;
  }
  private base = (i: any, locationId: string | null) => ({
    itemId: i.id as string,
    name: i.name as string,
    costAccountId: i.expense_account_id as string,
    locationId,
  });

  /** What posting a document does to stock. Nothing is written yet, but the products stay locked. */
  async plan(
    tx: Tx,
    doc: { id: string; kind: string; source_id: string | null; location_id: string | null; issue_date: string },
  ): Promise<Move[]> {
    if (doc.kind === 'quote') return [];
    const rows = (
      await tx.query(
        `SELECT l.item_id, l.batch, l.expires_on, sum(l.quantity) AS quantity, sum(l.base_net) AS value FROM document_lines l JOIN items i ON i.id = l.item_id AND i.kind = 'stock'
         WHERE l.document_id = $1 GROUP BY l.item_id, l.batch, l.expires_on ORDER BY l.item_id, l.expires_on, l.batch`,
        [doc.id],
      )
    ).rows;
    if (!rows.length) return [];
    const items = await this.lock(
      tx,
      rows.map((r) => r.item_id),
    );
    const out: Move[] = [];
    for (const r of rows) {
      const i = items.get(r.item_id)!,
        q = dec(r.quantity),
        put = (quantity: Decimal, value: Decimal, batch: string | null, expiresOn: string | null) =>
          out.push({ ...this.base(i, doc.location_id), batch, expiresOn, quantity, value });
      if (doc.kind === 'bill') {
        if (i.track_batches && !r.batch && !r.expires_on)
          throw new BadRequestException(`Enter the batch or expiry date of ${i.name}. You chose to follow batches for it.`);
        put(q, dec(r.value), r.batch, r.expires_on);
      } else if (doc.kind === 'invoice' || doc.kind === 'supplier_credit')
        out.push(
          ...(await this.takeOut(tx, i, q, {
            locationId: doc.location_id,
            date: doc.issue_date,
            batch: r.batch,
            expiredToo: doc.kind === 'supplier_credit',
          })),
        );
      else {
        // Goods coming back return at the cost and to the batch they left with, if the invoice is known.
        const sold = doc.source_id
          ? (
              await tx.query(
                `SELECT m.batch, m.expires_on, -sum(m.quantity) AS q, sum(sum(m.quantity) FILTER (WHERE m.document_id = $1)) OVER () AS total, sum(sum(m.value) FILTER (WHERE m.document_id = $1)) OVER () AS value,
                        sum(coalesce(sum(m.quantity) FILTER (WHERE m.document_id <> $1), 0)) OVER () AS back
                 FROM stock_moves m JOIN documents d ON d.id = m.document_id WHERE m.item_id = $2 AND (d.id = $1 OR (d.source_id = $1 AND d.kind = 'credit_note'))
                 GROUP BY m.batch, m.expires_on ORDER BY m.expires_on NULLS LAST, m.batch`,
                [doc.source_id, r.item_id],
              )
            ).rows
          : [];
        const total = dec(sold[0]?.total ?? 0).negated();
        if (total.greaterThan(0)) {
          const already = sum(out.filter((m) => m.itemId === i.id).map((m) => m.quantity));
          if (dec(sold[0].back).plus(already).plus(q).greaterThan(total))
            throw new ConflictException(`That invoice sold only ${total.toString()} of ${i.name}, so no more than that can come back.`);
          let left = q,
            value = round2(dec(sold[0].value).negated().times(q).div(total));
          for (const s of sold) {
            const n = Decimal.min(left, s.q);
            if (!n.greaterThan(0)) continue;
            const v = n.equals(left) ? value : round2(value.times(n).div(left));
            put(n, v, s.batch, s.expires_on);
            left = left.minus(n);
            value = value.minus(v);
          }
        } else put(q, dec(i.quantity).isZero() ? dec(0) : round2(dec(i.value).times(q).div(i.quantity)), r.batch, r.expires_on);
      }
    }
    return out;
  }

  /** Cost of sales for goods leaving, or the opposite for goods coming back. Bills need none, as their lines already post to stock. */
  async costLines(tx: Tx, kind: string, moves: Move[], documentId: string): Promise<Line[]> {
    if (kind === 'bill' || !moves.length) return [];
    const stock = await this.ledger.systemAccount(tx, 'stock');
    if (kind === 'supplier_credit') {
      // The lines already took the credited price out of stock. What the goods really stood at can differ, and that difference is a cost or a saving.
      const priced = (
        await tx.query(
          'SELECT item_id, sum(base_net) AS v FROM document_lines WHERE document_id = $1 AND item_id = ANY($2) GROUP BY item_id',
          [documentId, moves.map((m) => m.itemId)],
        )
      ).rows;
      return priced.flatMap((p) => {
        const own = moves.filter((m) => m.itemId === p.item_id),
          extra = sum(own.map((m) => m.value.abs())).minus(p.v),
          [up, down] = extra.isNegative() ? [stock, own[0].costAccountId] : [own[0].costAccountId, stock];
        return [
          { accountId: up, debit: extra.abs(), description: own[0].name },
          { accountId: down, credit: extra.abs(), description: own[0].name },
        ];
      });
    }
    return moves
      .filter((m) => !m.value.isZero())
      .flatMap((m) =>
        m.value.isNegative()
          ? [
              { accountId: m.costAccountId, debit: m.value.abs(), description: m.name },
              { accountId: stock, credit: m.value.abs(), description: m.name },
            ]
          : [
              { accountId: stock, debit: m.value, description: m.name },
              { accountId: m.costAccountId, credit: m.value, description: m.name },
            ],
      );
  }

  async record(
    tx: Tx,
    ctx: Ctx,
    moves: Omit<Move, 'name' | 'costAccountId'>[],
    // Without a reason it is not reported to KRA, as when goods only move between your own branches.
    o: { date: string; note: string; documentId?: string; entryId: string | null; reason?: Reason | 'correction' },
  ) {
    for (const m of moves) {
      await tx.query(
        'INSERT INTO stock_moves (org_id, item_id, move_date, quantity, value, note, document_id, entry_id, created_by, location_id, batch, expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [
          ctx.orgId,
          m.itemId,
          o.date,
          m.quantity.toFixed(4),
          str(m.value),
          o.note,
          o.documentId ?? null,
          o.entryId,
          ctx.userId,
          m.locationId ?? null,
          m.batch ?? null,
          m.expiresOn ?? null,
        ],
      );
    }
    if (o.reason) await queueStock(tx, ctx, moves, { reason: o.reason, date: o.date, note: o.note, documentId: o.documentId });
  }

  /** Puts back exactly what a voided document moved. */
  async undo(tx: Tx, ctx: Ctx, documentId: string, entryId: string, date: string, note: string) {
    const rows = (
      await tx.query(
        'SELECT item_id, location_id, batch, expires_on, sum(quantity) AS q, sum(value) AS v FROM stock_moves WHERE document_id = $1 GROUP BY item_id, location_id, batch, expires_on ORDER BY sum(quantity) DESC',
        [documentId],
      )
    ).rows;
    if (!rows.length) return;
    const items = await this.lock(
      tx,
      rows.map((r) => r.item_id),
    );
    for (const r of rows) {
      const i = items.get(r.item_id)!,
        q = dec(i.quantity).minus(r.q),
        v = dec(i.value).minus(r.v),
        here = (await this.held(tx, r.item_id, r.location_id)).find((h) => h.batch === r.batch && h.expires_on === r.expires_on);
      i.quantity = q.toString();
      i.value = v.toString();
      if (dec(here?.quantity ?? 0).lessThan(r.q) || q.isNegative() || v.isNegative() || (q.isZero() && !v.isZero()))
        throw new ConflictException(
          `Some of the ${i.name} from this has already been sold, so it cannot be voided. Use a stock adjustment instead.`,
        );
    }
    await this.record(
      tx,
      ctx,
      rows.map((r) => ({
        itemId: r.item_id,
        quantity: dec(r.q).negated(),
        value: dec(r.v).negated(),
        locationId: r.location_id,
        batch: r.batch,
        expiresOn: r.expires_on,
      })),
      { date, note, documentId, entryId, reason: 'correction' },
    );
  }

  async adjust(tx: Tx, ctx: Ctx, id: string, b: Omit<z.infer<typeof Adjust>, 'batch'> & { batch?: string | null }) {
    const i = (await this.lock(tx, [id])).get(id);
    if (!i) throw new NotFoundException('Stock product not found.');
    await this.ledger.checkAccounts(
      tx,
      [b.accountId],
      (a) => a.system_key === 'stock_adjust' || (!a.system_key && (a.type === 'equity' || a.type === 'expense')),
      'Choose an expense or equity account.',
    );
    const q = dec(b.quantity),
      held = dec(i.quantity);
    const average = held.isZero() ? null : dec(i.value).div(held);
    if (q.isPositive() && !b.unitCost && !average) throw new BadRequestException('Enter what each one cost.');
    if (b.locationId) await this.place(tx, b.locationId);
    if (q.isPositive() && i.track_batches && !b.batch && !b.expiresOn) throw new BadRequestException('Enter the batch or expiry date.');
    const moves = q.isNegative()
      ? await this.takeOut(tx, i, q.abs(), { locationId: b.locationId ?? null, date: b.date, batch: b.batch, expiredToo: true })
      : [
          {
            ...this.base(i, b.locationId ?? null),
            batch: b.batch,
            expiresOn: b.expiresOn,
            quantity: q,
            value: round2(q.times(b.unitCost ? dec(b.unitCost) : average!)),
          },
        ];
    const value = sum(moves.map((m) => m.value));
    const stock = await this.ledger.systemAccount(tx, 'stock');
    const entryId = value.isZero()
      ? null
      : await this.ledger.post(tx, ctx, {
          date: b.date,
          memo: `Stock adjustment, ${i.name}: ${b.note}`,
          sourceType: 'stock',
          sourceId: id,
          lines: (value.isPositive()
            ? [
                { accountId: stock, debit: value },
                { accountId: b.accountId, credit: value },
              ]
            : [
                { accountId: b.accountId, debit: value.abs() },
                { accountId: stock, credit: value.abs() },
              ]
          ).map((l) => ({ ...l, locationId: b.locationId })),
        });
    await this.record(tx, ctx, moves, {
      date: b.date,
      note: b.note,
      entryId,
      reason: b.discarded && q.isNegative() ? 'discarded' : 'correction',
    });
    await audit(tx, ctx, 'adjusted', 'stock', id, { number: `${i.name} by ${q.toString()}` });
    return { id };
  }

  private async place(tx: Tx, id: string) {
    const l = (await tx.query('SELECT name FROM locations WHERE id = $1 AND is_active', [id])).rows[0];
    if (!l) throw new BadRequestException('Choose an active branch.');
    return l.name as string;
  }

  /** Moves goods between branches. Batches keep their dates, and the books do not change, because the goods are still yours. */
  async transfer(tx: Tx, ctx: Ctx, b: z.infer<typeof Transfer>) {
    const from = b.fromId ? await this.place(tx, b.fromId) : 'Main store',
      to = b.toId ? await this.place(tx, b.toId) : 'Main store';
    const items = await this.lock(
      tx,
      b.lines.map((l) => l.itemId),
    );
    for (const l of b.lines) {
      const i = items.get(l.itemId);
      if (!i) throw new BadRequestException('Choose stock products.');
      const out = await this.takeOut(tx, i, dec(l.quantity), { locationId: b.fromId, date: b.date, expiredToo: true });
      const note = [`From ${from} to ${to}`, b.note].filter(Boolean).join(': ');
      await this.record(tx, ctx, out, { date: b.date, note, entryId: null });
      const back = out.map((m) => ({ ...m, quantity: m.quantity.negated(), value: m.value.negated(), locationId: b.toId }));
      await this.record(tx, ctx, back, { date: b.date, note, entryId: null });
      i.quantity = dec(i.quantity).plus(l.quantity).toString();
      i.value = dec(i.value)
        .plus(sum(back.map((m) => m.value)))
        .toString();
    }
    await audit(tx, ctx, 'moved', 'stock', null, { number: `${b.lines.length} products from ${from} to ${to}` });
    return { ok: true };
  }
}

@Needs('stock')
@Controller('items')
export class ItemsController {
  constructor(
    private readonly db: Db,
    private readonly stock: Stock,
    private readonly ledger: Ledger,
  ) {}

  @Needs('stock', 'sales', 'purchases')
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => (await tx.query('SELECT * FROM items ORDER BY NOT is_active, name')).rows);
  }

  private async check(tx: Tx, b: z.infer<typeof Item>) {
    await this.ledger.checkAccounts(
      tx,
      [b.incomeAccountId],
      (a) => a.type === 'income' && !a.system_key,
      'Choose an active income account.',
    );
    await this.ledger.checkAccounts(
      tx,
      [b.expenseAccountId],
      (a) => a.type === 'expense' && !a.system_key,
      'Choose an active expense account for the cost.',
    );
  }
  private values(b: z.infer<typeof Item>) {
    return [
      b.sku,
      b.name,
      b.kind,
      b.salePrice,
      b.purchasePrice,
      b.incomeAccountId,
      b.expenseAccountId,
      b.taxRateId,
      b.reorderLevel,
      b.isActive,
      b.barcode,
      b.trackBatches,
      b.etimsClass ?? null,
    ];
  }
  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Item)) b: z.infer<typeof Item>) {
    return this.db.run(ctx, async (tx) => {
      await this.check(tx, b);
      const {
        rows: [i],
      } = await tx.query(
        `INSERT INTO items (org_id, sku, name, kind, sale_price, purchase_price, income_account_id, expense_account_id, tax_rate_id, reorder_level, is_active, barcode, track_batches, etims_class) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,nullif($14::text, '')) RETURNING id`,
        [ctx.orgId, ...this.values(b)],
      );
      await audit(tx, ctx, 'created', 'product', i.id, { number: b.name });
      return i;
    });
  }
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Item)) b: z.infer<typeof Item>) {
    return this.db.run(ctx, async (tx) => {
      await this.check(tx, b);
      const r = await tx.query(
        `UPDATE items SET sku=$2, name=$3, kind=$4, sale_price=$5, purchase_price=$6, income_account_id=$7, expense_account_id=$8, tax_rate_id=$9, reorder_level=$10, is_active=$11, barcode=$12, track_batches=$13, etims_class=CASE WHEN $14::text IS NULL THEN etims_class ELSE nullif($14, '') END WHERE id=$1`,
        [id, ...this.values(b)],
      );
      if (!r.rowCount) throw new NotFoundException('Product not found.');
      if (b.etimsClass) await tryUnsentAgain(tx);
      await audit(tx, ctx, 'updated', 'product', id, { number: b.name });
      return { id };
    });
  }
  @Get(':id/moves')
  moves(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT m.id, m.move_date, m.quantity, m.value, m.note, m.document_id, m.entry_id, m.batch, m.expires_on, l.name AS location FROM stock_moves m LEFT JOIN locations l ON l.id = m.location_id
             WHERE m.item_id = $1 ORDER BY m.id DESC LIMIT 1000`,
            [id],
          )
        ).rows,
    );
  }
  @Post(':id/adjust')
  adjust(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Adjust)) b: z.infer<typeof Adjust>) {
    return this.db.run(ctx, (tx) => this.stock.adjust(tx, ctx, id, b));
  }

  @Post('transfer')
  transfer(@Org() ctx: Ctx, @Body(new Zod(Transfer)) b: z.infer<typeof Transfer>) {
    return this.db.run(ctx, (tx) => this.stock.transfer(tx, ctx, b));
  }
  /** What each branch holds now, batch by batch. */
  @Get('report/places')
  places(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT m.item_id, i.sku, i.name, m.location_id, coalesce(l.name, 'Main store') AS location, m.batch, m.expires_on, sum(m.quantity) AS quantity,
                    round(sum(m.quantity) * i.value / nullif(i.quantity, 0), 2) AS value
             FROM stock_moves m JOIN items i ON i.id = m.item_id LEFT JOIN locations l ON l.id = m.location_id GROUP BY m.item_id, i.id, m.location_id, l.name, m.batch, m.expires_on
             HAVING sum(m.quantity) <> 0 ORDER BY i.name, l.name NULLS FIRST, m.expires_on NULLS LAST, m.batch`,
          )
        ).rows,
    );
  }

  /** Stock on any date. Its total equals the stock account on that date. */
  @Needs('stock', 'reports')
  @Cached()
  @Get('report/valuation')
  valuation(@Org() ctx: Ctx, @Query(new Zod(z.object({ asOf: zDate }))) q: { asOf: string }) {
    return this.db.run(ctx, async (tx) => {
      const rows = (
        await tx.query(
          `SELECT i.id, i.sku, i.name, i.reorder_level, sum(m.quantity) AS quantity, sum(m.value)::numeric(18,2) AS value FROM stock_moves m JOIN items i ON i.id = m.item_id
         WHERE m.move_date <= $1 GROUP BY i.id HAVING sum(m.quantity) <> 0 OR sum(m.value) <> 0 ORDER BY i.name`,
          [q.asOf],
        )
      ).rows;
      return { rows, total: str(sum(rows.map((r) => r.value))) };
    });
  }
}
