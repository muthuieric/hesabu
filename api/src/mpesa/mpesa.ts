import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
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
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Confirm, zPassword } from '../auth/confirm';
import { Needs } from '../common/access';
import { Org, OwnerOnly, Public, Zod, zId, zOptional, zText } from '../common/http';
import { every, todayHere } from '../common/jobs';
import { Limits, network } from '../common/limits';
import { dec, str } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { open, seal } from '../common/secrets';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { env } from '../env';
import { Ledger } from '../ledger/ledger';
import { Settle, Target, zTarget } from '../documents/settle';
import { Payments } from '../payments/payments';
import { fromSafaricom } from './addresses';
import { DarajaConfig, hookBase, promptResult, pushPrompt, registerUrls } from './daraja';

const Settings = z
  .object({
    environment: z.enum(['sandbox', 'production']),
    kind: z.enum(['paybill', 'till']),
    shortcode: z
      .string()
      .trim()
      .regex(/^\d{5,10}$/, 'Use the number only'),
    till: z
      .string()
      .trim()
      .regex(/^(\d{5,10})?$/, 'Use the number only')
      .nullish()
      .transform((v) => v || null),
    accountId: zId,
    consumerKey: zOptional(300),
    consumerSecret: zOptional(300),
    passkey: zOptional(300),
    password: zPassword,
  })
  .refine((s) => s.kind === 'paybill' || s.till, 'Enter the till number');
const Ask = z.object({
  documentId: zId,
  phone: zText(20),
  amount: z.string().regex(/^[1-9]\d{0,6}$/, 'M-Pesa prompts need whole shillings, such as 1500'),
});
const List = z.object(listFields);
const SORT = { date: 'm.received_on', code: 'm.trans_id', contact: 'lower(c.name)', number: 'p.number', amount: 'm.amount' };
/** How a receipt starts its note while nobody can say it is real. */
export const UNSURE = 'Not confirmed';
const unsure = (ip?: string) =>
  `${UNSURE}: this message came from ${ip ?? 'an unknown address'}, which is not a known Safaricom address. Find it on your M-Pesa statement before you record it.`;
const TEST = 'A test payment. It is not in your books.';
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export function phoneNumber(s: string) {
  const d = s
    .replace(/[\s()+-]/g, '')
    .replace(/^0/, '254')
    .replace(/^(?=[17]\d{8}$)/, '254');
  if (!/^254[17]\d{8}$/.test(d)) throw new BadRequestException('Enter a Kenyan mobile number like 0712 345 678.');
  return d;
}

@Injectable()
export class Mpesa implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('M-Pesa');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly payments: Payments,
    private readonly settle: Settle,
  ) {}
  onApplicationBootstrap() {
    this.timer = every(30, 'M-Pesa', () => this.checkPending());
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async config(tx: Tx) {
    const s = (await tx.query('SELECT * FROM mpesa_settings')).rows[0];
    if (!s) throw new BadRequestException('Connect M-Pesa in Settings first.');
    const daraja: DarajaConfig = {
      environment: s.environment,
      kind: s.kind,
      shortcode: s.shortcode,
      till: s.till,
      consumerKey: open(s.consumer_key),
      consumerSecret: open(s.consumer_secret),
      passkey: open(s.passkey),
    };
    return { s, daraja, hook: hookBase(open(s.hook_token)) };
  }

  /** Sends a prompt to the customer's phone. */
  async ask(ctx: Ctx, b: { for: Target; phone: string; amount: string }) {
    if (!env.publicUrl) throw new BadRequestException('Add PUBLIC_URL to api/.env first, so Safaricom can answer.');
    const phone = phoneNumber(b.phone);
    const { id, cfg, number } = await this.db.run(ctx, async (tx) => {
      const cfg = await this.config(tx);
      const [document, contact] = 'contactId' in b.for ? [null, b.for.contactId] : [b.for.documentId, null];
      await tx.query(document ? 'SELECT 1 FROM documents WHERE id = $1 FOR UPDATE' : 'SELECT 1 FROM contacts WHERE id = $1 FOR UPDATE', [
        document ?? contact,
      ]);
      const due = await this.settle.due(tx, b.for);
      if (due?.currency !== 'KES') throw new BadRequestException('Choose a posted invoice in Kenyan shillings that is not paid yet.');
      if (dec(due.amount).lessThan(b.amount)) throw new ConflictException(`${due.number ?? 'This'} has only ${due.amount} left to pay.`);
      if (
        (
          await tx.query(
            `SELECT 1 FROM mpesa_requests WHERE (document_id = $1 OR contact_id = $2) AND status = 'pending' AND created_at > now() - interval '3 minutes'`,
            [document, contact],
          )
        ).rowCount
      )
        throw new ConflictException("A prompt is already waiting on the customer's phone.");
      const id = randomUUID(),
        number = due.number ?? `ACC-${id.slice(0, 8).toUpperCase()}`;
      await tx.query(
        'INSERT INTO mpesa_requests (id, org_id, document_id, contact_id, reference, phone, amount, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, ctx.orgId, document, contact, number, phone, b.amount, ctx.userId],
      );
      return { id, cfg, number };
    });
    try {
      const checkout = await pushPrompt(cfg.daraja, { phone, amount: Number(b.amount), reference: number, callback: `${cfg.hook}/push` });
      await this.db.run(ctx, async (tx) => {
        await tx.query('UPDATE mpesa_requests SET checkout_id = $2 WHERE id = $1', [id, checkout]);
        await audit(
          tx,
          ctx,
          'asked for payment of',
          'contactId' in b.for ? 'customer' : 'invoice',
          'contactId' in b.for ? b.for.contactId : b.for.documentId,
          { number },
        );
      });
    } catch (e: any) {
      await this.db.run(ctx, (tx) =>
        tx.query(`UPDATE mpesa_requests SET status = 'failed', detail = $2 WHERE id = $1`, [
          id,
          e instanceof HttpException ? e.message : 'The prompt could not be sent.',
        ]),
      );
      throw e;
    }
    return { id };
  }

  /** Finds out how a prompt ended, from Safaricom itself, and records the payment if it was paid. */
  async check(ctx: Ctx, id: string) {
    const { r, cfg } = await this.db.run(ctx, async (tx) => ({
      r: (await tx.query('SELECT * FROM mpesa_requests WHERE id = $1', [id])).rows[0],
      cfg: await this.config(tx),
    }));
    if (!r || r.status !== 'pending') return;
    const old = Date.now() - new Date(r.created_at).getTime() > 86_400_000;
    const result = r.checkout_id ? await promptResult(cfg.daraja, r.checkout_id) : { state: 'pending' as const };
    if (result.state === 'pending') {
      if (old)
        await this.db.run(ctx, (tx) =>
          tx.query(
            `UPDATE mpesa_requests SET status = 'failed', detail = 'Safaricom gave no final answer. Check your statement.' WHERE id = $1 AND status = 'pending'`,
            [id],
          ),
        );
      return;
    }
    if (result.state === 'failed') {
      await this.db.run(ctx, (tx) =>
        tx.query(`UPDATE mpesa_requests SET status = 'failed', detail = $2 WHERE id = $1 AND status = 'pending'`, [id, result.detail]),
      );
      return;
    }
    await this.db.run(ctx, async (tx) => {
      await this.serial(tx, ctx);
      const q = (
        await tx.query(
          'SELECT r.*, coalesce(r.reference, d.number) AS number FROM mpesa_requests r LEFT JOIN documents d ON d.id = r.document_id WHERE r.id = $1 FOR UPDATE OF r',
          [id],
        )
      ).rows[0];
      if (q.status !== 'pending') return;
      // A paybill sends the same payment twice: as the answer to the prompt, and as an ordinary receipt. Whichever comes second is linked, not recorded again.
      const test = cfg.s.environment !== 'production';
      let rec = (
        await tx.query(
          `SELECT m.* FROM mpesa_receipts m WHERE NOT EXISTS (SELECT 1 FROM mpesa_requests x WHERE x.receipt_id = m.id) AND m.amount = $2 AND
           (m.trans_id = $1 OR ($1::text IS NULL AND lower(m.reference) = lower($3) AND m.created_at >= $4 AND coalesce(m.note, '') NOT LIKE '${UNSURE}%')) ORDER BY m.created_at LIMIT 1`,
          [q.claimed, q.amount, q.number, q.created_at],
        )
      ).rows[0];
      // A receipt number that already belongs to other money cannot be this payment's.
      const taken = !rec && q.claimed && (await tx.query('SELECT 1 FROM mpesa_receipts WHERE trans_id = $1', [q.claimed])).rowCount;
      rec ??= (
        await tx.query(
          'INSERT INTO mpesa_receipts (org_id, trans_id, received_on, amount, reference, payer, is_dismissed, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
          [
            ctx.orgId,
            q.claimed && !taken ? q.claimed : `PENDING-${q.id}`,
            todayHere(),
            q.amount,
            q.number,
            q.phone,
            test,
            test ? TEST : null,
          ],
        )
      ).rows[0];
      await tx.query(`UPDATE mpesa_requests SET status = 'paid', detail = $3, receipt_id = $2 WHERE id = $1`, [
        id,
        rec.id,
        test ? TEST : null,
      ]);
      if (!rec.payment_id && !test)
        await this.tryAllocate(tx, ctx, rec, q.document_id ? { documentId: q.document_id } : { contactId: q.contact_id });
    });
  }

  async checkPending() {
    for (const r of (await this.db.pool.query('SELECT * FROM mpesa_due()')).rows) {
      await this.check({ userId: r.created_by, orgId: r.org_id, role: 'accountant' }, r.id).catch((e) =>
        this.log.error(`Checking a prompt failed: ${e?.message}`),
      );
    }
  }

  /** One M-Pesa event at a time per business, so two messages about one payment cannot both record it. */
  serial(tx: Tx, ctx: Ctx) {
    return tx.query('SELECT pg_advisory_xact_lock(7203302, hashtext($1))', [ctx.orgId]);
  }

  private async tryAllocate(tx: Tx, ctx: Ctx, rec: any, to: Target) {
    await tx.query('SAVEPOINT allocate');
    try {
      await this.allocate(tx, ctx, rec, to);
      await tx.query('RELEASE SAVEPOINT allocate');
    } catch (e: any) {
      if (!(e instanceof HttpException) && !String(e?.code).startsWith('HB')) throw e;
      await tx.query('ROLLBACK TO SAVEPOINT allocate');
      await tx.query('UPDATE mpesa_receipts SET note = $2 WHERE id = $1', [rec.id, String(e.message).slice(0, 300)]);
    }
  }
  async allocate(tx: Tx, ctx: Ctx, rec: any, to: Target) {
    const { contactId, allocations } = await this.settle.allocate(tx, ctx, to, rec.received_on, rec.amount);
    const s = (await tx.query('SELECT account_id FROM mpesa_settings')).rows[0];
    const p = await this.payments.create(tx, ctx, {
      kind: 'received',
      contactId,
      date: rec.received_on,
      accountId: s.account_id,
      method: 'mpesa',
      reference: rec.trans_id.startsWith('PENDING-') ? null : rec.trans_id,
      wht: '0',
      vatWithheld: '0',
      allocations,
    });
    await tx.query('UPDATE mpesa_receipts SET payment_id = $2, note = NULL WHERE id = $1', [rec.id, p.id]);
    return p;
  }

  async owner(token: string): Promise<Ctx | null> {
    if (!/^[\w-]{20,100}$/.test(token)) return null;
    const r = (await this.db.pool.query('SELECT * FROM mpesa_hook($1)', [hash(token)])).rows[0];
    return r ? { userId: r.user_id, orgId: r.org_id, role: 'accountant' } : null;
  }

  /** The answer to a prompt. It only says when to ask Safaricom, and what the receipt number is if it came from Safaricom. */
  async onPush(ctx: Ctx, body: any, sure: boolean) {
    const cb = body?.Body?.stkCallback,
      checkout = String(cb?.CheckoutRequestID ?? '');
    const items = Object.fromEntries(
      (Array.isArray(cb?.CallbackMetadata?.Item) ? cb.CallbackMetadata.Item : []).map((i: any) => [i?.Name, i?.Value]),
    );
    const id = await this.db.run(ctx, async (tx) => {
      const r = (
        await tx.query(`SELECT id, amount FROM mpesa_requests WHERE checkout_id = $1 AND status = 'pending' FOR UPDATE`, [checkout])
      ).rows[0];
      if (!r) return null;
      const receipt = String(items.MpesaReceiptNumber ?? '');
      if (sure && String(cb.ResultCode) === '0' && /^[A-Z0-9]{8,20}$/.test(receipt) && dec(r.amount).equals(Number(items.Amount) || 0))
        await tx.query('UPDATE mpesa_requests SET claimed = $2 WHERE id = $1', [r.id, receipt]);
      return r.id as string;
    });
    if (id) await this.check(ctx, id);
  }

  /**
   * Money paid straight to the paybill or till, without a prompt. Safaricom has no way to ask about these, so only its own addresses are
   * believed. Anything else waits for a person and changes nothing.
   */
  async onReceipt(ctx: Ctx, b: any, from?: string) {
    const sure = fromSafaricom(from);
    const id = String(b?.TransID ?? ''),
      amount = String(b?.TransAmount ?? ''),
      t = String(b?.TransTime ?? '');
    if (!/^[A-Z0-9]{8,20}$/.test(id) || !/^\d{1,10}(\.\d{1,2})?$/.test(amount) || !(Number(amount) > 0)) return;
    const said = /^\d{14}$/.test(t) ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : '',
      real = z.iso.date().safeParse(said).success && said <= todayHere(),
      on = real ? said : todayHere();
    const reference =
        String(b.BillRefNumber ?? '')
          .trim()
          .slice(0, 100) || null,
      payer =
        [b.FirstName, b.MiddleName, b.LastName]
          .filter((x) => typeof x === 'string' && x)
          .join(' ')
          .slice(0, 100) || null;
    await this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT environment, shortcode, till FROM mpesa_settings')).rows[0];
      if (![s.shortcode, s.till].includes(String(b.BusinessShortCode))) return;
      await this.serial(tx, ctx);
      const known = (await tx.query('SELECT * FROM mpesa_receipts WHERE trans_id = $1', [id])).rows[0];
      // A made-up message must not stand in the way of the real one with the same number.
      const replace = sure && known && !known.payment_id && known.note?.startsWith(UNSURE);
      if (known && !replace) {
        if (sure && (!known.payer || /^\d+$/.test(known.payer)))
          await tx.query('UPDATE mpesa_receipts SET payer = coalesce($2, payer) WHERE id = $1', [known.id, payer]);
        return;
      }
      const keep = async (note: string | null, dismissed = false) =>
        (
          await tx.query(
            `INSERT INTO mpesa_receipts (org_id, trans_id, received_on, amount, reference, payer, note, is_dismissed) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (org_id, trans_id) DO UPDATE SET received_on = $3, amount = $4, reference = $5, payer = $6, note = $7, is_dismissed = $8 RETURNING *`,
            [ctx.orgId, id, on, amount, reference, payer, note, dismissed],
          )
        ).rows[0];
      if (s.environment !== 'production') return void (await keep(TEST, true));
      const typed = (await tx.query(`SELECT 1 FROM payments WHERE kind = 'received' AND status = 'posted' AND upper(reference) = $1`, [id]))
        .rowCount;
      if (!sure) {
        if (typed) return;
        this.log.warn(`A payment message came from ${from}, which is not a known Safaricom address. It waits for a person.`);
        return void (await keep(unsure(from)));
      }
      // The prompt may have been confirmed before its receipt number was known.
      const waiting = (
        await tx.query(
          `SELECT m.id, m.payment_id FROM mpesa_receipts m WHERE m.trans_id LIKE 'PENDING-%' AND m.amount = $1 AND lower(m.reference) = lower($2) AND m.created_at > now() - interval '2 days' ORDER BY m.created_at LIMIT 1`,
          [amount, reference],
        )
      ).rows[0];
      if (waiting) {
        if (replace)
          await tx.query(`UPDATE mpesa_receipts SET trans_id = 'REPLACED-' || id, is_dismissed = true WHERE id = $1`, [known.id]);
        await tx.query('UPDATE mpesa_receipts SET trans_id = $2, payer = coalesce($3, payer) WHERE id = $1', [waiting.id, id, payer]);
        if (waiting.payment_id) await tx.query('UPDATE payments SET reference = $2 WHERE id = $1', [waiting.payment_id, id]);
        return;
      }
      if (typed) return; // by hand already
      const rec = await keep(null);
      // When the person who runs Hesabu is paid for a subscription, the business that paid carries on at once.
      if ((await tx.query('SELECT subscription_receipt($1,$2,$3,$4,$5) AS ok', [ctx.orgId, reference, amount, id, on])).rows[0].ok)
        await tx.query(`UPDATE mpesa_receipts SET note = 'A Hesabu subscription. It was extended.' WHERE id = $1`, [rec.id]);
      // People type "inv 12", "INV-00012" or just "12".
      const n = reference?.match(/^\s*(?:inv(?:oice)?)?[\s#-]*0*(\d{1,9})\s*$/i)?.[1];
      const d =
        n &&
        (
          await tx.query(`SELECT id FROM documents WHERE kind = 'invoice' AND status = 'posted' AND currency = 'KES' AND number = $1`, [
            `INV-${n.padStart(5, '0')}`,
          ])
        ).rows[0];
      if (d) await this.tryAllocate(tx, ctx, rec, { documentId: d.id });
    });
  }
}

@Needs('sales')
@Controller('mpesa')
export class MpesaController {
  constructor(
    private readonly db: Db,
    private readonly mpesa: Mpesa,
    private readonly ledger: Ledger,
    private readonly confirm: Confirm,
  ) {}

  @Get('settings')
  settings(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT environment, kind, shortcode, till, account_id, registered_at FROM mpesa_settings')).rows[0];
      return { settings: s ?? null, publicUrl: env.publicUrl || null };
    });
  }
  @OwnerOnly()
  @Put('settings')
  async save(@Org() ctx: Ctx, @Body(new Zod(Settings)) b: z.infer<typeof Settings>) {
    await this.confirm.password(ctx.userId, b.password);
    if (b.environment === 'production' && env.publicUrl && !env.publicUrl.startsWith('https://'))
      throw new BadRequestException('Live M-Pesa needs a secure address. Set PUBLIC_URL in api/.env to one that starts with https://.');
    await this.db.run(ctx, async (tx) => {
      await this.ledger.checkAccounts(tx, [b.accountId], (a) => a.subtype === 'bank', 'Choose the account this money arrives in.');
      const old = (await tx.query('SELECT * FROM mpesa_settings FOR UPDATE')).rows[0];
      // Secrets are never sent back to the browser. Leaving a box empty keeps the saved one.
      const keep = (v: string | null, k: string) => {
        if (v) return seal(v);
        if (old) return old[k];
        throw new BadRequestException('Enter the consumer key, consumer secret and passkey.');
      };
      const token = old ? open(old.hook_token) : randomBytes(32).toString('base64url');
      const same = old && old.shortcode === b.shortcode && old.environment === b.environment;
      await tx.query(
        `INSERT INTO mpesa_settings (org_id, environment, kind, shortcode, till, account_id, consumer_key, consumer_secret, passkey, hook_token, hook_hash, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (org_id) DO UPDATE SET environment=$2, kind=$3, shortcode=$4, till=$5, account_id=$6, consumer_key=$7, consumer_secret=$8, passkey=$9, updated_by=$12, registered_at = CASE WHEN $13 THEN mpesa_settings.registered_at END`,
        [
          ctx.orgId,
          b.environment,
          b.kind,
          b.shortcode,
          b.till,
          b.accountId,
          keep(b.consumerKey, 'consumer_key'),
          keep(b.consumerSecret, 'consumer_secret'),
          keep(b.passkey, 'passkey'),
          seal(token),
          hash(token),
          ctx.userId,
          !!same,
        ],
      );
      await audit(tx, ctx, 'updated', 'M-Pesa connection', null, { number: b.shortcode, environment: b.environment });
    });
    void this.confirm.tellOwners(
      ctx,
      'M-Pesa connection',
      `Customers now pay to ${b.kind} ${b.kind === 'till' ? b.till : b.shortcode}, in ${b.environment === 'production' ? 'live' : 'test'} mode.`,
    );
    return { ok: true };
  }
  @OwnerOnly()
  @Post('register')
  async register(@Org() ctx: Ctx) {
    this.reachable();
    const c = await this.db.run(ctx, (tx) => this.mpesa.config(tx));
    await registerUrls(c.daraja, c.hook);
    await this.db.run(ctx, async (tx) => {
      await tx.query('UPDATE mpesa_settings SET registered_at = now()');
      await audit(tx, ctx, 'registered', 'M-Pesa connection', null);
    });
    return { ok: true };
  }
  /** For when the secret address may have been seen by someone. If Safaricom has the old one it must accept the new one first, so no payment goes missing. */
  @OwnerOnly()
  @HttpCode(200)
  @Post('new-address')
  async renew(@Org() ctx: Ctx, @Body(new Zod(z.object({ password: zPassword }))) b: { password: string }) {
    await this.confirm.password(ctx.userId, b.password);
    const c = await this.db.run(ctx, (tx) => this.mpesa.config(tx)),
      token = randomBytes(32).toString('base64url');
    if (c.s.registered_at) {
      this.reachable();
      await registerUrls(c.daraja, hookBase(token));
    }
    await this.db.run(ctx, async (tx) => {
      await tx.query(
        'UPDATE mpesa_settings SET hook_token = $1, hook_hash = $2, registered_at = CASE WHEN registered_at IS NOT NULL THEN now() END',
        [seal(token), hash(token)],
      );
      await audit(tx, ctx, 'made a new address for', 'M-Pesa connection', null);
    });
    return { ok: true };
  }
  private reachable() {
    if (!env.publicUrl.startsWith('https://'))
      throw new BadRequestException('Safaricom only sends to a public https:// address. Set PUBLIC_URL in api/.env.');
    if (/mpesa|m-pesa|safaricom/i.test(env.publicUrl))
      throw new BadRequestException('Safaricom rejects addresses containing "mpesa" or "safaricom". Use another domain name.');
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('requests')
  ask(@Org() ctx: Ctx, @Body(new Zod(Ask)) b: z.infer<typeof Ask>) {
    return this.mpesa.ask(ctx, { for: { documentId: b.documentId }, phone: b.phone, amount: b.amount });
  }
  @HttpCode(200)
  @Post('requests/:id/check')
  async check(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    await this.mpesa.check(ctx, id);
    const r = await this.db.run(
      ctx,
      async (tx) => (await tx.query('SELECT id, status, detail FROM mpesa_requests WHERE id = $1', [id])).rows[0],
    );
    if (!r) throw new NotFoundException('Not found.');
    return r;
  }

  @Get('receipts')
  receipts(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => ({
      waiting: (
        await tx.query(
          `SELECT m.id, m.trans_id, m.received_on, m.amount, m.reference, m.payer, m.note, c.id AS contact_id, c.name AS contact FROM mpesa_receipts m
           LEFT JOIN mpesa_requests r ON r.receipt_id = m.id LEFT JOIN documents d ON d.id = r.document_id LEFT JOIN contacts c ON c.id = coalesce(r.contact_id, d.contact_id)
           WHERE m.payment_id IS NULL AND NOT m.is_dismissed ORDER BY m.received_on, m.created_at LIMIT 1000`,
        )
      ).rows,
    }));
  }
  /** Everything recorded so far, a page at a time. */
  @Get('recorded')
  recorded(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size),
      where = new Where()
        .add('m.payment_id IS NOT NULL')
        .search(q.q, ['m.trans_id', 'm.reference', 'm.payer', 'p.number', 'c.name'], 'm.amount')
        .dates('m.received_on', q.from, q.to);
    const from = `FROM mpesa_receipts m JOIN payments p ON p.id = m.payment_id JOIN contacts c ON c.id = p.contact_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const rows = await tx.query(
        `SELECT m.id, m.trans_id, m.received_on, m.amount, m.reference, m.payer, p.number, p.status, c.name AS contact ${from} ${orderBy(SORT, q, 'm.received_on DESC, m.created_at DESC', 'm.created_at DESC, m.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n);
    });
  }
  @Post('receipts/:id/allocate')
  allocate(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zTarget)) b: Target) {
    return this.db.run(ctx, async (tx) => {
      const r = (await tx.query('SELECT * FROM mpesa_receipts WHERE id = $1 AND NOT is_dismissed FOR UPDATE', [id])).rows[0];
      if (!r) throw new NotFoundException('Receipt not found.');
      if (r.payment_id) throw new ConflictException('This is already recorded.');
      const p = await this.mpesa.allocate(tx, ctx, r, b);
      return { number: p.number };
    });
  }
  @Post('receipts/:id/dismiss')
  dismiss(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('UPDATE mpesa_receipts SET is_dismissed = true WHERE id = $1 AND payment_id IS NULL RETURNING trans_id', [
        id,
      ]);
      if (!r.rowCount) throw new NotFoundException('Receipt not found.');
      await audit(tx, ctx, 'dismissed', 'M-Pesa receipt', id, { number: r.rows[0].trans_id });
      return { id };
    });
  }
}

/** Addresses Safaricom calls. The long random token in the address says which business it is for, and keeps strangers out. */
@Public()
@SkipThrottle()
@Controller('hooks/:token')
export class MpesaHooks {
  private readonly log = new Logger('M-Pesa');
  constructor(
    private readonly mpesa: Mpesa,
    private readonly limits: Limits,
  ) {}
  /** Safaricom itself is never turned away, because it may not send a payment twice. */
  private async take(req: Request, token: string, work: (ctx: Ctx, sure: boolean) => Promise<void>) {
    const sure = fromSafaricom(req.ip);
    if (!sure) this.limits.use(`hooks:${network(req.ip)}`, 300, 60);
    const ctx = await this.mpesa.owner(token);
    if (!ctx) throw new NotFoundException('Not found.');
    await work(ctx, sure);
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }
  /** The prompt is checked again by the background job, so a failure here loses nothing. */
  @HttpCode(200)
  @Post('push')
  push(@Req() req: Request, @Param('token') t: string, @Body() b: unknown) {
    return this.take(req, t, (c, sure) => this.mpesa.onPush(c, b, sure).catch((e) => this.log.error(`Prompt answer: ${e?.message}`)));
  }
  /** Failures here return an error on purpose, because this message is the only record of the payment. */
  @HttpCode(200)
  @Post('confirm')
  confirm(@Req() req: Request, @Param('token') t: string, @Body() b: unknown) {
    return this.take(req, t, (c) => this.mpesa.onReceipt(c, b, req.ip));
  }
  @HttpCode(200)
  @Post('validate')
  validate(@Req() req: Request, @Param('token') t: string) {
    return this.take(req, t, async () => undefined);
  }
}
