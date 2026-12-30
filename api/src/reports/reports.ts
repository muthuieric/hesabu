import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { Calendar } from '../taxes/calendar';
import { Cached } from '../common/cache';
import { AnyMember, Needs } from '../common/access';
import { Org, Zod, zDate, zId } from '../common/http';
import { dec, Decimal, str, sum } from '../common/money';
import { Ctx, Db } from '../db/db.service';
import { cashFlow } from './cash-flow';
import { salesBy } from './sales';
import { agedDebt, balances, dashboard, profitAndLoss, section, vatTotals } from './figures';

const AsOf = z.object({ asOf: zDate });
const Range = z.object({ from: zDate, to: zDate }).refine((r) => r.from <= r.to, 'The start date must come first');
const PnlRange = z
  .object({ from: zDate, to: zDate, projectId: zId.optional(), locationId: z.union([zId, z.literal('main')]).optional() })
  .refine((r) => r.from <= r.to, 'The start date must come first');
const Sales = z
  .object({ from: zDate, to: zDate, by: z.enum(['product', 'customer']), locationId: z.union([zId, z.literal('main')]).optional() })
  .refine((r) => r.from <= r.to, 'The start date must come first');
const Aged = AsOf.extend({ side: z.enum(['receivable', 'payable']) });
@Needs('reports')
@Cached()
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly db: Db,
    private readonly calendar: Calendar,
  ) {}

  @Get('trial-balance')
  trialBalance(@Org() ctx: Ctx, @Query(new Zod(AsOf)) q: { asOf: string }) {
    return this.db.run(ctx, async (tx) => {
      const rows = (await balances(tx, null, q.asOf)).map((r) => {
        const n = dec(r.net);
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          debit: n.isPositive() ? str(n) : '0.00',
          credit: n.isNegative() ? str(n.negated()) : '0.00',
        };
      });
      return { rows, debit: str(sum(rows.map((r) => r.debit))), credit: str(sum(rows.map((r) => r.credit))) };
    });
  }

  @Get('profit-and-loss')
  pnl(@Org() ctx: Ctx, @Query(new Zod(PnlRange)) q: z.infer<typeof PnlRange>) {
    return this.db.run(ctx, async (tx) => profitAndLoss(await balances(tx, q.from, q.to, q.projectId ?? null, q.locationId ?? null)));
  }

  /** What sold, or who bought. */
  @Get('sales')
  sales(@Org() ctx: Ctx, @Query(new Zod(Sales)) q: z.infer<typeof Sales>) {
    return this.db.run(ctx, (tx) => salesBy(tx, q.by, q.from, q.to, q.locationId ?? null));
  }

  @Get('balance-sheet')
  balanceSheet(@Org() ctx: Ctx, @Query(new Zod(AsOf)) q: { asOf: string }) {
    return this.db.run(ctx, async (tx) => {
      const month = (await tx.query('SELECT fiscal_start_month AS m FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].m as number;
      const [y, m] = q.asOf.split('-').map(Number);
      const yearStart = `${m >= month ? y : y - 1}-${String(month).padStart(2, '0')}-01`;
      const all = await balances(tx, null, q.asOf);
      const thisYear = dec(profitAndLoss(await balances(tx, yearStart, q.asOf)).netProfit);
      const earlier = dec(profitAndLoss(all).netProfit).minus(thisYear);
      const currentAssets = section(all, (r) => r.type === 'asset' && r.subtype !== 'fixed', 1);
      const fixedAssets = section(all, (r) => r.type === 'asset' && r.subtype === 'fixed', 1);
      const currentLiabilities = section(all, (r) => r.type === 'liability' && r.subtype === 'current', -1);
      const longTermLiabilities = section(all, (r) => r.type === 'liability' && r.subtype !== 'current', -1);
      const equity = section(all, (r) => r.type === 'equity', -1);
      const equityTotal = dec(equity.total).plus(thisYear).plus(earlier);
      return {
        currentAssets,
        fixedAssets,
        currentLiabilities,
        longTermLiabilities,
        equity: { rows: equity.rows, earlierEarnings: str(earlier), thisYearEarnings: str(thisYear), total: str(equityTotal) },
        totalAssets: str(dec(currentAssets.total).plus(fixedAssets.total)),
        totalLiabilitiesAndEquity: str(dec(currentLiabilities.total).plus(longTermLiabilities.total).plus(equityTotal)),
      };
    });
  }

  @Get('cash-flow')
  cashFlow(@Org() ctx: Ctx, @Query(new Zod(Range)) q: { from: string; to: string }) {
    return this.db.run(ctx, (tx) => cashFlow(tx, q.from, q.to));
  }

  @Get('vat')
  vat(@Org() ctx: Ctx, @Query(new Zod(Range)) q: { from: string; to: string }) {
    return this.db.run(ctx, (tx) => vatTotals(tx, q.from, q.to));
  }

  /**
   * Who owes what, and how late it is, as it stood on any date.
   * Works from dated events, not from today's balances, so it always equals the Receivable or Payable account.
   */
  @Get('aged')
  aged(@Org() ctx: Ctx, @Query(new Zod(Aged)) q: z.infer<typeof Aged>) {
    return this.db.run(ctx, (tx) => agedDebt(tx, q.side, q.asOf));
  }

  /** Everything that touched one account, with a running balance. */
  @Needs('reports', 'accounting', 'banking')
  @Get('account/:id')
  account(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Query(new Zod(Range)) q: { from: string; to: string }) {
    return this.db.run(ctx, async (tx) => {
      const a = (await tx.query('SELECT id, code, name, type FROM accounts WHERE id = $1', [id])).rows[0];
      if (!a) throw new NotFoundException('Account not found.');
      const sign = a.type === 'asset' || a.type === 'expense' ? 1 : -1;
      const opening = dec(
        (
          await tx.query(
            'SELECT coalesce(sum(l.debit - l.credit),0) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.account_id = $1 AND e.entry_date < $2',
            [id, q.from],
          )
        ).rows[0].v,
      ).times(sign);
      let running: Decimal = opening;
      const rows = (
        await tx.query(
          `SELECT e.id AS entry_id, e.entry_no, e.entry_date, e.memo, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = $1 AND e.entry_date BETWEEN $2 AND $3 ORDER BY e.entry_date, e.entry_no, l.line_no`,
          [id, q.from, q.to],
        )
      ).rows.map((r) => ({ ...r, balance: str((running = running.plus(dec(r.debit).minus(r.credit).times(sign)))) }));
      return { account: a, opening: str(opening), rows, closing: str(running) };
    });
  }

  /** Everyone sees Home, but each part only if their access covers it. */
  @AnyMember()
  @Get('dashboard')
  dashboard(@Org() ctx: Ctx, @Query(new Zod(z.object({ today: zDate }))) q: { today: string }) {
    return this.db.run(ctx, (tx) => dashboard(tx, ctx, this.calendar, q.today));
  }
}
