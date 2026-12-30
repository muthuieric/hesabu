import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Cards } from '../cards/cards';
import { Needs } from '../common/access';
import { logoUrl } from '../common/cloudinary';
import { sendFile } from '../common/files';
import { Org, Public, Zod, zId, zName, zOptional, zText } from '../common/http';
import { todayHere } from '../common/jobs';
import { Limits, network } from '../common/limits';
import { dec, Decimal } from '../common/money';
import { open, seal } from '../common/secrets';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { env } from '../env';
import { documentPdf } from '../mail/pdf';
import { Mpesa } from '../mpesa/mpesa';
import { Documents } from './documents';
import { Settle, Target } from './settle';

const Answer = z.object({ answer: z.enum(['accepted', 'declined']), name: zName(100), note: zOptional(500) });
export const Pay = z.object({ phone: zText(20) });
export const CardPay = z.object({ email: z.string().trim().max(200).pipe(z.email('Enter an email address, for the receipt')) });
export const CardCheck = z.object({ reference: zId });
const MOST = 250_000; // the most M-Pesa takes in one payment
export const hash = (t: string) => createHash('sha256').update(t).digest('hex');
export const SHARED = ['invoice', 'quote', 'credit_note'];

/** A private link lets a customer see one document, answer a quote or pay an invoice, without an account. */
@Injectable()
export class Links {
  constructor(
    private readonly db: Db,
    private readonly docs: Documents,
    private readonly cards: Cards,
    private readonly settle: Settle,
  ) {}

  /** Gives back the same link each time, so one already sent keeps working. */
  make(ctx: Ctx, id: string, fromAccount = false) {
    return this.db.run(ctx, async (tx) => {
      const d = await this.docs.lock(tx, id);
      if (!SHARED.includes(d.kind)) throw new BadRequestException('Only invoices, quotes and credit notes can be shared with a customer.');
      if (['draft', 'void'].includes(d.status)) throw new BadRequestException('Post or issue it first.');
      const kra = (await tx.query('SELECT status FROM etims_submissions WHERE document_id = $1', [id])).rows[0];
      if (kra && kra.status !== 'accepted')
        throw new BadRequestException('This is still waiting for KRA. Share it once the KRA details are on it.');
      const old = (await tx.query('SELECT token FROM document_links WHERE document_id = $1', [id])).rows[0];
      let token = old && open(old.token);
      if (!token) {
        token = randomBytes(24).toString('base64url');
        await tx.query(
          'INSERT INTO document_links (document_id, org_id, token, hash, created_by, from_account) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, ctx.orgId, seal(token), hash(token), ctx.userId, fromAccount],
        );
        await audit(tx, ctx, 'made a customer link for', d.kind.replace('_', ' '), id, { number: d.number });
      }
      const c = (await tx.query('SELECT name, phone FROM contacts WHERE id = $1', [d.contact_id])).rows[0];
      // The secret is after the #, which browsers never send to a server, so it stays out of logs.
      return { path: `/view#${token}`, publicUrl: env.publicUrl || null, contact: c.name, phone: c.phone, number: d.number, kind: d.kind };
    });
  }
  stop(ctx: Ctx, id: string) {
    return this.db.run(ctx, async (tx) => {
      const d = await this.docs.lock(tx, id);
      const r = await tx.query('DELETE FROM document_links WHERE document_id = $1', [id]);
      if (!r.rowCount) throw new NotFoundException('There is no link to turn off.');
      await audit(tx, ctx, 'turned off the customer link for', d.kind.replace('_', ' '), id, { number: d.number });
    });
  }

  /** Whoever holds the secret acts for the business, but only on this one document and only through the methods below. */
  async find(token: string): Promise<{ ctx: Ctx; id: string }> {
    const r = /^[\w-]{32}$/.test(token) && (await this.db.pool.query('SELECT * FROM document_by_link($1)', [hash(token)])).rows[0];
    if (!r) throw new NotFoundException('This link no longer works. Ask the business for a new one.');
    return { ctx: { userId: r.user_id, orgId: r.org_id, role: 'custom', can: { sales: 'edit' } as Ctx['can'] }, id: r.document_id };
  }
  /** What is left to pay, and the ways to pay it from the page. */
  async payable(tx: Tx, t: Target) {
    const due = await this.settle.due(tx, t),
      received = await this.settle.received(tx, t);
    // Whole shillings, and no more than M-Pesa takes at once.
    const whole = due?.currency === 'KES' ? Decimal.min(dec(due.amount).floor(), MOST) : dec(0);
    // Money that arrived but is not recorded yet must not be asked for a second time.
    const pay = env.publicUrl && !received && whole.greaterThan(0) && (await tx.query('SELECT 1 FROM mpesa_settings')).rowCount;
    return {
      due: due && { amount: due.amount, currency: due.currency },
      pay: pay ? whole.toFixed(0) : null,
      card: await this.cards.payable(tx, t),
      received,
      asked:
        (
          await tx.query(
            `SELECT status, detail FROM mpesa_requests WHERE ${'contactId' in t ? 'contact_id' : 'document_id'} = $1 AND created_at > now() - interval '10 minutes' ORDER BY created_at DESC LIMIT 1`,
            ['contactId' in t ? t.contactId : t.documentId],
          )
        ).rows[0] ?? null,
    };
  }
  async load(token: string) {
    const { ctx, id } = await this.find(token);
    return this.db.run({ ...ctx, readOnly: true }, async (tx) => {
      const d = await this.docs.read(tx, id);
      return {
        ctx,
        id,
        d,
        org: (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0],
        link: (await tx.query('SELECT seen_at, answer, answered_by, answered_at FROM document_links WHERE document_id = $1', [id])).rows[0],
        ...(await this.payable(tx, { documentId: id })),
      };
    });
  }
}

@Needs('sales')
@Controller('documents/:id/link')
export class LinksController {
  constructor(private readonly links: Links) {}
  @Post()
  make(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.links.make(ctx, id);
  }
  @HttpCode(204)
  @Delete()
  stop(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.links.stop(ctx, id);
  }
}

/** What the customer's page uses. Everything sent is picked by name, so nothing internal can slip out. */
@Public()
@Controller('shared/:token')
export class SharedController {
  constructor(
    private readonly db: Db,
    private readonly links: Links,
    private readonly mpesa: Mpesa,
    private readonly cards: Cards,
    private readonly limits: Limits,
  ) {}
  private slow(req: Request) {
    this.limits.use(`shared:${network(req.ip)}`, 120, 60);
  }

  @Public()
  @Get()
  async view(@Req() req: Request, @Param('token') token: string) {
    this.slow(req);
    const { ctx, id, d, org, link, due, pay, card, received, asked } = await this.links.load(token);
    const business = {
      name: org.name,
      logo: logoUrl(org),
      tax_pin: org.tax_pin,
      email: org.email,
      phone: org.phone,
      address: org.address,
      currency: org.currency,
    };
    if (d.status === 'void') return { business, kind: d.kind, number: d.number, status: 'void' };
    // Opening your own link while signed in does not count as the customer seeing it.
    if (!link.seen_at && !/hesabu/.test(req.headers.cookie ?? ''))
      await this.db.run(ctx, (tx) =>
        tx.query('UPDATE document_links SET seen_at = now() WHERE document_id = $1 AND seen_at IS NULL', [id]),
      );
    return {
      business: { ...business, payment_details: d.kind === 'invoice' || due ? org.payment_details : null },
      kind: d.kind,
      number: d.number,
      status: d.status,
      issue_date: d.issue_date,
      due_date: d.due_date,
      reference: d.reference,
      notes: d.notes,
      currency: d.currency,
      subtotal: d.subtotal,
      tax_total: d.tax_total,
      total: d.total,
      amount_paid: d.amount_paid,
      balance: d.balance,
      contact: d.contact,
      tax_pin: d.tax_pin,
      expired: d.kind === 'quote' && d.status === 'issued' && d.due_date < todayHere(),
      answer: link.answer && { answer: link.answer, by: link.answered_by, at: link.answered_at },
      kra: d.etims?.status === 'accepted' ? d.etims.qr_url : null,
      pay,
      card,
      received,
      asked,
      due,
      deposit: d.deposit_total && {
        percent: d.deposit?.percent ?? d.deposit_percent,
        amount: d.deposit_total,
        paid: !!d.deposit && dec(d.deposit.balance).isZero(),
      },
      lines: d.lines.map((l: any) => ({
        description: l.description,
        quantity: l.quantity,
        unit_price: l.unit_price,
        discount_percent: l.discount_percent,
        tax_rate: l.tax_rate,
        net: l.net,
      })),
    };
  }
  @Public()
  @Get('pdf')
  async pdf(@Req() req: Request, @Param('token') token: string, @Res() res: Response) {
    this.slow(req);
    this.limits.use(`shared-pdf:${network(req.ip)}`, 20, 60);
    const { d, org } = await this.links.load(token);
    if (d.status === 'void') throw new NotFoundException('This was cancelled.');
    sendFile(res, `${d.number}.pdf`, await documentPdf(org, d));
  }
  @Public()
  @HttpCode(200)
  @Post('answer')
  async answer(@Req() req: Request, @Param('token') token: string, @Body(new Zod(Answer)) b: z.infer<typeof Answer>) {
    this.limits.use(`shared-answer:${network(req.ip)}`, 20, 3600);
    const { ctx, id } = await this.links.find(token);
    await this.db.run(ctx, async (tx) => {
      // Locked first, so two people pressing at once cannot both answer.
      const d = (await tx.query('SELECT kind, status, number, due_date FROM documents WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (d.kind !== 'quote') throw new BadRequestException('Only a quote can be answered.');
      if (d.status !== 'issued') throw new ConflictException('This quote has been answered already.');
      if (d.due_date < todayHere()) throw new ConflictException('This quote has expired. Ask the business for a new one.');
      await tx.query('UPDATE documents SET status = $2 WHERE id = $1', [id, b.answer]);
      await tx.query(
        'UPDATE document_links SET answer = $2, answered_by = $3, answer_note = $4, answered_at = now(), seen_at = coalesce(seen_at, now()) WHERE document_id = $1',
        [id, b.answer, b.name, b.note],
      );
      await audit(tx, ctx, 'got a customer’s answer to', 'quote', id, { number: d.number, answer: b.answer, by: b.name });
    });
    return { ok: true };
  }
  /** Sends the M-Pesa prompt to the phone the customer types. The amount is always what is left, never what the page says. */
  @Public()
  @HttpCode(200)
  @Post('pay')
  async pay(@Req() req: Request, @Param('token') token: string, @Body(new Zod(Pay)) b: z.infer<typeof Pay>) {
    const { ctx, id, pay } = await this.links.load(token);
    if (!pay) throw new BadRequestException('This cannot be paid by M-Pesa here. Use the payment details on it.');
    // A stranger must not be able to use this to pester phones.
    this.limits.use(`shared-pay:${network(req.ip)}`, 10, 3600, 'You have asked several times already.');
    this.limits.use(`shared-pay:${id}`, 6, 3600, 'This was asked for several times already.');
    await this.mpesa.ask(ctx, { for: { documentId: id }, phone: b.phone, amount: pay });
    return { ok: true };
  }
  /** Gives the address of Paystack's page for what is left. Card details are typed there and never reach Hesabu. */
  @Public()
  @HttpCode(200)
  @Post('card')
  async card(@Req() req: Request, @Param('token') token: string, @Body(new Zod(CardPay)) b: z.infer<typeof CardPay>) {
    const { ctx, id } = await this.links.find(token);
    this.limits.use(`shared-card:${network(req.ip)}`, 20, 3600, 'You have tried several times already.');
    this.limits.use(`shared-card:${id}`, 20, 3600, 'This was tried several times already.');
    return this.cards.start(ctx, { documentId: id }, b.email);
  }
  /** Asked when the customer comes back from Paystack. */
  @Public()
  @HttpCode(200)
  @Post('card/check')
  async cardCheck(@Req() req: Request, @Param('token') token: string, @Body(new Zod(CardCheck)) b: z.infer<typeof CardCheck>) {
    const { ctx, id } = await this.links.find(token);
    this.limits.use(`shared-check:${network(req.ip)}`, 60, 600);
    return this.cards.check(ctx, b.reference, { documentId: id });
  }
}
