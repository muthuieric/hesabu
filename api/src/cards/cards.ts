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
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, OwnerOnly, Public, Zod, zId, zOptional } from '../common/http';
import { every, todayHere } from '../common/jobs';
import { dec, str } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { open, seal } from '../common/secrets';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { env } from '../env';
import { Expenses } from '../expenses/expenses';
import { Ledger } from '../ledger/ledger';
import { Payments } from '../payments/payments';
import { checkKey, openPayment, outcome, Outcome } from './paystack';

const Settings = z.object({
  secretKey: zOptional(200),
  isOn: z.boolean(),
  /** Empty makes an account called Paystack Balance. */
  accountId: zId.nullish(),
  feeAccountId: zId,
});
const List = z.object({ ...listFields, show: z.enum(['test']).optional() });
const SORT = { date: 'p.paid_on', invoice: 'd.number', contact: 'lower(c.name)', number: 'y.number', fee: 'p.fee', amount: 'p.amount' };
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** An unfinished payment page is offered again for this long, so pressing Pay twice does not open two payments. */
const REUSE = 12 * 3_600_000;
const GIVE_UP = 3 * 86_400_000;

@Injectable()
export class Cards implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Cards');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly payments: Payments,
    private readonly expenses: Expenses,
  ) {}
  onApplicationBootstrap() {
    this.timer = every(30, 'Cards', () => this.checkPending());
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  private async settings(tx: Tx) {
    const s = (await tx.query('SELECT * FROM card_settings')).rows[0];
    return s ? { ...s, key: open(s.secret_key) as string } : null;
  }

  /** What a customer can pay by card now, or null. Also whether a card payment came in that the business has not recorded yet. */
  async payable(tx: Tx, d: any): Promise<{ card: { amount: string; test: boolean } | null; received: string | null }> {
    if (d.kind !== 'invoice') return { card: null, received: null };
    const got = (
      await tx.query(
        `SELECT amount FROM card_payments WHERE document_id = $1 AND status = 'paid' AND is_live AND payment_id IS NULL AND NOT is_dismissed LIMIT 1`,
        [d.id],
      )
    ).rows[0];
    if (got) return { card: null, received: got.amount };
    const s = (await tx.query('SELECT is_live FROM card_settings WHERE is_on')).rows[0];
    const can =
      s &&
      env.publicUrl &&
      d.status === 'posted' &&
      d.currency === 'KES' &&
      dec(d.balance).greaterThan(0) &&
      (await tx.query('SELECT currency FROM organizations WHERE id = current_org()')).rows[0].currency === 'KES';
    return { card: can ? { amount: str(dec(d.balance)), test: !s.is_live } : null, received: null };
  }

  /** Sends a customer to Paystack's page. The amount is always what is left on the invoice. */
  async start(ctx: Ctx, documentId: string, email: string): Promise<{ url: string } | { paid: true }> {
    // Finding out about the last try first means someone who already paid is never asked to pay again.
    const last = (
      await this.db.run({ ...ctx, readOnly: true }, (tx) =>
        tx.query(`SELECT id FROM card_payments WHERE document_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [
          documentId,
        ]),
      )
    ).rows[0];
    if (last && (await this.check(ctx, last.id)).status === 'paid') return { paid: true };

    const job = await this.db.run(ctx, async (tx) => {
      const d = (
        await tx.query(
          'SELECT id, kind, number, status, currency, total - amount_paid AS balance FROM documents WHERE id = $1 FOR UPDATE',
          [documentId],
        )
      ).rows[0];
      const s = await this.settings(tx),
        { card } = await this.payable(tx, d);
      if (!s || !card) throw new BadRequestException('This cannot be paid by card here. Use the payment details on it.');
      const p = (
        await tx.query(`SELECT * FROM card_payments WHERE document_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`, [
          documentId,
        ])
      ).rows[0];
      const age = p && Date.now() - new Date(p.created_at).getTime();
      if (p && !p.url && age < 30_000) throw new ConflictException('The payment page is opening. Try again in a moment.');
      if (
        p?.url &&
        p.is_live === s.is_live &&
        p.amount === card.amount &&
        age < REUSE &&
        ['abandoned', 'ongoing', 'pending', 'processing'].includes(p.state)
      )
        return { url: p.url as string };
      const { rows } = await tx.query(
        'INSERT INTO card_payments (org_id, document_id, is_live, amount) VALUES ($1,$2,$3,$4) RETURNING id',
        [ctx.orgId, documentId, s.is_live, card.amount],
      );
      return { id: rows[0].id as string, key: s.key, amount: card.amount };
    });
    if ('url' in job) return { url: job.url! };
    try {
      const url = await openPayment(job.key!, {
        email,
        cents: dec(job.amount!).times(100).toNumber(),
        reference: job.id!,
        // The invoice's secret is not in this address, so Paystack never sees it. The browser remembers it.
        back: `${env.publicUrl}/view`,
      });
      await this.db.run(ctx, (tx) => tx.query('UPDATE card_payments SET url = $2 WHERE id = $1', [job.id, url]));
      return { url };
    } catch (e: any) {
      await this.db.run(ctx, (tx) =>
        tx.query(`UPDATE card_payments SET status = 'failed', detail = $2 WHERE id = $1 AND status = 'pending'`, [
          job.id,
          e instanceof HttpException ? e.message.slice(0, 200) : 'The payment page could not be opened.',
        ]),
      );
      throw e;
    }
  }

  /** Finds out from Paystack how a payment ended, and records it if it was paid. Nothing a browser or a message says is believed. */
  async check(who: Ctx, id: string, documentId?: string): Promise<{ status: string; detail: string | null; test: boolean }> {
    const { p, s } = await this.db.run({ ...who, readOnly: true }, async (tx) => ({
      p: (await tx.query('SELECT * FROM card_payments WHERE id = $1', [id])).rows[0],
      s: await this.settings(tx),
    }));
    if (!p || !s || (documentId && p.document_id !== documentId)) throw new NotFoundException('Not found.');
    const say = (x: any) => ({ status: x.status as string, detail: x.detail as string | null, test: !p.is_live });
    if (p.status === 'paid') return say(p);
    const o = await outcome(s.key, id);
    // Recording needs more rights than the customer or salesperson who caused it has.
    const ctx: Ctx = { userId: s.updated_by, orgId: who.orgId, role: 'accountant' };
    return this.db.run(ctx, async (tx) => {
      const q = (await tx.query('SELECT * FROM card_payments WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (q.status === 'paid') return say(q);
      if (o.paid && o.live === q.is_live && o.currency === 'KES' && o.cents > 0) return say(await this.paid(tx, ctx, q, o));
      if (o.paid) this.log.error(`Paystack's answer for ${id} does not match what was asked: ${o.currency}, ${o.live ? 'live' : 'test'}.`);
      // A declined card can be tried again on the same page, so only time or a refund ends it.
      const over = q.status === 'failed' || o.state === 'reversed' || Date.now() - new Date(q.created_at).getTime() > GIVE_UP;
      const detail = o.state === 'reversed' ? 'It was refunded.' : o.state === 'failed' ? (o.detail ?? 'The card was declined.') : null;
      const { rows } = await tx.query(
        `UPDATE card_payments SET status = $2, state = $3, detail = $4, checks = checks + 1, next_check = now() + least(power(2, least(checks, 8)), 180) * interval '1 minute' WHERE id = $1 RETURNING *`,
        [id, over ? 'failed' : 'pending', o.state, detail ?? (over ? (q.detail ?? 'It was not finished.') : null)],
      );
      return say(rows[0]);
    });
  }

  private async paid(tx: Tx, ctx: Ctx, q: any, o: Outcome) {
    const at = o.paidAt ? new Date(o.paidAt) : null,
      on = at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString('en-CA', { timeZone: env.timeZone }) : todayHere();
    const amount = str(dec(o.cents).dividedBy(100)),
      fee = str(dec(o.feeCents).dividedBy(100));
    const p = (
      await tx.query(
        `UPDATE card_payments SET status = 'paid', state = 'success', amount = $2, fee = $3, paid_on = $4, detail = $5 WHERE id = $1 RETURNING *`,
        [q.id, amount, fee, on, q.is_live ? null : 'A test payment. It is not in your books.'],
      )
    ).rows[0];
    if (!p.is_live) return p;
    await tx.query('SAVEPOINT record');
    try {
      await this.record(tx, ctx, p, p.document_id);
      await tx.query('RELEASE SAVEPOINT record');
    } catch (e: any) {
      // Such as an invoice paid another way meanwhile, or closed books. The money did arrive, so a person decides.
      if (!(e instanceof HttpException) && !String(e?.code).startsWith('HB')) throw e;
      await tx.query('ROLLBACK TO SAVEPOINT record');
      await tx.query('UPDATE card_payments SET detail = $2 WHERE id = $1', [p.id, String(e.message).slice(0, 300)]);
    }
    return p;
  }

  /** The full amount settles the invoice, and Paystack's fee is an expense. Both go through the account where Paystack holds the money. */
  async record(tx: Tx, ctx: Ctx, p: any, documentId: string) {
    const d = (
      await tx.query(`SELECT contact_id, number FROM documents WHERE id = $1 AND kind = 'invoice' AND currency = 'KES'`, [documentId])
    ).rows[0];
    if (!d) throw new BadRequestException('Choose an invoice in Kenyan shillings.');
    const s = (await tx.query('SELECT account_id, fee_account_id FROM card_settings')).rows[0];
    const pay = await this.payments.create(tx, ctx, {
      kind: 'received',
      contactId: d.contact_id,
      date: p.paid_on,
      accountId: s.account_id,
      method: 'card',
      reference: p.id,
      wht: '0',
      vatWithheld: '0',
      allocations: [{ documentId, amount: p.amount }],
    });
    const fee = dec(p.fee).greaterThan(0)
      ? await this.expenses.create(tx, ctx, {
          date: p.paid_on,
          payee: 'Paystack',
          description: `Card fee on ${d.number}`,
          reference: p.id,
          paidFromId: s.account_id,
          accountId: s.fee_account_id,
          taxRateId: null,
          projectId: null,
          locationId: null,
          fileIds: [],
          total: p.fee,
        })
      : null;
    await tx.query('UPDATE card_payments SET payment_id = $2, expense_id = $3, detail = NULL WHERE id = $1', [
      p.id,
      pay.id,
      fee?.id ?? null,
    ]);
    return pay;
  }

  async checkPending() {
    for (const r of (await this.db.pool.query('SELECT * FROM card_due()')).rows)
      await this.check({ userId: r.user_id, orgId: r.org_id, role: 'accountant' }, r.id).catch(async (e) => {
        this.log.error(`Checking a card payment failed: ${e?.message}`);
        // One that keeps failing must not hold up the others.
        await this.db
          .run({ userId: r.user_id, orgId: r.org_id, role: 'accountant' }, (tx) =>
            tx.query(`UPDATE card_payments SET next_check = now() + interval '10 minutes' WHERE id = $1`, [r.id]),
          )
          .catch(() => undefined);
      });
  }
  async owner(token: string): Promise<Ctx | null> {
    if (!/^[\w-]{20,100}$/.test(token)) return null;
    const r = (await this.db.pool.query('SELECT * FROM card_hook($1)', [hash(token)])).rows[0];
    return r ? { userId: r.user_id, orgId: r.org_id, role: 'accountant' } : null;
  }
}

@Needs('sales')
@Controller('cards')
export class CardsController {
  constructor(
    private readonly db: Db,
    private readonly cards: Cards,
    private readonly ledger: Ledger,
  ) {}

  @Get('settings')
  settings(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT is_live, is_on, account_id, fee_account_id, hook_token FROM card_settings')).rows[0];
      return {
        settings: s ? { isLive: s.is_live, isOn: s.is_on, accountId: s.account_id, feeAccountId: s.fee_account_id } : null,
        // The secret key itself is never sent back. This address is, because the owner has to give it to Paystack.
        hook: s && ctx.role === 'owner' && env.publicUrl ? `${env.publicUrl}/api/hooks/${open(s.hook_token)}/paystack` : null,
        publicUrl: env.publicUrl || null,
      };
    });
  }
  @OwnerOnly()
  @Put('settings')
  async save(@Org() ctx: Ctx, @Body(new Zod(Settings)) b: z.infer<typeof Settings>) {
    if (b.secretKey) {
      if (/^pk_/.test(b.secretKey)) throw new BadRequestException('That is the public key. Enter the secret key, which starts with sk_.');
      if (!/^sk_(test|live)_\w{10,}$/.test(b.secretKey))
        throw new BadRequestException('A Paystack secret key starts with sk_live_ or sk_test_.');
      await checkKey(b.secretKey);
    }
    return this.db.run(ctx, async (tx) => {
      if ((await tx.query('SELECT currency FROM organizations WHERE id = current_org()')).rows[0].currency !== 'KES')
        throw new BadRequestException('Card payments work only for a business that keeps its books in Kenyan shillings.');
      const old = (await tx.query('SELECT * FROM card_settings FOR UPDATE')).rows[0];
      if (!b.secretKey && !old) throw new BadRequestException('Enter the secret key.');
      await this.ledger.checkAccounts(
        tx,
        [b.feeAccountId],
        (a) => a.type === 'expense' && !a.system_key,
        'Choose an expense account for the fees.',
      );
      if (b.accountId)
        await this.ledger.checkAccounts(
          tx,
          [b.accountId],
          (a) => a.subtype === 'bank',
          'Choose the account where Paystack holds your money.',
        );
      const accountId = b.accountId ?? (await this.balanceAccount(tx, ctx));
      const token = old ? open(old.hook_token) : randomBytes(32).toString('base64url'),
        live = b.secretKey ? b.secretKey.startsWith('sk_live_') : old.is_live;
      await tx.query(
        `INSERT INTO card_settings (org_id, secret_key, is_live, is_on, account_id, fee_account_id, hook_token, hook_hash, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (org_id) DO UPDATE SET secret_key=$2, is_live=$3, is_on=$4, account_id=$5, fee_account_id=$6, updated_by=$9`,
        [
          ctx.orgId,
          b.secretKey ? seal(b.secretKey) : old.secret_key,
          live,
          b.isOn,
          accountId,
          b.feeAccountId,
          seal(token),
          hash(token),
          ctx.userId,
        ],
      );
      await audit(tx, ctx, 'updated', 'card connection', null, { mode: live ? 'live' : 'test', on: b.isOn });
      return { ok: true };
    });
  }
  private async balanceAccount(tx: Tx, ctx: Ctx): Promise<string> {
    const had = (await tx.query(`SELECT id FROM accounts WHERE name = 'Paystack Balance' AND subtype = 'bank' AND is_active LIMIT 1`))
      .rows[0];
    if (had) return had.id;
    const { rows } = await tx.query(
      `INSERT INTO accounts (org_id, code, name, type, subtype)
       SELECT $1, n::text, 'Paystack Balance', 'asset', 'bank' FROM generate_series(1030, 1099) n
       WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.code = n::text) ORDER BY n LIMIT 1 RETURNING id`,
      [ctx.orgId],
    );
    if (!rows[0]) throw new BadRequestException('Choose the account where Paystack holds your money.');
    return rows[0].id;
  }

  @Get()
  list(@Org() ctx: Ctx) {
    const from = 'FROM card_payments p JOIN documents d ON d.id = p.document_id JOIN contacts c ON c.id = d.contact_id';
    const cols = 'p.id, p.paid_on, p.amount, p.fee, p.detail, p.is_live, d.number AS invoice, c.name AS contact';
    return this.db.run(ctx, async (tx) => ({
      waiting: (
        await tx.query(
          `SELECT ${cols} ${from} WHERE p.status = 'paid' AND p.is_live AND p.payment_id IS NULL AND NOT p.is_dismissed ORDER BY p.paid_on, p.created_at LIMIT 1000`,
        )
      ).rows,
    }));
  }
  /** Everything recorded so far, a page at a time. */
  @Get('recorded')
  recorded(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size),
      where = new Where()
        .add(q.show === 'test' ? 'NOT p.is_live' : 'p.is_live')
        .add(`p.status = 'paid'`)
        .add('(p.payment_id IS NOT NULL OR NOT p.is_live)')
        .search(q.q, ['d.number', 'y.number', 'c.name'], 'p.amount')
        .dates('p.paid_on', q.from, q.to);
    const from = `FROM card_payments p JOIN documents d ON d.id = p.document_id JOIN contacts c ON c.id = d.contact_id LEFT JOIN payments y ON y.id = p.payment_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const rows = await tx.query(
        `SELECT p.id, p.paid_on, p.amount, p.fee, p.is_live, d.number AS invoice, c.name AS contact, y.number, y.status ${from} ${orderBy(SORT, q, 'p.paid_on DESC, p.created_at DESC', 'p.created_at DESC, p.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n);
    });
  }
  @Post(':id/allocate')
  allocate(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(z.object({ documentId: zId }))) b: { documentId: string },
  ) {
    // The fee is an expense, which a salesperson may not add by themselves. It belongs to this payment, so it is recorded with it.
    return this.db.run({ ...ctx, role: 'accountant', can: undefined }, async (tx) => {
      const p = (
        await tx.query(`SELECT * FROM card_payments WHERE id = $1 AND status = 'paid' AND is_live AND NOT is_dismissed FOR UPDATE`, [id])
      ).rows[0];
      if (!p) throw new NotFoundException('Payment not found.');
      if (p.payment_id) throw new ConflictException('This is already recorded.');
      return { number: (await this.cards.record(tx, ctx, p, b.documentId)).number };
    });
  }
  @Post(':id/dismiss')
  dismiss(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        `UPDATE card_payments SET is_dismissed = true WHERE id = $1 AND status = 'paid' AND is_live AND payment_id IS NULL AND NOT is_dismissed RETURNING amount`,
        [id],
      );
      if (!r.rowCount) throw new NotFoundException('Payment not found.');
      await audit(tx, ctx, 'dismissed', 'card payment', id, { amount: r.rows[0].amount });
      return { id };
    });
  }
}

/** Where Paystack says something happened. The message is only a hint to go and ask Paystack, so a forged one can do nothing. */
@Public()
@SkipThrottle()
@Controller('hooks/:token/paystack')
export class CardHooks {
  constructor(private readonly cards: Cards) {}
  /** An error here makes Paystack send the message again later, and the background job asks as well. */
  @Public()
  @HttpCode(200)
  @Post()
  async take(@Param('token') token: string, @Body() b: any) {
    const ctx = await this.cards.owner(token);
    if (!ctx) throw new NotFoundException('Not found.');
    const reference = b?.data?.reference;
    if (b?.event === 'charge.success' && typeof reference === 'string' && UUID.test(reference))
      await this.cards.check(ctx, reference).catch((e) => {
        if (!(e instanceof NotFoundException)) throw e; // a payment made outside Hesabu is not ours to record
      });
    return { ok: true };
  }
}
