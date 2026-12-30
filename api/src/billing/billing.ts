import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { Confirm } from '../auth/confirm';
import type { AppUser } from '../auth/sessions';
import { AnyMember } from '../common/access';
import { Org, SignedIn, User, zDate, zId, zMoney, zName, Zod, zOptional } from '../common/http';
import { todayHere } from '../common/jobs';
import { Ctx, Db } from '../db/db.service';
import { env } from '../env';

/** Where a business stands, in words the screen can use. Without a row nothing is charged. */
export function standing(
  s: { is_free: boolean; ends_on: string | null; is_trial: boolean } | null,
  b: { is_on: boolean; grace_days: number },
  today: string,
) {
  if (!b.is_on || !s || s.is_free || !s.ends_on) return { state: 'free' as const, daysLeft: null, readOnly: false };
  const daysLeft = Math.round((Date.parse(s.ends_on) - Date.parse(today)) / 86_400_000);
  const readOnly = daysLeft < -b.grace_days;
  return {
    state: readOnly ? ('stopped' as const) : daysLeft < 0 ? ('late' as const) : s.is_trial ? ('trial' as const) : ('paid' as const),
    daysLeft,
    readOnly,
  };
}

@Controller('billing')
export class BillingController {
  constructor(private readonly db: Db) {}
  /** What this business pays for Hesabu, and how. */
  @AnyMember()
  @Get()
  mine(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const b = (await tx.query('SELECT is_on, grace_days, how_to_pay FROM billing_settings')).rows[0];
      const s =
        (
          await tx.query(
            'SELECT s.*, p.name AS plan, p.max_people FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id WHERE s.org_id = $1',
            [ctx.orgId],
          )
        ).rows[0] ?? null;
      const now = standing(s, b, todayHere());
      if (now.state === 'free') return { ...now, plans: [], payments: [] };
      return {
        ...now,
        endsOn: s.ends_on,
        plan: s.plan,
        code: s.code,
        howToPay: b.how_to_pay,
        planId: s.plan_id,
        people: (await tx.query('SELECT count(*)::int AS n FROM memberships WHERE org_id = $1', [ctx.orgId])).rows[0].n,
        maxPeople: s.is_trial ? null : s.max_people,
        /** Whether pressing Pay can send an M-Pesa prompt, or the money has to be sent by hand. */
        canPay: ctx.role === 'owner' && !!env.publicUrl && !!(await tx.query('SELECT 1 FROM billing_receiver()')).rowCount,
        canPayByCard: ctx.role === 'owner' && !!env.publicUrl && !!(await tx.query('SELECT 1 FROM billing_card_receiver()')).rowCount,
        plans: (await tx.query('SELECT id, name, about, price, months, max_people FROM plans WHERE is_active ORDER BY months, price')).rows,
        prompts:
          ctx.role === 'owner'
            ? (
                await tx.query(
                  `SELECT s.id, p.name AS plan, s.method, s.amount, s.status, s.detail, s.created_at FROM subscription_prompts s JOIN plans p ON p.id = s.plan_id
                   WHERE s.status <> 'paid' AND (s.method = 'mpesa' OR s.status = 'failed') AND s.created_at > now() - interval '30 days' ORDER BY s.created_at DESC LIMIT 10`,
                )
              ).rows
            : [],
        payments:
          ctx.role === 'owner'
            ? (
                await tx.query(
                  'SELECT plan, amount, reference, paid_on, ends_on FROM subscription_payments WHERE org_id = $1 ORDER BY id DESC LIMIT 24',
                  [ctx.orgId],
                )
              ).rows
            : [],
      };
    });
  }
}

const Plan = z.object({
  name: zName(60),
  about: zOptional(300),
  price: zMoney,
  months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  maxPeople: z.number().int().min(1).max(100_000).nullish(),
  isActive: z.boolean().default(true),
});
type Plan = z.infer<typeof Plan>;
const Settings = z.object({
  isOn: z.boolean(),
  trialDays: z.number().int().min(0).max(365),
  graceDays: z.number().int().min(0).max(90),
  howToPay: zOptional(500),
  billingOrgId: zId.nullish(),
  /** Needed only when this changes where subscription money goes. */
  password: z.string().max(200).nullish(),
});
const Paid = z.object({ planId: zId, amount: zMoney, reference: zOptional(60), paidOn: zDate });
const Set_ = z
  .object({ mode: z.enum(['free', 'until']), endsOn: zDate.nullish() })
  .refine((s) => s.mode === 'free' || s.endsOn, 'Choose the date');

/** For the person who runs this server: plans, and which business has paid. It shows names and dates, and never anyone's books. */
@Controller('operator/billing')
export class OperatorBillingController {
  constructor(
    private readonly db: Db,
    private readonly confirm: Confirm,
  ) {}
  private as<T>(u: AppUser, work: Parameters<Db['run']>[1]) {
    if (!u.operator) throw new ForbiddenException('Only the person who runs this server can do this.');
    return this.db.run({ role: 'operator', userId: u.id }, work) as Promise<T>;
  }
  @SignedIn()
  @Get()
  all(@User() u: AppUser) {
    return this.as(u, async (tx) => {
      const settings = (await tx.query('SELECT is_on, trial_days, grace_days, how_to_pay, billing_org_id FROM billing_settings')).rows[0],
        today = todayHere();
      const subs = new Map(
        (await tx.query('SELECT s.*, p.name AS plan FROM subscriptions s LEFT JOIN plans p ON p.id = s.plan_id')).rows.map((s) => [
          s.org_id,
          s,
        ]),
      );
      return {
        settings,
        plans: (await tx.query('SELECT id, name, about, price, months, max_people, is_active FROM plans ORDER BY NOT is_active, price'))
          .rows,
        mine: (
          await tx.query(
            `SELECT o.id, o.name FROM organizations o JOIN memberships m ON m.org_id = o.id AND m.user_id = $1 AND m.role = 'owner' ORDER BY o.name`,
            [u.id],
          )
        ).rows,
        businesses: (await tx.query('SELECT * FROM businesses() ORDER BY created_at DESC')).rows.map((b) => {
          const s = subs.get(b.id) ?? null;
          return {
            ...b,
            code: s?.code ?? null,
            plan: s?.plan ?? null,
            endsOn: s?.ends_on ?? null,
            ...standing(s, { ...settings, is_on: true }, today),
          };
        }),
        payments: (
          await tx.query(
            'SELECT p.id, b.name, p.plan, p.amount, p.reference, p.paid_on, p.ends_on FROM subscription_payments p JOIN businesses() b ON b.id = p.org_id ORDER BY p.id DESC LIMIT 1000',
          )
        ).rows,
      };
    });
  }
  @SignedIn()
  @Put('settings')
  async settings(@User() u: AppUser, @Body(new Zod(Settings)) b: z.infer<typeof Settings>) {
    const old = await this.as<{ how_to_pay: string | null; billing_org_id: string | null }>(
      u,
      async (tx) => (await tx.query('SELECT how_to_pay, billing_org_id FROM billing_settings')).rows[0],
    );
    if ((old.how_to_pay ?? '') !== (b.howToPay ?? '') || old.billing_org_id !== (b.billingOrgId ?? null)) {
      if (!b.password) throw new BadRequestException('Enter your password to change where subscription money goes.');
      await this.confirm.password(u.id, b.password);
    }
    return this.as(u, async (tx) => {
      if (b.isOn && !(await tx.query('SELECT 1 FROM plans WHERE is_active')).rowCount) throw new BadRequestException('Add a plan first.');
      if (
        b.billingOrgId &&
        !(await tx.query(`SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND role = 'owner'`, [b.billingOrgId, u.id]))
          .rowCount
      )
        throw new BadRequestException('Choose a business of your own.');
      await tx.query('UPDATE billing_settings SET is_on = $1, trial_days = $2, grace_days = $3, how_to_pay = $4, billing_org_id = $5', [
        b.isOn,
        b.trialDays,
        b.graceDays,
        b.howToPay,
        b.billingOrgId ?? null,
      ]);
      return { ok: true };
    });
  }
  @SignedIn()
  @Post('plans')
  addPlan(@User() u: AppUser, @Body(new Zod(Plan as z.ZodType<Plan>)) b: Plan) {
    return this.as(
      u,
      async (tx) =>
        (
          await tx.query('INSERT INTO plans (name, about, price, months, is_active, max_people) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [
            b.name,
            b.about,
            b.price,
            b.months,
            b.isActive,
            b.maxPeople ?? null,
          ])
        ).rows[0],
    );
  }
  @SignedIn()
  @Put('plans/:id')
  changePlan(@User() u: AppUser, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Plan as z.ZodType<Plan>)) b: Plan) {
    return this.as(u, async (tx) => {
      const r = await tx.query(
        'UPDATE plans SET name = $2, about = $3, price = $4, months = $5, is_active = $6, max_people = $7 WHERE id = $1',
        [id, b.name, b.about, b.price, b.months, b.isActive, b.maxPeople ?? null],
      );
      if (!r.rowCount) throw new NotFoundException('Plan not found.');
      return { id };
    });
  }
  /** Free for good, or paid up to a date you choose. A business that had no subscription gets its payment code here. */
  @SignedIn()
  @Put('businesses/:id')
  set(@User() u: AppUser, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Set_)) b: z.infer<typeof Set_>) {
    return this.as(u, async (tx) => {
      if (!(await tx.query('SELECT 1 FROM businesses() WHERE id = $1', [id])).rowCount) throw new NotFoundException('Business not found.');
      await tx.query(
        `INSERT INTO subscriptions (org_id, code, is_free, ends_on) VALUES ($1, new_code(), $2, $3) ON CONFLICT (org_id) DO UPDATE SET is_free = $2, ends_on = $3, is_trial = false`,
        [id, b.mode === 'free', b.mode === 'free' ? null : b.endsOn],
      );
      return { id };
    });
  }
  /** For payments that did not come by M-Pesa, or came with the wrong account number. */
  @SignedIn()
  @HttpCode(200)
  @Post('businesses/:id/paid')
  paid(@User() u: AppUser, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Paid)) b: z.infer<typeof Paid>) {
    return this.as(u, async (tx) => {
      if (!(await tx.query('SELECT 1 FROM businesses() WHERE id = $1', [id])).rowCount) throw new NotFoundException('Business not found.');
      await tx.query('INSERT INTO subscriptions (org_id, code, ends_on) VALUES ($1, new_code(), $2) ON CONFLICT (org_id) DO NOTHING', [
        id,
        b.paidOn,
      ]);
      return (await tx.query('SELECT extend_subscription($1,$2,$3,$4,$5) AS "endsOn"', [id, b.planId, b.amount, b.reference, b.paidOn]))
        .rows[0];
    });
  }
}
