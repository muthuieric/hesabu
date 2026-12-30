import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { EvenUnpaid, Org, OwnerOnly, Zod, zId, zText } from '../common/http';
import { every, todayHere } from '../common/jobs';
import { Limits } from '../common/limits';
import { dec, str } from '../common/money';
import { Cards } from '../cards/cards';
import { openPayment, outcome, Outcome } from '../cards/paystack';
import { CardPay } from '../documents/links';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { env } from '../env';
import { promptResult, pushPrompt } from '../mpesa/daraja';
import { Mpesa, phoneNumber, UNSURE } from '../mpesa/mpesa';

const Pay = z.object({ planId: zId, phone: zText(20) });
const PayByCard = CardPay.extend({ planId: zId });
/** An unfinished payment page is offered again for this long. */
const REUSE = 12 * 3_600_000;
const GIVE_UP = 3 * 86_400_000;

/** Paying for Hesabu from the Subscription page. The money goes to the business the operator chose, through its own M-Pesa connection. */
@Injectable()
export class SubscriptionPay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Subscriptions');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly mpesa: Mpesa,
    private readonly cards: Cards,
  ) {}
  onApplicationBootstrap() {
    this.timer = every(30, 'Subscriptions', async () => {
      for (const p of (await this.db.pool.query('SELECT * FROM subscription_prompts_due()')).rows)
        await this.check({ userId: p.created_by, orgId: p.org_id, role: 'owner' }, p.id).catch((e) =>
          this.log.error(`Checking a payment failed: ${e?.message}`),
        );
    });
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async receiver(by: 'mpesa' | 'card' = 'mpesa'): Promise<Ctx | null> {
    const r = (await this.db.pool.query(`SELECT * FROM ${by === 'card' ? 'billing_card_receiver' : 'billing_receiver'}()`)).rows[0];
    return r ? { userId: r.user_id, orgId: r.org_id, role: 'accountant' } : null;
  }

  /** The plan someone chose, if this business can be on it. */
  private async plan(tx: Tx, ctx: Ctx, planId: string) {
    const s = (await tx.query('SELECT code, is_free FROM subscriptions WHERE org_id = $1', [ctx.orgId])).rows[0];
    if (!s || s.is_free) throw new BadRequestException('Nothing is charged for this business.');
    const p = (await tx.query('SELECT name, price, max_people FROM plans WHERE id = $1 AND is_active AND price > 0', [planId])).rows[0];
    if (!p) throw new BadRequestException('Choose a plan.');
    const people = (await tx.query('SELECT count(*)::int AS n FROM memberships WHERE org_id = $1', [ctx.orgId])).rows[0].n;
    if (p.max_people && people > p.max_people)
      throw new BadRequestException(
        `${p.name} allows ${p.max_people} people and you have ${people}. Remove some first, or choose a bigger plan.`,
      );
    return { s, p };
  }

  async ask(ctx: Ctx, b: z.infer<typeof Pay>) {
    const to = env.publicUrl ? await this.receiver() : null;
    if (!to) throw new BadRequestException('Paying from here is not set up. Use the payment details on this page.');
    const phone = phoneNumber(b.phone);
    const daraja = await this.db.run({ ...to, readOnly: true }, (tx) => this.mpesa.config(tx));
    const { id, amount, code } = await this.db.run(ctx, async (tx) => {
      const { s, p } = await this.plan(tx, ctx, b.planId);
      const amount = dec(p.price).ceil();
      if (amount.greaterThan(250_000)) throw new BadRequestException('That is more than M-Pesa takes in one payment. Pay another way.');
      if (
        (
          await tx.query(
            `SELECT 1 FROM subscription_prompts WHERE org_id = $1 AND method = 'mpesa' AND status = 'pending' AND created_at > now() - interval '3 minutes'`,
            [ctx.orgId],
          )
        ).rowCount
      )
        throw new ConflictException('A prompt is already waiting on the phone.');
      const r = await tx.query(
        'INSERT INTO subscription_prompts (org_id, receiver, plan_id, phone, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [ctx.orgId, to.orgId, b.planId, phone, amount.toFixed(2), ctx.userId],
      );
      await audit(tx, ctx, 'started paying for', 'subscription', null, { number: p.name });
      return { id: r.rows[0].id as string, amount, code: s.code as string };
    });
    try {
      const checkout = await pushPrompt(daraja.daraja, {
        phone,
        amount: amount.toNumber(),
        reference: code,
        callback: `${daraja.hook}/push`,
      });
      await this.db.run(ctx, (tx) => tx.query('UPDATE subscription_prompts SET checkout_id = $2 WHERE id = $1', [id, checkout]));
    } catch (e: any) {
      await this.fail(ctx, id, e instanceof HttpException ? e.message : 'The prompt could not be sent.');
      throw e;
    }
    return { id };
  }
  /** Gives the address of Paystack's page for a plan. The card is typed there and never reaches Hesabu. */
  async card(ctx: Ctx, b: z.infer<typeof PayByCard>): Promise<{ url: string } | { paid: true }> {
    const to = env.publicUrl ? await this.receiver('card') : null;
    if (!to) throw new BadRequestException('Paying by card is not set up. Use the payment details on this page.');
    // Finding out about unfinished tries first means someone who already paid is never asked to pay again.
    const open = `method = 'card' AND status = 'pending'`;
    for (const x of (
      await this.db.run({ ...ctx, readOnly: true }, (tx) =>
        tx.query(`SELECT id FROM subscription_prompts WHERE org_id = $1 AND ${open} ORDER BY created_at DESC LIMIT 5`, [ctx.orgId]),
      )
    ).rows)
      if ((await this.check(ctx, x.id)).status === 'paid') return { paid: true };
    const s = await this.db.run({ ...to, readOnly: true }, (tx) => this.cards.settings(tx));
    const job = await this.db.run(ctx, async (tx) => {
      const { p } = await this.plan(tx, ctx, b.planId),
        amount = str(dec(p.price));
      const old = (
        await tx.query(
          `SELECT url, created_at FROM subscription_prompts WHERE org_id = $1 AND ${open} AND plan_id = $2 AND amount = $3 AND receiver = $4 AND url IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
          [ctx.orgId, b.planId, amount, to.orgId],
        )
      ).rows[0];
      if (old && Date.now() - new Date(old.created_at).getTime() < REUSE) return { url: old.url as string };
      const { rows } = await tx.query(
        `INSERT INTO subscription_prompts (org_id, receiver, plan_id, method, amount, created_by, next_check) VALUES ($1,$2,$3,'card',$4,$5, now() + interval '2 minutes') RETURNING id`,
        [ctx.orgId, to.orgId, b.planId, amount, ctx.userId],
      );
      await audit(tx, ctx, 'started paying for', 'subscription', null, { number: p.name });
      return { id: rows[0].id as string, amount };
    });
    if (!('id' in job)) return { url: job.url };
    try {
      const url = await openPayment(s!.key, {
        email: b.email,
        cents: dec(job.amount!).times(100).toNumber(),
        reference: job.id!,
        back: `${env.publicUrl}/settings/subscription`,
      });
      await this.db.run(ctx, (tx) => tx.query('UPDATE subscription_prompts SET url = $2 WHERE id = $1', [job.id, url]));
      return { url };
    } catch (e: any) {
      await this.fail(ctx, job.id!, e instanceof HttpException ? e.message : 'The payment page could not be opened.');
      throw e;
    }
  }
  private fail(ctx: Ctx, id: string, why: string) {
    return this.db.run(ctx, (tx) =>
      tx.query(`UPDATE subscription_prompts SET status = 'failed', detail = $2 WHERE id = $1 AND status = 'pending'`, [
        id,
        why.slice(0, 200),
      ]),
    );
  }

  /** Asks Paystack how a card payment stands. */
  private async checkCard(ctx: Ctx, p: any) {
    const to = await this.receiver('card'),
      late = () => this.fail(ctx, p.id, 'It was not finished.'),
      old = Date.now() - new Date(p.created_at).getTime() > GIVE_UP;
    const s = to?.orgId === p.receiver ? await this.db.run({ ...to!, readOnly: true }, (tx) => this.cards.settings(tx)) : null;
    if (!s) return old ? late() : undefined;
    // Asked for less and less often, so that a page nobody finished does not keep Paystack busy.
    await this.db.run(ctx, (tx) =>
      tx.query(
        `UPDATE subscription_prompts SET checks = checks + 1, next_check = now() + least(power(2, least(checks, 8)), 180) * interval '1 minute' WHERE id = $1 AND status = 'pending'`,
        [p.id],
      ),
    );
    const o = await outcome(s.key, p.id);
    if (o.paid && o.live && o.currency === 'KES' && dec(o.cents).equals(dec(p.amount).times(100))) return this.doneByCard(to!, p, o);
    if (o.paid)
      this.log.error(`Paystack's answer for subscription payment ${p.id} does not match what was asked: ${o.currency} ${o.cents}.`);
    if (o.state === 'reversed') return this.fail(ctx, p.id, 'It was refunded.');
    // A declined card can be tried again on the same page, so only time ends it.
    if (old) return late();
  }
  /** The money waits among the receiver's card payments, for them to set against an invoice of their own or dismiss. */
  private doneByCard(to: Ctx, p: any, o: Outcome) {
    return this.db.run(to, async (tx) => {
      const at = o.paidAt ? new Date(o.paidAt) : null,
        on = at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString('en-CA', { timeZone: env.timeZone }) : todayHere();
      const code = (await tx.query('SELECT subscription_prompt_paid($1,$2,$3) AS code', [p.id, to.orgId, on])).rows[0].code;
      if (code)
        await tx.query(
          `INSERT INTO card_payments (id, org_id, about, is_live, amount, fee, status, state, paid_on, detail) VALUES ($1,$2,$3,true,$4,$5,'paid','success',$6,'A Hesabu subscription. It was extended.')`,
          [p.id, to.orgId, `Subscription ${code}`, p.amount, str(dec(o.feeCents).dividedBy(100)), on],
        );
    });
  }

  /** Asks Safaricom how it ended. Nothing the browser or a callback says is believed. */
  async check(ctx: Ctx, id: string) {
    const read = async () =>
      (await this.db.run({ ...ctx, readOnly: true }, (tx) => tx.query('SELECT * FROM subscription_prompts WHERE id = $1', [id]))).rows[0];
    const p = await read();
    if (!p) throw new NotFoundException('Not found.');
    if (p.status === 'pending' && p.method === 'card') await this.checkCard(ctx, p);
    else if (p.status === 'pending') {
      const to = await this.receiver(),
        old = Date.now() - new Date(p.created_at).getTime() > 86_400_000;
      const same = to?.orgId === p.receiver ? to : null;
      const daraja = same && p.checkout_id ? (await this.db.run({ ...same, readOnly: true }, (tx) => this.mpesa.config(tx))).daraja : null;
      const result = daraja ? await promptResult(daraja, p.checkout_id) : { state: 'pending' as const, detail: undefined };
      if (result.state === 'failed') await this.fail(ctx, id, result.detail ?? 'The payment did not go through.');
      else if (result.state === 'paid' && daraja!.environment !== 'production')
        await this.fail(ctx, id, 'The test payment worked. Nothing was extended, because M-Pesa is in test mode.');
      else if (result.state === 'paid') await this.done(same!, p);
      else if (old) await this.fail(ctx, id, 'Safaricom gave no final answer. Tell us if the money left your phone.');
    }
    const now = await read();
    return { id, status: now.status, detail: now.detail };
  }
  /** In the receiver's books, so it takes turns with ordinary paybill messages about the same money. */
  private done(to: Ctx, p: any) {
    return this.db.run(to, async (tx) => {
      await this.mpesa.serial(tx, to);
      const code = (await tx.query('SELECT subscription_prompt_paid($1,$2,$3) AS code', [p.id, to.orgId, todayHere()])).rows[0].code;
      if (!code) return;
      const known = await tx.query(
        `SELECT 1 FROM mpesa_receipts WHERE upper(reference) = $1 AND amount = $2 AND created_at >= $3 AND coalesce(note, '') NOT LIKE '${UNSURE}%'`,
        [code, p.amount, p.created_at],
      );
      // A paybill reports the same payment again with its receipt number, and that message then completes this row.
      if (!known.rowCount)
        await tx.query(
          'INSERT INTO mpesa_receipts (org_id, trans_id, received_on, amount, reference, payer, note) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [to.orgId, `PENDING-${p.id}`, todayHere(), p.amount, code, p.phone, 'A Hesabu subscription. It was extended.'],
        );
    });
  }
}

@OwnerOnly()
@Controller('billing/pay')
export class SubscriptionPayController {
  constructor(
    private readonly pay: SubscriptionPay,
    private readonly limits: Limits,
  ) {}
  @EvenUnpaid()
  @OwnerOnly()
  @Post()
  ask(@Org() ctx: Ctx, @Body(new Zod(Pay)) b: z.infer<typeof Pay>) {
    this.limits.use(`subscription:${ctx.orgId}`, 10, 3600, 'You have tried several times already.');
    return this.pay.ask(ctx, b);
  }
  @EvenUnpaid()
  @OwnerOnly()
  @HttpCode(200)
  @Post('card')
  card(@Org() ctx: Ctx, @Body(new Zod(PayByCard)) b: z.infer<typeof PayByCard>) {
    this.limits.use(`subscription-card:${ctx.orgId}`, 20, 3600, 'You have tried several times already.');
    return this.pay.card(ctx, b);
  }
  @EvenUnpaid()
  @OwnerOnly()
  @HttpCode(200)
  @Post(':id/check')
  check(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.pay.check(ctx, id);
  }
}
