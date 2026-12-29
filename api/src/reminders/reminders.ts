import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, OwnerOnly, Zod, zOptional, zText } from '../common/http';
import { every, todayHere } from '../common/jobs';
import { canEmail } from '../common/mailer';
import { open, seal } from '../common/secrets';
import { sendSms } from '../common/sms';
import { audit, Ctx, Db } from '../db/db.service';
import { env } from '../env';
import { Mail } from '../mail/mail';
import { longDate, money } from '../mail/pdf';
import { phone } from '../payroll/returns';

const Settings = z.object({
  isActive: z.boolean(),
  days: z
    .array(z.number().int().min(-30).max(120))
    .min(1, 'Choose at least one day')
    .max(8)
    .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
  byEmail: z.boolean(),
  bySms: z.boolean(),
});
const Sms = z.object({
  username: zText(60),
  apiKey: z.string().trim().min(20, 'Copy the whole API key').max(200).nullish(),
  sender: zOptional(20),
});
const DAILY = 300; // texts a business may send in a day, so a stolen account cannot run up a bill
const CATCH_UP = 3; // a reminder missed by more days than this is skipped, so turning this on never sends a pile of old ones

@Injectable()
export class Reminders implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Reminders');
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly mail: Mail,
  ) {}
  onApplicationBootstrap() {
    this.timer = every(1800, 'Reminders', async () => {
      // Nobody wants a payment reminder at night.
      const hour = Number(new Date().toLocaleTimeString('en-GB', { timeZone: env.timeZone, hour: '2-digit' }).slice(0, 2));
      if (hour >= 8 && hour < 18) await this.runAll(todayHere());
    });
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  text(org: any, d: any, today: string) {
    const amount = `${d.currency} ${money(d.balance)}`,
      late = d.due_date < today,
      when = late ? `was due on ${longDate(d.due_date)}` : d.due_date === today ? 'is due today' : `is due on ${longDate(d.due_date)}`;
    const pay = String(org.payment_details ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      subject: `${late ? 'Reminder' : 'Coming up'}: invoice ${d.number} from ${org.name}`,
      long: `Hello ${d.contact},\n\nInvoice ${d.number} for ${amount} ${when}. A copy is attached.${org.payment_details ? `\n\nHow to pay:\n${org.payment_details}` : ''}\n\nIf you have already paid, thank you, and please ignore this message.\n\n${org.name}`,
      short:
        `Hello ${d.contact}. Invoice ${d.number} from ${org.name} for ${amount} ${when}.${pay && pay.length <= 90 ? ` ${pay}.` : ''} If already paid, please ignore.`.slice(
          0,
          459,
        ),
    };
  }

  private async sms(ctx: Ctx, to: string, message: string) {
    const s = await this.db.run(ctx, async (tx) => {
      const n = (await tx.query(`SELECT count(*)::int AS n FROM reminders_sent WHERE channel = 'sms' AND at > now() - interval '1 day'`))
        .rows[0].n;
      if (n >= DAILY) throw new BadRequestException(`This business has reached its limit of ${DAILY} texts a day.`);
      return (await tx.query('SELECT username, api_key, sender FROM sms_settings')).rows[0];
    });
    if (!s) throw new BadRequestException("Connect Africa's Talking in Settings first.");
    await sendSms({ username: s.username, apiKey: open(s.api_key), sender: s.sender }, to, message);
  }

  /** Sends one, and keeps a note of what happened either way. */
  async send(ctx: Ctx, id: string, channel: 'email' | 'sms', today: string, step: number | null, message?: string) {
    const { d, org } = await this.mail.load(ctx, id);
    if (d.kind !== 'invoice' || d.status !== 'posted' || !/[1-9]/.test(d.balance))
      throw new BadRequestException('Only unpaid invoices need a reminder.');
    const t = this.text(org, d, today),
      to = channel === 'email' ? d.email : phone(d.phone);
    let failed: Error | null = null;
    if (!to) failed = new BadRequestException(`${d.contact} has no ${channel === 'email' ? 'email address' : 'Kenyan mobile number'}.`);
    else
      try {
        if (channel === 'email') await this.mail.send(ctx, id, { to, subject: t.subject, message: message ?? t.long });
        else await this.sms(ctx, to, message ?? t.short);
      } catch (e: any) {
        failed = e;
      }
    await this.db.run(ctx, async (tx) => {
      await tx.query(
        `INSERT INTO reminders_sent (org_id, document_id, step, channel, recipient, error) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (document_id, step, channel) WHERE step IS NOT NULL DO UPDATE SET error = $6, tries = reminders_sent.tries + 1, at = now(), recipient = $5`,
        [ctx.orgId, id, step, channel, to ?? '', failed ? failed.message.slice(0, 300) : null],
      );
      if (!failed) await audit(tx, ctx, 'reminded a customer about', 'invoice', id, { number: d.number, to });
    });
    if (failed) throw failed;
    return { to };
  }

  /** Everything due today, for every business that turned this on. Each step goes out once, and a failed one is tried three times. */
  async runAll(today: string) {
    let sent = 0;
    for (const o of (await this.db.pool.query('SELECT * FROM reminders_on()')).rows) {
      const ctx: Ctx = { userId: o.user_id, orgId: o.org_id, role: 'accountant' };
      const due = await this.db.run(
        ctx,
        async (tx) =>
          (
            await tx.query(
              `WITH steps AS (
                 SELECT DISTINCT ON (d.id) d.id, x AS step, c.email, c.phone, s.by_email, s.by_sms FROM reminder_settings s CROSS JOIN unnest(s.days) x
                 JOIN documents d ON d.org_id = s.org_id AND d.kind = 'invoice' AND d.status = 'posted' AND d.amount_paid < d.total
                 JOIN contacts c ON c.id = d.contact_id AND NOT c.no_reminders
                 WHERE d.due_date + x <= $1::date AND d.due_date + x > $1::date - $2::int AND d.issue_date <= $1 ORDER BY d.id, x DESC)
               SELECT t.id, t.step, w.channel FROM steps t CROSS JOIN LATERAL (VALUES ('email', t.by_email AND t.email IS NOT NULL), ('sms', t.by_sms AND t.phone IS NOT NULL)) w(channel, wanted)
               WHERE w.wanted AND NOT EXISTS (SELECT 1 FROM reminders_sent r WHERE r.document_id = t.id AND r.step = t.step AND r.channel = w.channel AND (r.error IS NULL OR r.tries >= 3)) LIMIT 500`,
              [today, CATCH_UP],
            )
          ).rows,
      );
      for (const r of due)
        await this.send(ctx, r.id, r.channel, today, r.step)
          .then(() => sent++)
          .catch((e) => this.log.warn(`A reminder failed: ${e?.message}`));
    }
    return sent;
  }
}

@Needs('sales')
@Controller('reminders')
export class RemindersController {
  constructor(
    private readonly db: Db,
    private readonly reminders: Reminders,
    private readonly mail: Mail,
  ) {}
  @Get('settings')
  settings(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => ({
      settings: (await tx.query('SELECT is_active, days, by_email, by_sms FROM reminder_settings')).rows[0] ?? {
        is_active: false,
        days: [-3, 1, 7, 14],
        by_email: true,
        by_sms: false,
      },
      sms: (await tx.query('SELECT username, sender FROM sms_settings')).rows[0] ?? null,
      canEmail: canEmail(),
    }));
  }
  @OwnerOnly()
  @Put('settings')
  save(@Org() ctx: Ctx, @Body(new Zod(Settings)) b: z.infer<typeof Settings>) {
    return this.db.run(ctx, async (tx) => {
      if (b.isActive && !b.byEmail && !b.bySms) throw new BadRequestException('Choose email, SMS or both.');
      if (b.bySms && !(await tx.query('SELECT 1 FROM sms_settings')).rowCount)
        throw new BadRequestException("Connect Africa's Talking first.");
      await tx.query(
        `INSERT INTO reminder_settings (org_id, is_active, days, by_email, by_sms, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (org_id) DO UPDATE SET is_active = $2, days = $3, by_email = $4, by_sms = $5, updated_by = $6`,
        [ctx.orgId, b.isActive, b.days, b.byEmail, b.bySms, ctx.userId],
      );
      await audit(tx, ctx, b.isActive ? 'turned on' : 'turned off', 'payment reminders', null);
      return { ok: true };
    });
  }
  @OwnerOnly()
  @Put('sms')
  connect(@Org() ctx: Ctx, @Body(new Zod(Sms)) b: z.infer<typeof Sms>) {
    return this.db.run(ctx, async (tx) => {
      const had = (await tx.query('SELECT api_key FROM sms_settings')).rows[0];
      if (!b.apiKey && !had) throw new BadRequestException('Enter the API key.');
      await tx.query(
        `INSERT INTO sms_settings (org_id, username, api_key, sender, updated_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (org_id) DO UPDATE SET username = $2, api_key = $3, sender = $4, updated_by = $5`,
        [ctx.orgId, b.username, b.apiKey ? seal(b.apiKey) : had.api_key, b.sender, ctx.userId],
      );
      await audit(tx, ctx, 'connected', 'SMS', null);
      return { ok: true };
    });
  }
  @OwnerOnly()
  @HttpCode(204)
  @Delete('sms')
  disconnect(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      await tx.query('DELETE FROM sms_settings');
      await tx.query('UPDATE reminder_settings SET by_sms = false');
      await audit(tx, ctx, 'disconnected', 'SMS', null);
    });
  }

  /** The words, ready to change, and the ways this customer can be reached. */
  @Get(':id')
  async draft(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const { d, org } = await this.mail.load(ctx, id),
      t = this.reminders.text(org, d, todayHere());
    const { sms, sent } = await this.db.run(ctx, async (tx) => ({
      sms: !!(await tx.query('SELECT 1 FROM sms_settings')).rowCount,
      sent: (
        await tx.query('SELECT id, channel, recipient, error, at FROM reminders_sent WHERE document_id = $1 ORDER BY id DESC LIMIT 20', [
          id,
        ])
      ).rows,
    }));
    return { email: canEmail() ? d.email : null, phone: phone(d.phone), canSms: sms, long: t.long, short: t.short, sent };
  }
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post(':id')
  send(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(z.object({ channel: z.enum(['email', 'sms']), message: zText(2000) }))) b: { channel: 'email' | 'sms'; message: string },
  ) {
    if (b.channel === 'sms' && b.message.length > 459)
      throw new BadRequestException('A text can be up to 459 letters, which is three messages.');
    return this.reminders.send(ctx, id, b.channel, todayHere(), null, b.message);
  }
}
