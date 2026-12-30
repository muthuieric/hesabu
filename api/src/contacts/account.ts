import {
  BadRequestException,
  Body,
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
} from '@nestjs/common';
import type { Request } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Cards } from '../cards/cards';
import { Needs } from '../common/access';
import { logoUrl } from '../common/cloudinary';
import { Org, Public, Zod, zId } from '../common/http';
import { todayHere } from '../common/jobs';
import { Limits, network } from '../common/limits';
import { open, seal } from '../common/secrets';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { CardCheck, CardPay, hash, Links, Pay } from '../documents/links';
import { env } from '../env';
import { Mpesa } from '../mpesa/mpesa';

const Which = z.object({ documentId: zId });
/** Settled invoices are shown from the newest, and the page says when there are older ones. */
const SETTLED = 200;

/** One private page for each customer: every invoice, what they owe, and paying it. */
@Injectable()
export class AccountLinks {
  constructor(private readonly db: Db) {}
  private async customer(tx: Tx, id: string) {
    const c = (await tx.query(`SELECT id, name, phone FROM contacts WHERE id = $1 AND kind = 'customer' FOR UPDATE`, [id])).rows[0];
    if (!c) throw new NotFoundException('Not found.');
    return c;
  }

  /** Gives back the same link each time, so one already sent keeps working. */
  make(ctx: Ctx, id: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.customer(tx, id);
      const old = (await tx.query('SELECT token FROM contact_links WHERE contact_id = $1', [id])).rows[0];
      let token = old && open(old.token);
      if (!token) {
        token = randomBytes(24).toString('base64url');
        await tx.query('INSERT INTO contact_links (contact_id, org_id, token, hash, created_by) VALUES ($1,$2,$3,$4,$5)', [
          id,
          ctx.orgId,
          seal(token),
          hash(token),
          ctx.userId,
        ]);
        await audit(tx, ctx, 'made an account link for', 'customer', id, { name: c.name });
      }
      // The secret is after the #, which browsers never send to a server, so it stays out of logs.
      return { path: `/account#${token}`, publicUrl: env.publicUrl || null, contact: c.name, phone: c.phone };
    });
  }
  stop(ctx: Ctx, id: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.customer(tx, id);
      if (!(await tx.query('DELETE FROM contact_links WHERE contact_id = $1', [id])).rowCount)
        throw new NotFoundException('There is no link to turn off.');
      // Pages opened from the account page have secrets of their own, so those are changed too. What was answered on them stays.
      const opened = await tx.query(
        'SELECT l.document_id FROM document_links l JOIN documents d ON d.id = l.document_id WHERE l.from_account AND d.contact_id = $1',
        [id],
      );
      for (const o of opened.rows) {
        const token = randomBytes(24).toString('base64url');
        await tx.query('UPDATE document_links SET token = $2, hash = $3, from_account = false WHERE document_id = $1', [
          o.document_id,
          seal(token),
          hash(token),
        ]);
      }
      await audit(tx, ctx, 'turned off the account link for', 'customer', id, { name: c.name });
    });
  }
  /** Whoever holds the secret acts for the business, but only for this one customer and only through the methods below. */
  async find(token: string): Promise<{ ctx: Ctx; id: string }> {
    const r = /^[\w-]{32}$/.test(token) && (await this.db.pool.query('SELECT * FROM contact_by_link($1)', [hash(token)])).rows[0];
    if (!r) throw new NotFoundException('This link no longer works. Ask the business for a new one.');
    return { ctx: { userId: r.user_id, orgId: r.org_id, role: 'custom', can: { sales: 'edit' } as Ctx['can'] }, id: r.contact_id };
  }
}

@Needs('sales')
@Controller('contacts/:id/link')
export class AccountLinkController {
  constructor(private readonly links: AccountLinks) {}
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

/** What the customer's account page uses. Everything sent is picked by name, so nothing internal can slip out. */
@Public()
@Controller('account/:token')
export class AccountPageController {
  constructor(
    private readonly db: Db,
    private readonly accounts: AccountLinks,
    private readonly links: Links,
    private readonly mpesa: Mpesa,
    private readonly cards: Cards,
    private readonly limits: Limits,
  ) {}

  @Public()
  @Get()
  async view(@Req() req: Request, @Param('token') token: string) {
    this.limits.use(`shared:${network(req.ip)}`, 120, 60);
    const { ctx, id } = await this.accounts.find(token),
      today = todayHere();
    const page = await this.db.run({ ...ctx, readOnly: true }, async (tx) => {
      const org = (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0],
        c = (await tx.query('SELECT name, tax_pin FROM contacts WHERE id = $1', [id])).rows[0];
      const read = async (where: string, order: string, limit = 1000) =>
        (
          await tx.query(
            `SELECT id, kind, number, status, issue_date, due_date, currency, total, total - amount_paid AS balance FROM documents d
             WHERE contact_id = $1 AND ${where} ORDER BY ${order} LIMIT ${limit}`,
            [id],
          )
        ).rows;
      const settled = await read(
        `kind IN ('invoice','credit_note') AND status = 'posted' AND amount_paid = total`,
        'issue_date DESC, number DESC',
        SETTLED + 1,
      );
      // One total for each currency, because shillings and dollars cannot be added up.
      const owed = (
        await tx.query(
          `SELECT currency, coalesce(sum(total - amount_paid) FILTER (WHERE kind = 'invoice'), 0)::numeric(18,2) AS invoices,
             coalesce(sum(total - amount_paid) FILTER (WHERE kind = 'credit_note'), 0)::numeric(18,2) AS credits,
             sum(CASE kind WHEN 'invoice' THEN total - amount_paid ELSE amount_paid - total END)::numeric(18,2) AS owed,
             coalesce(sum(total - amount_paid) FILTER (WHERE kind = 'invoice' AND due_date < $2), 0)::numeric(18,2) AS late
           FROM documents WHERE contact_id = $1 AND kind IN ('invoice','credit_note') AND status = 'posted' AND amount_paid < total GROUP BY currency ORDER BY currency = 'KES' DESC, currency`,
          [id, today],
        )
      ).rows;
      return {
        business: {
          name: org.name,
          logo: logoUrl(org),
          email: org.email,
          phone: org.phone,
          currency: org.currency,
          payment_details: org.payment_details,
        },
        contact: c.name,
        tax_pin: c.tax_pin,
        today,
        owed,
        open: await read(`kind IN ('invoice','credit_note') AND status = 'posted' AND amount_paid < total`, 'due_date, issue_date, number'),
        quotes: await read(
          `kind = 'quote' AND (status = 'accepted' OR (status = 'issued' AND due_date >= '${today}')) AND NOT EXISTS (SELECT 1 FROM documents i WHERE i.source_id = d.id AND i.kind = 'invoice' AND i.status <> 'void')`,
          'issue_date DESC, number DESC',
        ),
        settled: settled.slice(0, SETTLED),
        older: settled.length > SETTLED,
        ...(await this.links.payable(tx, { contactId: id })),
        seen: (await tx.query('SELECT seen_at FROM contact_links WHERE contact_id = $1', [id])).rows[0]?.seen_at,
      };
    });
    const { seen, ...shown } = page;
    // Opening your own link while signed in does not count as the customer seeing it.
    if (!seen && !/hesabu/.test(req.headers.cookie ?? ''))
      await this.db.run(ctx, (tx) => tx.query('UPDATE contact_links SET seen_at = now() WHERE contact_id = $1 AND seen_at IS NULL', [id]));
    return shown;
  }
  /** The page of one invoice or quote, where it can be read, downloaded, answered or paid by itself. */
  @Public()
  @HttpCode(200)
  @Post('open')
  async open(@Req() req: Request, @Param('token') token: string, @Body(new Zod(Which)) b: z.infer<typeof Which>) {
    this.limits.use(`shared:${network(req.ip)}`, 120, 60);
    const { ctx, id } = await this.accounts.find(token);
    const mine = await this.db.run({ ...ctx, readOnly: true }, (tx) =>
      tx.query(
        `SELECT 1 FROM documents WHERE id = $1 AND contact_id = $2 AND kind IN ('invoice','quote','credit_note') AND status NOT IN ('draft','void')`,
        [b.documentId, id],
      ),
    );
    if (!mine.rowCount) throw new NotFoundException('Not found.');
    return { path: (await this.links.make(ctx, b.documentId, true)).path };
  }
  /** Sends the M-Pesa prompt for everything owed. The oldest invoices are settled first. */
  @Public()
  @HttpCode(200)
  @Post('pay')
  async pay(@Req() req: Request, @Param('token') token: string, @Body(new Zod(Pay)) b: z.infer<typeof Pay>) {
    const { ctx, id } = await this.accounts.find(token),
      { pay } = await this.db.run({ ...ctx, readOnly: true }, (tx) => this.links.payable(tx, { contactId: id }));
    if (!pay) throw new BadRequestException('This cannot be paid by M-Pesa here. Use the payment details on it.');
    // A stranger must not be able to use this to pester phones.
    this.limits.use(`shared-pay:${network(req.ip)}`, 10, 3600, 'You have asked several times already.');
    this.limits.use(`shared-pay:${id}`, 6, 3600, 'This was asked for several times already.');
    await this.mpesa.ask(ctx, { for: { contactId: id }, phone: b.phone, amount: pay });
    return { ok: true };
  }
  @Public()
  @HttpCode(200)
  @Post('card')
  async card(@Req() req: Request, @Param('token') token: string, @Body(new Zod(CardPay)) b: z.infer<typeof CardPay>) {
    const { ctx, id } = await this.accounts.find(token);
    this.limits.use(`shared-card:${network(req.ip)}`, 20, 3600, 'You have tried several times already.');
    this.limits.use(`shared-card:${id}`, 20, 3600, 'This was tried several times already.');
    return this.cards.start(ctx, { contactId: id }, b.email);
  }
  @Public()
  @HttpCode(200)
  @Post('card/check')
  async cardCheck(@Req() req: Request, @Param('token') token: string, @Body(new Zod(CardCheck)) b: z.infer<typeof CardCheck>) {
    const { ctx, id } = await this.accounts.find(token);
    this.limits.use(`shared-check:${network(req.ip)}`, 60, 600);
    return this.cards.check(ctx, b.reference, { contactId: id });
  }
}
