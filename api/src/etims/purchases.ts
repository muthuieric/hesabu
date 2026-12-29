import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, Zod, zId } from '../common/http';
import { dec, Decimal } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Documents } from '../documents/documents';
import { Cost, costOf, mismatch, queueAcceptance } from './accept';
import { Etims } from './etims';

const zCost = z.enum(['bill', 'expense', 'supplier_credit']);
const List = z.object({ show: z.enum(['new', 'done', 'hidden']).default('new') });
const SHOWN = { new: `('new','queued','rejected')`, done: `('accepted')`, hidden: `('hidden')` };

@Needs('purchases')
@Controller('etims-purchases')
export class EtimsPurchasesController {
  constructor(
    private readonly db: Db,
    private readonly etims: Etims,
    private readonly docs: Documents,
  ) {}

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    return this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT environment, is_active AND sends_purchases AS on FROM etims_settings')).rows[0];
      if (!s) return { on: false, rows: [] };
      const f = (await tx.query('SELECT fetched_at, error FROM etims_fetches WHERE environment = $1', [s.environment])).rows[0];
      const rows = (
        await tx.query(
          `SELECT p.id, p.supplier, p.supplier_pin, p.invoice_no::text AS invoice_no, p.receipt_type, p.sale_date, p.total, p.tax, p.status, p.error, p.data -> 'items' AS items,
                  p.document_id, p.expense_id, d.status AS cost_status, coalesce(d.number, e.number) AS cost_number, CASE WHEN p.expense_id IS NOT NULL THEN 'expense' ELSE d.kind END AS cost_kind
           FROM etims_purchases p LEFT JOIN documents d ON d.id = p.document_id LEFT JOIN expenses e ON e.id = p.expense_id
           WHERE p.environment = $1 AND p.status IN ${SHOWN[q.show]} ORDER BY p.sale_date DESC, p.invoice_no DESC LIMIT 1000`,
          [s.environment],
        )
      ).rows;
      const open = rows.filter((r) => r.status === 'new' && !r.document_id && !r.expense_id);
      const found = open.length ? await this.candidates(tx, open) : new Map();
      return {
        on: s.on,
        fetchedAt: f?.fetched_at ?? null,
        error: f?.error ?? null,
        rows: rows.map((r) => ({ ...r, matches: found.get(r.id) ?? [] })),
      };
    });
  }

  /** Posted costs that could be this invoice: the same money, near the same day, from the same PIN or a supplier without one. The surest comes first. */
  private async candidates(tx: Tx, rows: any[]) {
    const r = await tx.query(
      `WITH costs AS (
         SELECT d.id, d.kind, d.number, d.issue_date AS day, d.base_total AS total, upper(c.tax_pin) AS pin, c.name AS supplier, d.etims_no FROM documents d JOIN contacts c ON c.id = d.contact_id
         WHERE d.kind IN ('bill','supplier_credit') AND d.status = 'posted' AND NOT EXISTS (SELECT 1 FROM etims_purchases x WHERE x.document_id = d.id)
         UNION ALL SELECT e.id, 'expense', e.number, e.expense_date, e.total, upper(e.supplier_pin), e.payee, e.etims_no FROM expenses e
         WHERE e.status = 'posted' AND NOT EXISTS (SELECT 1 FROM etims_purchases x WHERE x.expense_id = e.id))
       SELECT p.id AS purchase, k.* FROM etims_purchases p CROSS JOIN LATERAL (
         SELECT c.id, c.kind, c.number, c.day, c.total, c.supplier FROM costs c WHERE (c.kind = 'supplier_credit') = (p.receipt_type = 'R') AND abs(c.total - p.total) <= 1
           AND (c.pin = p.supplier_pin OR c.pin IS NULL) AND c.day BETWEEN p.sale_date - 45 AND p.sale_date + 45
         ORDER BY (substring(c.etims_no FROM '(\\d+)\\D*$') = p.invoice_no::text) DESC NULLS LAST, (c.pin = p.supplier_pin) DESC NULLS LAST, abs(c.day - p.sale_date), c.number LIMIT 3) k
       WHERE p.id = ANY($1)`,
      [rows.map((x) => x.id)],
    );
    const by = new Map<string, any[]>();
    for (const { purchase, ...c } of r.rows) by.set(purchase, [...(by.get(purchase) ?? []), c]);
    return by;
  }

  @HttpCode(200)
  @Post('fetch')
  async fetch(@Org() ctx: Ctx) {
    const r = await this.etims.fetchNow(ctx);
    if (r.error) throw new BadRequestException(r.error);
    return r;
  }

  private async one(tx: Tx, id: string) {
    const p = (await tx.query('SELECT p.*, p.invoice_no::text AS invoice_no FROM etims_purchases p WHERE id = $1 FOR UPDATE', [id]))
      .rows[0];
    if (!p) throw new NotFoundException('Not found.');
    const s = (await tx.query('SELECT environment FROM etims_settings WHERE is_active AND sends_purchases')).rows[0];
    if (s?.environment !== p.environment) throw new ConflictException('Confirming purchases is turned off under Connections.');
    return p;
  }

  /** The decision to accept is always a person's. This is the only place, besides posting a bill made from the invoice, where it is taken. */
  @HttpCode(200)
  @Post(':id/accept')
  async accept(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(z.object({ kind: zCost, costId: zId }))) b: { kind: Cost; costId: string },
  ) {
    await this.db.run(ctx, async (tx) => {
      const p = await this.one(tx, id);
      if (p.status !== 'new') throw new ConflictException('You have already decided about this one.');
      if ((b.kind === 'supplier_credit') !== (p.receipt_type === 'R'))
        throw new BadRequestException(
          p.receipt_type === 'R'
            ? 'This is a credit note. Match it with a supplier credit.'
            : 'This is an invoice. Match it with a bill or an expense.',
        );
      const c = await costOf(tx, b.kind, b.costId);
      if (!c || c.status !== 'posted') throw new BadRequestException('Post it first, then match it.');
      if ((await tx.query('SELECT 1 FROM etims_purchases WHERE (document_id = $1 OR expense_id = $1) AND id <> $2', [c.id, id])).rowCount)
        throw new ConflictException(`${c.number} is already matched with another invoice at KRA.`);
      const wrong = mismatch(p, c);
      if (wrong) throw new ConflictException(wrong);
      await queueAcceptance(tx, ctx, p, c);
      await audit(tx, ctx, 'accepted a KRA invoice for', c.kind, c.id, { number: c.number, etims: p.invoice_no });
    });
    await this.etims.send(ctx);
    return this.state(ctx, id);
  }
  private state = (ctx: Ctx, id: string) =>
    this.db.run(ctx, async (tx) => (await tx.query('SELECT status, error FROM etims_purchases WHERE id = $1', [id])).rows[0]);

  /** Makes a draft bill, or a draft supplier credit, with the lines the supplier reported. Posting it accepts the invoice. */
  @Post(':id/draft')
  draft(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(z.object({ accountId: zId }))) b: { accountId: string }) {
    return this.db.run(ctx, async (tx) => {
      const p = await this.one(tx, id);
      if (p.status !== 'new' || p.document_id) throw new ConflictException('You have already decided about this one.');
      if (!p.data.items.length)
        throw new BadRequestException('KRA sent no lines for this invoice. Record the bill yourself, then match it.');
      let c = (
        await tx.query(
          `SELECT id FROM contacts WHERE kind = 'supplier' AND (upper(tax_pin) = $1 OR (tax_pin IS NULL AND lower(name) = lower($2))) ORDER BY tax_pin IS NULL LIMIT 1`,
          [p.supplier_pin, p.supplier],
        )
      ).rows[0];
      if (!c) {
        c = (
          await tx.query(`INSERT INTO contacts (org_id, kind, name, tax_pin) VALUES ($1,'supplier',$2,$3) RETURNING id`, [
            ctx.orgId,
            p.supplier,
            p.supplier_pin,
          ])
        ).rows[0];
        await audit(tx, ctx, 'created', 'supplier', c.id, { number: p.supplier });
      }
      const home = (await tx.query('SELECT currency FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].currency;
      if (home !== 'KES')
        throw new BadRequestException('KRA invoices are in shillings, and your books are not. Record the bill yourself, then match it.');
      const rates = new Map(
        (
          await tx.query(
            'SELECT DISTINCT ON (etims_type) etims_type, id FROM tax_rates WHERE etims_type IS NOT NULL ORDER BY etims_type, name',
          )
        ).rows.map((r) => [r.etims_type, r.id]),
      );
      const known = (
        await tx.query(
          `SELECT id, lower(name) AS name, barcode FROM items WHERE is_active AND (lower(name) = ANY($1) OR barcode = ANY($2))`,
          [p.data.items.map((i: any) => i.name.toLowerCase()), p.data.items.flatMap((i: any) => i.barcode ?? [])],
        )
      ).rows;
      const lines = p.data.items
        .map((i: any) => {
          const net = dec(i.total).minus(i.tax).abs(),
            each = i.quantity > 0 ? net.div(i.quantity).toDecimalPlaces(4) : net;
          // Four decimals are enough to come back to the same total, or the line goes in as one.
          const exact = i.quantity > 0 && each.times(i.quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).equals(net);
          return {
            description: i.name,
            quantity: exact ? String(i.quantity) : '1',
            unitPrice: (exact ? each : net).toString(),
            accountId: b.accountId,
            taxRateId: rates.get(i.taxType) ?? null,
            itemId: exact
              ? (known.find((k) => (i.barcode && k.barcode === i.barcode) || k.name === i.name.toLowerCase())?.id ?? null)
              : null,
          };
        })
        .filter((l: any) => Number(l.unitPrice) > 0);
      if (!lines.length) throw new BadRequestException('This invoice is for nothing. Hide it instead.');
      if (lines.length > 200)
        throw new BadRequestException('This invoice has more than 200 lines. Record the bill yourself, then match it.');
      const kind = p.receipt_type === 'R' ? ('supplier_credit' as const) : ('bill' as const);
      const documentId = await this.docs.save(tx, ctx, {
        kind,
        contactId: c.id,
        issueDate: p.sale_date,
        dueDate: p.sale_date,
        reference: null,
        notes: null,
        etimsNo: p.invoice_no,
        lines,
      });
      await tx.query('UPDATE etims_purchases SET document_id = $2 WHERE id = $1', [id, documentId]);
      return { id: documentId, kind };
    });
  }

  /** For something that is not yours, or that you will not claim. KRA is not told, so it can be brought back. */
  @HttpCode(200)
  @Post(':id/hide')
  hide(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(z.object({ hidden: z.boolean() }))) b: { hidden: boolean }) {
    return this.db.run(ctx, async (tx) => {
      const p = await this.one(tx, id);
      if (!['new', 'hidden'].includes(p.status) || p.document_id) throw new ConflictException('You have already decided about this one.');
      await tx.query('UPDATE etims_purchases SET status = $2 WHERE id = $1', [id, b.hidden ? 'hidden' : 'new']);
      return { id };
    });
  }

  @HttpCode(200)
  @Post(':id/retry')
  async retry(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.run(ctx, async (tx) => {
      await this.one(tx, id);
      const r = await tx.query(
        `UPDATE etims_purchases SET status = 'queued', next_try = now() WHERE id = $1 AND status IN ('queued','rejected')`,
        [id],
      );
      if (!r.rowCount) throw new NotFoundException('Nothing to send.');
    });
    await this.etims.send(ctx);
    return this.state(ctx, id);
  }
  /** KRA refused it, so nothing was accepted and it can be matched again. */
  @HttpCode(200)
  @Post(':id/undo')
  undo(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const p = await this.one(tx, id);
      if (p.status !== 'rejected') throw new ConflictException('Only something KRA refused can be undone.');
      await tx.query(`UPDATE etims_purchases SET status = 'new', document_id = NULL, expense_id = NULL, error = NULL WHERE id = $1`, [id]);
      return { id };
    });
  }
}
