import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { Needs } from '../common/access';
import { Org, Zod, zId, zMoney } from '../common/http';
import { dec, str, sum } from '../common/money';
import { audit, Ctx, Db } from '../db/db.service';
import { Ledger } from '../ledger/ledger';

const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12');
const Save = z.object({ start: zMonth, rows: z.array(z.object({ accountId: zId, months: z.array(zMoney).length(12) })).max(300) });
const months = (start: string) => {
  const [y, m] = start.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 10));
};

@Needs('accounting')
@Controller('budgets')
export class BudgetsController {
  constructor(
    private readonly db: Db,
    private readonly ledger: Ledger,
  ) {}

  @Get()
  get(@Org() ctx: Ctx, @Query(new Zod(z.object({ start: zMonth }))) q: { start: string }) {
    const list = months(q.start);
    return this.db.run(ctx, async (tx) => {
      const rows = (await tx.query('SELECT account_id, month, amount FROM budgets WHERE month = ANY($1::date[])', [list])).rows;
      return {
        months: list,
        rows: [...new Set(rows.map((r) => r.account_id))].map((id) => ({
          accountId: id,
          months: list.map((m) => rows.find((r) => r.account_id === id && r.month === m)?.amount ?? '0.00'),
        })),
      };
    });
  }
  /** Replaces the whole year at once, so removing a row removes its budget. */
  @Put()
  save(@Org() ctx: Ctx, @Body(new Zod(Save)) b: z.infer<typeof Save>) {
    const list = months(b.start);
    return this.db.run(ctx, async (tx) => {
      if (b.rows.length)
        await this.ledger.checkAccounts(
          tx,
          b.rows.map((r) => r.accountId),
          (a) => a.type === 'income' || a.type === 'expense',
          'Budgets are for active income and expense accounts.',
        );
      await tx.query('DELETE FROM budgets WHERE month = ANY($1::date[])', [list]);
      for (const r of b.rows)
        for (const [i, amount] of r.months.entries())
          if (Number(amount))
            await tx.query('INSERT INTO budgets (org_id, account_id, month, amount) VALUES ($1,$2,$3,$4)', [
              ctx.orgId,
              r.accountId,
              list[i],
              amount,
            ]);
      await audit(tx, ctx, 'saved', 'budget', null, { number: b.start });
      return { ok: true };
    });
  }

  @Needs('reports')
  @Cached()
  @Get('report')
  report(
    @Org() ctx: Ctx,
    @Query(new Zod(z.object({ from: zMonth, to: zMonth }).refine((r) => r.from <= r.to, 'The first month must come first')))
    q: { from: string; to: string },
  ) {
    return this.db.run(ctx, async (tx) => {
      const rows = (
        await tx.query(
          `WITH actual AS (SELECT l.account_id, sum(l.debit - l.credit) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                         WHERE e.entry_date >= $1 AND e.entry_date < ($2::date + interval '1 month') GROUP BY l.account_id),
              plan AS (SELECT account_id, sum(amount) AS v FROM budgets WHERE month BETWEEN $1 AND $2 GROUP BY account_id)
         SELECT a.id, a.code, a.name, a.type, (CASE WHEN a.type = 'income' THEN -1 ELSE 1 END * coalesce(x.v, 0))::numeric(18,2) AS actual, coalesce(p.v, 0)::numeric(18,2) AS budget
         FROM accounts a LEFT JOIN actual x ON x.account_id = a.id LEFT JOIN plan p ON p.account_id = a.id
         WHERE a.type IN ('income','expense') AND (coalesce(x.v, 0) <> 0 OR p.v IS NOT NULL) ORDER BY a.code`,
          [`${q.from}-01`, `${q.to}-01`],
        )
      ).rows;
      const part = (t: string) => {
        const list = rows.filter((r) => r.type === t).map((r) => ({ ...r, difference: str(dec(r.actual).minus(r.budget)) }));
        return {
          rows: list,
          actual: str(sum(list.map((r) => r.actual))),
          budget: str(sum(list.map((r) => r.budget))),
          difference: str(sum(list.map((r) => r.difference))),
        };
      };
      const income = part('income'),
        expenses = part('expense'),
        minus = (k: 'actual' | 'budget' | 'difference') => str(dec(income[k]).minus(expenses[k]));
      return { income, expenses, profit: { actual: minus('actual'), budget: minus('budget'), difference: minus('difference') } };
    });
  }
}
