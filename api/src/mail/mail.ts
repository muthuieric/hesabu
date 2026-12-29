import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { canEmail, transport } from '../common/mailer';
import { sendFile } from '../common/files';
import { Org, Zod, zText } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';
import { Documents, LABEL } from '../documents/documents';
import { env } from '../env';
import { deliveryNotePdf } from './kenya-pdf';
import { documentPdf, longDate, money } from './pdf';

const Send = z.object({
  to: z.email('Enter a valid email').max(200),
  subject: zText(200).refine((s) => !/[\r\n]/.test(s), 'Use one line'),
  message: zText(5000),
});
const DAILY_LIMIT = 300; // per business, so a stolen or fake account cannot send bulk spam

@Injectable()
export class Mail {
  private readonly log = new Logger('Mail');
  constructor(
    private readonly db: Db,
    private readonly docs: Documents,
  ) {}

  async load(ctx: Ctx, id: string) {
    return this.db.run(ctx, async (tx) => {
      const d = await this.docs.read(tx, id);
      need(ctx, areaOf(d.kind), ctx.readOnly ? 'view' : 'edit');
      if (d.kind === 'bill' || d.kind === 'supplier_credit')
        throw new BadRequestException('Bills and supplier credits come from your supplier, so there is no PDF to make.');
      const org = (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0];
      return { d, org };
    });
  }

  defaults(org: any, d: any) {
    const label = LABEL[d.kind as keyof typeof LABEL],
      amount = `${d.currency} ${money(d.kind === 'invoice' ? d.balance : d.total)}`;
    const middle =
      d.kind === 'invoice'
        ? `Please find invoice ${d.number} attached. The amount due is ${amount}, payable by ${longDate(d.due_date)}.`
        : d.kind === 'quote'
          ? `Please find quote ${d.number} attached, for ${amount}. It is valid until ${longDate(d.due_date)}.`
          : d.kind === 'order'
            ? `Please find our purchase order ${d.number} attached, for ${amount}. We need it by ${longDate(d.due_date)}. Please quote the order number on your eTIMS invoice${org.tax_pin ? `, with our PIN ${org.tax_pin}` : ''}.`
            : `Please find credit note ${d.number} attached, for ${amount}.`;
    return {
      to: d.email ?? '',
      subject: `${label} ${d.number} from ${org.name}`,
      message: `Hello ${d.contact},\n\n${middle}\n\nThank you,\n${org.name}`,
    };
  }

  async send(ctx: Ctx, id: string, custom?: z.infer<typeof Send>) {
    if (!canEmail()) throw new BadRequestException('Email is not set up yet. Add SMTP_URL and MAIL_FROM to api/.env and restart.');
    const { d, org } = await this.load(ctx, id);
    if (d.status === 'draft' || d.status === 'void') throw new BadRequestException('Only posted or issued documents can be emailed.');
    if (d.etims && d.etims.status !== 'accepted')
      throw new BadRequestException('This is still waiting for KRA. Send it once the KRA details are on it.');
    const m = custom ?? this.defaults(org, d);
    if (!m.to) throw new BadRequestException(`${d.contact} has no email address.`);
    const today = await this.db.run(
      ctx,
      async (tx) => (await tx.query(`SELECT count(*)::int AS n FROM email_log WHERE at > now() - interval '1 day'`)).rows[0].n,
    );
    if (today >= DAILY_LIMIT) throw new BadRequestException(`This business has reached its limit of ${DAILY_LIMIT} emails a day.`);
    let error: string | null = null;
    try {
      const pdf = await documentPdf(org, d);
      await transport().sendMail({
        from: { name: org.name, address: env.mailFrom },
        replyTo: org.email ?? undefined,
        to: { name: d.contact, address: m.to },
        subject: m.subject,
        text: m.message,
        attachments: [{ filename: `${d.number}.pdf`, content: pdf, contentType: 'application/pdf' }],
      });
    } catch (e: any) {
      error = String(e?.message ?? e).slice(0, 500);
      this.log.error(`${d.number}: ${error}`);
    }
    await this.db.run(ctx, async (tx) => {
      await tx.query('INSERT INTO email_log (org_id, document_id, recipient, subject, error, sent_by) VALUES ($1,$2,$3,$4,$5,$6)', [
        ctx.orgId,
        id,
        m.to,
        m.subject,
        error,
        ctx.userId,
      ]);
      if (!error) await audit(tx, ctx, 'emailed', d.kind.replace('_', ' '), id, { number: d.number, to: m.to });
    });
    if (error) throw new BadGatewayException('The email server did not accept the message. Check the address and your email settings.');
    return { to: m.to };
  }
}

@Needs('sales', 'purchases')
@Controller('documents')
export class MailController {
  constructor(private readonly mail: Mail) {}

  @Get(':id/pdf')
  async pdf(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { d, org } = await this.mail.load(ctx, id);
    const file = await documentPdf(org, d);
    sendFile(res, `${d.number ?? 'draft'}.pdf`, file);
  }
  @Get(':id/delivery-note')
  async delivery(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { d, org } = await this.mail.load(ctx, id);
    if (d.kind !== 'invoice' || !d.number) throw new BadRequestException('A delivery note is made from a posted invoice.');
    sendFile(res, `delivery-${d.number}.pdf`, await deliveryNotePdf(org, d));
  }
  @Get(':id/email')
  async draft(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    const { d, org } = await this.mail.load(ctx, id);
    return this.mail.defaults(org, d);
  }
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post(':id/email')
  send(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Send)) b: z.infer<typeof Send>) {
    return this.mail.send(ctx, id, b);
  }
}
