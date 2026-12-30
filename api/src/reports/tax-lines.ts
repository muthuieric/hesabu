import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Cached } from '../common/cache';
import { Org, Zod, zDate, zOptional } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

const Range = z.object({ from: zDate, to: zDate }).refine((r) => r.from <= r.to, 'The first date must come first');
/** A document counts from its own date, and a void counts against it on the date it was voided, exactly as in the ledger. */
export const SIGNED = (
  table: string,
  day: string,
) => `SELECT x.*, x.${day} AS on_date, 1 AS sign FROM ${table} x WHERE x.entry_id IS NOT NULL
  UNION ALL SELECT x.*, r.entry_date, -1 FROM ${table} x JOIN journal_entries r ON r.reversal_of = x.entry_id`;

@Needs('reports')
@Controller('tax-lines')
export class TaxLinesController {
  constructor(private readonly db: Db) {}

  /** What the VAT return asks for, line by line. The VAT columns add up to the VAT summary. */
  @Cached()
  @Get('vat')
  vat(@Org() ctx: Ctx, @Query(new Zod(Range)) q: { from: string; to: string }) {
    return this.db.run(ctx, async (tx) => {
      const sales = (
        await tx.query(
          `SELECT d.id, d.kind, d.number, d.on_date, d.sign, c.name AS contact, c.tax_pin, t.name AS rate_name, l.tax_rate,
                (sum(l.base_net) * d.sign * CASE WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END)::numeric(18,2) AS net, (sum(l.base_tax) * d.sign * CASE WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END)::numeric(18,2) AS tax
         FROM (${SIGNED('documents', 'issue_date')}) d JOIN contacts c ON c.id = d.contact_id JOIN document_lines l ON l.document_id = d.id JOIN accounts a ON a.id = l.account_id AND a.type <> 'equity' LEFT JOIN tax_rates t ON t.id = l.tax_rate_id
         WHERE d.kind IN ('invoice','credit_note') AND d.on_date BETWEEN $1 AND $2
         GROUP BY d.id, d.kind, d.number, d.on_date, d.sign, c.name, c.tax_pin, t.name, l.tax_rate ORDER BY d.on_date, d.number, l.tax_rate DESC`,
          [q.from, q.to],
        )
      ).rows;
      const purchases = (
        await tx.query(
          `SELECT * FROM (
           SELECT d.id, d.kind, d.number, d.on_date, d.sign, c.name AS contact, c.tax_pin, coalesce(d.etims_no, d.reference) AS their_number, d.etims_no,
                  (sum(l.base_net) * d.sign * CASE WHEN d.kind = 'supplier_credit' THEN -1 ELSE 1 END)::numeric(18,2) AS net, (sum(l.base_tax) * d.sign * CASE WHEN d.kind = 'supplier_credit' THEN -1 ELSE 1 END)::numeric(18,2) AS tax
           FROM (${SIGNED('documents', 'issue_date')}) d JOIN contacts c ON c.id = d.contact_id JOIN document_lines l ON l.document_id = d.id WHERE d.kind IN ('bill','supplier_credit') AND l.tax > 0
           GROUP BY d.id, d.kind, d.number, d.on_date, d.sign, c.name, c.tax_pin, d.etims_no, d.reference
           UNION ALL SELECT e.id, 'expense', e.number, e.on_date, e.sign, e.payee, e.supplier_pin, coalesce(e.etims_no, e.reference), e.etims_no, (e.net * e.sign)::numeric(18,2), (e.tax * e.sign)::numeric(18,2)
           FROM (${SIGNED('expenses', 'expense_date')}) e WHERE e.tax > 0) p
         WHERE on_date BETWEEN $1 AND $2 ORDER BY on_date, number`,
          [q.from, q.to],
        )
      ).rows;
      return { sales, purchases };
    });
  }

  /** Costs KRA may refuse, because no eTIMS invoice is recorded for them. */
  @Needs('reports', 'purchases')
  @Get('without-etims')
  missing(@Org() ctx: Ctx, @Query(new Zod(Range)) q: { from: string; to: string }) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT * FROM (
         SELECT d.id, 'bill' AS kind, d.number, d.issue_date AS date, c.name AS contact, c.tax_pin, d.reference, d.base_total AS total, d.etims_exempt FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.kind = 'bill' AND d.status = 'posted' AND d.etims_no IS NULL
           AND NOT EXISTS (SELECT 1 FROM document_lines l JOIN accounts a ON a.id = l.account_id WHERE l.document_id = d.id AND a.type = 'equity')
         UNION ALL SELECT e.id, 'expense', e.number, e.expense_date, e.payee, e.supplier_pin, e.reference, e.total, e.etims_exempt FROM expenses e WHERE e.status = 'posted' AND e.etims_no IS NULL) x
       WHERE date BETWEEN $1 AND $2 ORDER BY etims_exempt, total DESC, number`,
            [q.from, q.to],
          )
        ).rows,
    );
  }
  /** Suppliers often send the eTIMS invoice later, so this can be filled in after posting. It changes no amounts. */
  @Needs('purchases')
  @HttpCode(200)
  @Put('etims/:kind/:id')
  set(
    @Org() ctx: Ctx,
    @Param('kind', new Zod(z.enum(['bill', 'expense']))) kind: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(z.object({ number: zOptional(60), exempt: z.boolean() }))) b: { number: string | null; exempt: boolean },
  ) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        kind === 'bill'
          ? `UPDATE documents SET etims_no = $2, etims_exempt = $3 WHERE id = $1 AND kind = 'bill' RETURNING number`
          : 'UPDATE expenses SET etims_no = $2, etims_exempt = $3 WHERE id = $1 RETURNING number',
        [id, b.number, b.exempt && !b.number],
      );
      if (!r.rowCount) throw new NotFoundException('Not found.');
      await audit(tx, ctx, 'set the eTIMS invoice of', kind, id, { number: r.rows[0].number, etims: b.number, exempt: b.exempt });
      return { id };
    });
  }
}
