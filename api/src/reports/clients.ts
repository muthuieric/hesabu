import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AppUser } from '../auth/sessions';
import { standing } from '../billing/billing';
import { allowed, clean, Role } from '../common/access';
import { SignedIn, User, Zod, zDate } from '../common/http';
import { Limits } from '../common/limits';
import { dec, str } from '../common/money';
import { Ctx, Db } from '../db/db.service';
import { Calendar } from '../taxes/calendar';
import { waiting } from './figures';

const AT_ONCE = 4;
/** How far ahead deadlines are shown. A month's payroll taxes and VAT are due within the first 20 days of the next. */
const AHEAD = 30;

/** For someone who looks after the books of several businesses: what each one has due, and what is wrong, on one screen. */
@Controller('clients')
export class ClientsController {
  constructor(
    private readonly db: Db,
    private readonly calendar: Calendar,
    private readonly limits: Limits,
  ) {}

  @SignedIn()
  @Get()
  async list(@User() u: AppUser, @Query(new Zod(z.object({ today: zDate }))) q: { today: string }) {
    this.limits.use(`clients:${u.id}`, 30, 60);
    const all = (
      await this.db.run({ userId: u.id, readOnly: true }, (tx) =>
        tx.query(
          `SELECT o.id, o.name, o.require_mfa, m.role, r.can
           FROM memberships m JOIN organizations o ON o.id = m.org_id LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role_id WHERE m.user_id = $1 ORDER BY lower(o.name)`,
          [u.id],
        ),
      )
    ).rows;
    const mine = all
      .map((o) => ({
        o,
        ctx: {
          userId: u.id,
          orgId: o.id,
          role: o.role as Role,
          can: o.role === 'custom' ? clean(o.can) : undefined,
          readOnly: true,
        } as Ctx,
      }))
      .filter(({ ctx }) => allowed(ctx, 'accounting') || allowed(ctx, 'reports'));
    const clients: any[] = new Array(mine.length);
    let next = 0;
    // A few at a time, so that one person with many clients does not use every connection to the database.
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let i = next++; i < mine.length; i = next++) clients[i] = await this.one(mine[i].o, mine[i].ctx, u, q.today);
      }),
    );
    return { clients };
  }

  /** Each business is read by itself, with the rights this person has there, exactly as if they had opened it. */
  private async one(o: any, ctx: Ctx, u: AppUser, today: string) {
    const base = { id: o.id as string, name: o.name as string, role: o.role as string };
    if (o.require_mfa && !u.mfa) return { ...base, locked: true };
    return this.db.run(ctx, async (tx) => {
      const org = (
        await tx.query(
          `SELECT o.currency, s.is_free, s.ends_on, s.is_trial, b.is_on, b.grace_days FROM organizations o LEFT JOIN subscriptions s ON s.org_id = o.id
           CROSS JOIN billing_settings b WHERE o.id = $1`,
          [ctx.orgId],
        )
      ).rows[0];
      const todo = await waiting(tx, ctx, this.calendar, today, AHEAD);
      const late = (
        await tx.query(
          `SELECT kind, count(*)::int AS n, sum(base_total - base_paid)::numeric(18,2) AS v FROM documents
           WHERE status = 'posted' AND amount_paid < total AND due_date < $1 AND kind IN ('invoice','bill') GROUP BY kind`,
          [today],
        )
      ).rows;
      const pick = (kind: string, ok: boolean) => {
        const r = late.find((x) => x.kind === kind);
        return ok ? { count: r?.n ?? 0, amount: str(dec(r?.v ?? 0)) } : null;
      };
      const { taxes, ...rest } = todo;
      return {
        ...base,
        currency: org.currency,
        ended: standing(org, org, today).readOnly,
        taxes,
        seesTaxes: allowed(ctx, 'payroll'),
        overdue: {
          invoices: pick('invoice', allowed(ctx, 'sales') || allowed(ctx, 'reports')),
          bills: pick('bill', allowed(ctx, 'purchases') || allowed(ctx, 'reports')),
        },
        todo: rest,
        /** The last day anything was entered, which shows whose books have been left behind. */
        lastEntry: (await tx.query('SELECT max(entry_date) AS d FROM journal_entries WHERE entry_date <= $1', [today])).rows[0].d,
      };
    });
  }
}
