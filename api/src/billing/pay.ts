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
import { dec } from '../common/money';
import { audit, Ctx, Db } from '../db/db.service';
import { env } from '../env';
import { promptResult, pushPrompt } from '../mpesa/daraja';
import { Mpesa, phoneNumber } from '../mpesa/mpesa';

const Pay = z.object({ planId: zId, phone: zText(20) });

/** Paying for Hesabu from the Subscription page. The money goes to the business the operator chose, through its own M-Pesa connection. */
@Injectable()
export class SubscriptionPay implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Subscriptions');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly mpesa: Mpesa,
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
  private async receiver(): Promise<Ctx | null> {
    const r = (await this.db.pool.query('SELECT * FROM billing_receiver()')).rows[0];
    return r ? { userId: r.user_id, orgId: r.org_id, role: 'accountant' } : null;
  }

  async ask(ctx: Ctx, b: z.infer<typeof Pay>) {
    const to = env.publicUrl ? await this.receiver() : null;
    if (!to) throw new BadRequestException('Paying from here is not set up. Use the payment details on this page.');
    const phone = phoneNumber(b.phone);
    const daraja = await this.db.run({ ...to, readOnly: true }, (tx) => this.mpesa.config(tx));
    const { id, amount, code } = await this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT code, is_free FROM subscriptions WHERE org_id = $1', [ctx.orgId])).rows[0];
      if (!s || s.is_free) throw new BadRequestException('Nothing is charged for this business.');
      const p = (await tx.query('SELECT name, price, max_people FROM plans WHERE id = $1 AND is_active AND price > 0', [b.planId])).rows[0];
      if (!p) throw new BadRequestException('Choose a plan.');
      const people = (await tx.query('SELECT count(*)::int AS n FROM memberships WHERE org_id = $1', [ctx.orgId])).rows[0].n;
      if (p.max_people && people > p.max_people)
        throw new BadRequestException(
          `${p.name} allows ${p.max_people} people and you have ${people}. Remove some first, or choose a bigger plan.`,
        );
      const amount = dec(p.price).ceil();
      if (amount.greaterThan(250_000)) throw new BadRequestException('That is more than M-Pesa takes in one payment. Pay another way.');
      if (
        (
          await tx.query(
            `SELECT 1 FROM subscription_prompts WHERE org_id = $1 AND status = 'pending' AND created_at > now() - interval '3 minutes'`,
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
  private fail(ctx: Ctx, id: string, why: string) {
    return this.db.run(ctx, (tx) =>
      tx.query(`UPDATE subscription_prompts SET status = 'failed', detail = $2 WHERE id = $1 AND status = 'pending'`, [
        id,
        why.slice(0, 200),
      ]),
    );
  }

  /** Asks Safaricom how it ended. Nothing the browser or a callback says is believed. */
  async check(ctx: Ctx, id: string) {
    const read = async () =>
      (await this.db.run({ ...ctx, readOnly: true }, (tx) => tx.query('SELECT * FROM subscription_prompts WHERE id = $1', [id]))).rows[0];
    const p = await read();
    if (!p) throw new NotFoundException('Not found.');
    if (p.status === 'pending') {
      const to = await this.receiver(),
        old = Date.now() - new Date(p.created_at).getTime() > 86_400_000;
      const same = to?.orgId === p.receiver ? to : null;
      const result =
        same && p.checkout_id
          ? await promptResult((await this.db.run({ ...same, readOnly: true }, (tx) => this.mpesa.config(tx))).daraja, p.checkout_id)
          : { state: 'pending' as const, detail: undefined };
      if (result.state === 'failed') await this.fail(ctx, id, result.detail ?? 'The payment did not go through.');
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
      const known = await tx.query('SELECT 1 FROM mpesa_receipts WHERE upper(reference) = $1 AND amount = $2 AND created_at >= $3', [
        code,
        p.amount,
        p.created_at,
      ]);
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
  @Post(':id/check')
  check(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.pay.check(ctx, id);
  }
}
