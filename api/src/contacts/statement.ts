import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { sendFile } from '../common/files';
import { Org, Zod, zDate } from '../common/http';
import { dec, Decimal, str } from '../common/money';
import { Ctx, Db } from '../db/db.service';
import { statementPdf } from '../mail/kenya-pdf';

const Range = z.object({ from: zDate, to: zDate }).refine((r) => r.from <= r.to, 'The first date must come first');
/** What one customer or supplier was charged and paid, from the ledger itself, so the balance always agrees with the books. */
@Needs('sales', 'purchases')
@Controller('contacts/:id/statement')
export class StatementController {
  constructor(private readonly db: Db) {}
  private load(ctx: Ctx, id: string, q: { from: string; to: string }) {
    return this.db.run(ctx, async (tx) => {
      const contact = (await tx.query('SELECT id, kind, name, email, phone, tax_pin, address FROM contacts WHERE id = $1', [id])).rows[0];
      if (!contact) throw new NotFoundException('Not found.');
      need(ctx, areaOf(contact.kind), 'view');
      const sign = contact.kind === 'customer' ? 1 : -1;
      const from = `FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE l.contact_id = $1 AND a.system_key IN ('receivable','payable')`;
      const opening: Decimal = dec(
        (await tx.query(`SELECT coalesce(sum(l.debit - l.credit), 0) AS v ${from} AND e.entry_date < $2`, [id, q.from])).rows[0].v,
      ).times(sign);
      let running = opening;
      const rows = (
        await tx.query(
          `SELECT e.entry_date AS date, e.memo, e.source_type, e.source_id, sum(l.debit - l.credit) AS v ${from} AND e.entry_date BETWEEN $2 AND $3 GROUP BY e.id ORDER BY e.entry_date, e.entry_no`,
          [id, q.from, q.to],
        )
      ).rows.map((r) => {
        const v = dec(r.v).times(sign);
        running = running.plus(v);
        // The other person's name is on every line already, so it is left out of the wording.
        return {
          date: r.date,
          what: String(r.memo)
            .replace(`, ${contact.name}`, '')
            .replace(/ (from|to|refunded to|refunded by) .*$/, ''),
          charged: v.isPositive() ? str(v) : null,
          paid: v.isNegative() ? str(v.abs()) : null,
          balance: str(running),
        };
      });
      const org = (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0];
      return { org, contact, opening: str(opening), rows, closing: str(running) };
    });
  }
  @Get()
  async view(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query(new Zod(Range)) q: { from: string; to: string }) {
    const { org: _, ...s } = await this.load(ctx, id, q);
    return s;
  }
  @Get('pdf')
  async pdf(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Query(new Zod(Range)) q: { from: string; to: string },
    @Res() res: Response,
  ) {
    const s = await this.load(ctx, id, q);
    sendFile(res, 'statement.pdf', await statementPdf(s.org, s, q));
  }
}
