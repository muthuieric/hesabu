import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import { allowed, AnyMember, Needs } from '../common/access';
import { Org, OwnerOnly, SignedIn, User, zDate, zId, zName, Zod, zOptional, zPhone, zPin } from '../common/http';
import { listFields, paging, Where } from '../common/paging';
import { Confirm } from '../auth/confirm';
import { audit, Ctx, Db } from '../db/db.service';
import { Invites } from '../auth/invites';
import { logoUrl, removeLogo, storeLogo } from '../common/cloudinary';
import { kindOf } from '../files/files';
import { STARTER_ACCOUNTS } from './starter-accounts';

export const FEATURES = [
  'quotes',
  'recurring',
  'stock',
  'projects',
  'payroll',
  'budgets',
  'currencies',
  'orders',
  'leave',
  'assets',
  'till',
  'locations',
] as const;
const zFeatures = z
  .array(z.enum(FEATURES))
  .max(20)
  .transform((f) => [...new Set(f)]);
const Create = z.object({
  name: zName(120),
  taxPin: zPin,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('KES'),
  fiscalStartMonth: z.number().int().min(1).max(12).default(1),
  features: zFeatures.default([...FEATURES]),
});
const Update = z.object({
  name: zName(120),
  taxPin: zPin,
  lockDate: zDate.nullable(),
  email: z
    .union([z.literal(''), z.email()])
    .nullish()
    .transform((v) => v || null),
  phone: zPhone,
  address: zOptional(300),
  paymentDetails: zOptional(500),
});
/** Either a ready-made role, or "custom" with the id of one of the business's own. */
const Member = z
  .object({
    email: z.email().transform((e) => e.toLowerCase()),
    role: z.enum(['owner', 'accountant', 'sales', 'purchases', 'payroll', 'viewer', 'staff', 'custom']),
    roleId: zId.nullish(),
    /** Needed only to make someone an owner. */
    password: z.string().max(200).nullish(),
  })
  .refine((m) => (m.role === 'custom') === !!m.roleId, 'Choose a role');

@Injectable()
export class Orgs {
  constructor(private readonly db: Db) {}
  create(userId: string, b: z.infer<typeof Create>) {
    const orgId = randomUUID();
    const ctx: Ctx = { userId, orgId, role: 'owner' };
    return this.db.run(ctx, async (tx) => {
      await tx.query('INSERT INTO organizations (id, name, tax_pin, currency, fiscal_start_month, features) VALUES ($1,$2,$3,$4,$5,$6)', [
        orgId,
        b.name,
        b.taxPin,
        b.currency,
        b.fiscalStartMonth,
        b.features,
      ]);
      await tx.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1,$2,'owner')`, [orgId, userId]);
      for (const [code, name, type, subtype, key] of STARTER_ACCOUNTS) {
        await tx.query('INSERT INTO accounts (org_id, code, name, type, subtype, system_key) VALUES ($1,$2,$3,$4,$5,$6)', [
          orgId,
          code,
          name,
          type,
          subtype,
          key ?? null,
        ]);
      }
      await tx.query(
        `INSERT INTO tax_rates (org_id, name, rate, etims_type) VALUES ($1,'VAT 16%',16,'B'), ($1,'Zero-rated',0,'C'), ($1,'Exempt',0,'A')`,
        [orgId],
      );
      await audit(tx, ctx, 'created', 'business', orgId);
      return { id: orgId };
    });
  }
}

@Controller('orgs')
export class OrgsController {
  constructor(
    private readonly db: Db,
    private readonly orgs: Orgs,
    private readonly invites: Invites,
    private readonly confirm: Confirm,
  ) {}

  @SignedIn()
  @Post()
  create(
    @User() user: { id: string; mayCreate: boolean },
    @Body(new Zod(Create as z.ZodType<z.infer<typeof Create>>)) b: z.infer<typeof Create>,
  ) {
    if (!user.mayCreate) throw new ForbiddenException('Ask the person who runs Hesabu for an invitation to add a business of your own.');
    return this.orgs.create(user.id, b);
  }

  @OwnerOnly()
  @Patch('current')
  async update(@Org() ctx: Ctx, @Body(new Zod(Update)) b: z.infer<typeof Update>) {
    const moved = await this.db.run(ctx, async (tx) => {
      const old = (await tx.query('SELECT payment_details FROM organizations WHERE id = $1 FOR UPDATE', [ctx.orgId])).rows[0];
      await tx.query(
        'UPDATE organizations SET name = $2, tax_pin = $3, lock_date = $4, email = $5, phone = $6, address = $7, payment_details = $8 WHERE id = $1',
        [ctx.orgId, b.name, b.taxPin, b.lockDate, b.email, b.phone, b.address, b.paymentDetails],
      );
      await audit(tx, ctx, 'updated', 'business', ctx.orgId, b);
      return (old.payment_details ?? '') !== (b.paymentDetails ?? '');
    });
    // Printed on every invoice, so a quiet change here would send customers' money elsewhere.
    if (moved) void this.confirm.tellOwners(ctx, 'payment details', `Invoices now say:\n${b.paymentDetails || '(nothing)'}`);
    return { ok: true };
  }

  /** Which taxes the business is registered for. This decides what the tax calendar shows. */
  @OwnerOnly()
  @Put('current/taxes')
  taxes(
    @Org() ctx: Ctx,
    @Body(
      new Zod(
        z.object({
          taxes: z
            .array(z.enum(['vat', 'tot', 'instalment']))
            .max(3)
            .transform((t) => [...new Set(t)])
            .refine((t) => !(t.includes('vat') && t.includes('tot')), 'A business registered for VAT does not pay turnover tax'),
        }),
      ),
    )
    b: { taxes: string[] },
  ) {
    return this.db.run(ctx, async (tx) => {
      await tx.query('UPDATE organizations SET taxes = $2 WHERE id = $1', [ctx.orgId, b.taxes]);
      await audit(tx, ctx, 'changed', 'taxes', null, { taxes: b.taxes });
      return { ok: true };
    });
  }

  @OwnerOnly()
  @Put('current/features')
  features(@Org() ctx: Ctx, @Body(new Zod(z.object({ features: zFeatures }))) b: { features: string[] }) {
    return this.db.run(ctx, async (tx) => {
      await tx.query('UPDATE organizations SET features = $2 WHERE id = $1', [ctx.orgId, b.features]);
      await audit(tx, ctx, 'changed', 'features', null, { features: b.features });
      return { ok: true };
    });
  }

  @AnyMember()
  @Get('current/members')
  members(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            'SELECT u.id, u.name, u.email, u.mfa_on, m.can_approve, m.role, m.role_id, r.name AS role_name FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN roles r ON r.id = m.role_id AND r.org_id = m.org_id WHERE m.org_id = $1 ORDER BY u.name',
            [ctx.orgId],
          )
        ).rows,
    );
  }

  /** Changes the role of someone already here. Anyone else gets an invitation, whether or not they have an account, and the link comes back so it can be sent by WhatsApp or SMS. */
  @OwnerOnly()
  @Post('current/members')
  async addMember(
    @Org() ctx: Ctx,
    @User() user: { id: string; name: string },
    @Body(new Zod(Member as z.ZodType<z.infer<typeof Member>>)) b: z.infer<typeof Member>,
  ) {
    if (b.role === 'owner') await this.confirm.need(ctx.userId, b.password, 'make someone an owner');
    const r = await this.db.run(ctx, async (tx) => {
      if (b.roleId && !(await tx.query('SELECT 1 FROM roles WHERE id = $1 AND org_id = $2', [b.roleId, ctx.orgId])).rowCount)
        throw new BadRequestException('Choose a role.');
      const u = (
        await tx.query('SELECT u.id FROM users u JOIN memberships m ON m.user_id = u.id WHERE lower(u.email) = $1 AND m.org_id = $2', [
          b.email,
          ctx.orgId,
        ])
      ).rows[0];
      if (!u) {
        this.invites.limit(user.id);
        await this.invites.room(tx, ctx.orgId, b.email);
        const link = await this.invites.create(tx, user.id, b.email, { orgId: ctx.orgId, role: b.role, roleId: b.roleId ?? null });
        await audit(tx, ctx, 'invited', 'member', null, { number: b.email, role: b.role });
        return { link, business: (await tx.query('SELECT name FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].name as string };
      }
      if (u.id === ctx.userId) throw new BadRequestException('You cannot change your own role.');
      await tx.query('UPDATE memberships SET role = $3, role_id = $4 WHERE org_id = $1 AND user_id = $2', [
        ctx.orgId,
        u.id,
        b.role,
        b.roleId ?? null,
      ]);
      await audit(tx, ctx, 'set role', 'member', u.id, { number: b.email, role: b.role, roleId: b.roleId });
      return null;
    });
    return r ? { link: r.link, emailed: await this.invites.send(b.email, r.link, r.business, user.name) } : { changed: true };
  }

  @OwnerOnly()
  @HttpCode(204)
  @Delete('current/members/:id')
  removeMember(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    if (id === ctx.userId) throw new BadRequestException('You cannot remove yourself.');
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [ctx.orgId, id]);
      if (!r.rowCount) throw new NotFoundException('That person is not in this business.');
      await audit(tx, ctx, 'removed', 'member', id);
    });
  }

  /** The logo goes to Cloudinary. Only its name and version are kept here. */
  @OwnerOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('current/logo')
  async logo(@Org() ctx: Ctx, @Req() req: Request) {
    const mime = Buffer.isBuffer(req.body) ? kindOf(req.body) : null;
    if (!mime?.startsWith('image/')) throw new BadRequestException('Use a PNG, JPEG or WebP picture, up to 5 MB.');
    const saved = await storeLogo(req.body, mime);
    const old = await this.db
      .run(ctx, async (tx) => {
        const before = (await tx.query('SELECT logo_id FROM organizations WHERE id = $1 FOR UPDATE', [ctx.orgId])).rows[0].logo_id;
        await tx.query('UPDATE organizations SET logo_id = $2, logo_version = $3 WHERE id = $1', [ctx.orgId, saved.id, saved.version]);
        await audit(tx, ctx, 'changed', 'logo', null);
        return before as string | null;
      })
      .catch(async (e) => {
        await removeLogo(saved.id);
        throw e;
      });
    if (old) await removeLogo(old);
    return { url: logoUrl({ logo_id: saved.id, logo_version: saved.version }) };
  }
  @OwnerOnly()
  @HttpCode(204)
  @Delete('current/logo')
  async dropLogo(@Org() ctx: Ctx) {
    const old = await this.db.run(ctx, async (tx) => {
      const before = (await tx.query('SELECT logo_id FROM organizations WHERE id = $1 FOR UPDATE', [ctx.orgId])).rows[0].logo_id;
      await tx.query('UPDATE organizations SET logo_id = NULL, logo_version = NULL WHERE id = $1', [ctx.orgId]);
      if (before) await audit(tx, ctx, 'removed', 'logo', null);
      return before as string | null;
    });
    if (old) await removeLogo(old);
  }

  /** Everyone in the business must use two-step sign-in. The owner needs it first, so nobody locks themselves out. */
  @OwnerOnly()
  @Put('current/require-mfa')
  async requireMfa(
    @Org() ctx: Ctx,
    @User() user: { mfa: boolean },
    @Body(new Zod(z.object({ on: z.boolean(), password: z.string().max(200).nullish() }))) b: { on: boolean; password?: string | null },
  ) {
    if (b.on && !user.mfa) throw new BadRequestException('Turn on two-step sign-in for yourself first, under Your account.');
    if (!b.on) await this.confirm.need(ctx.userId, b.password, 'stop requiring two-step sign-in');
    return this.db.run(ctx, async (tx) => {
      await tx.query('UPDATE organizations SET require_mfa = $2 WHERE id = $1', [ctx.orgId, b.on]);
      await audit(tx, ctx, b.on ? 'required' : 'stopped requiring', 'two-step sign-in', null);
      return { ok: true };
    });
  }

  @Needs('accounting')
  @Get('current/activity')
  activity(
    @Org() ctx: Ctx,
    @Query(new Zod(z.object(listFields))) q: { page?: string; size?: number; q?: string; from?: string; to?: string },
  ) {
    const p = paging(q.page, q.size),
      where = new Where().search(q.q, ['u.name', 'a.action', 'a.entity', `a.details->>'number'`]);
    if (!allowed(ctx, 'payroll')) where.add(`a.entity NOT IN ('payroll', 'payslip', 'employee')`);
    if (q.from) where.add('a.at >= ?::date', q.from);
    if (q.to) where.add('a.at < ?::date + 1', q.to);
    const from = `FROM audit_log a JOIN users u ON u.id = a.user_id ${where}`;
    return this.db.run(ctx, async (tx) =>
      p.result(
        (
          await tx.query(
            `SELECT a.id, a.action, a.entity, a.at, a.details, u.name AS "user" ${from} ORDER BY a.id DESC LIMIT ${p.limit} OFFSET ${p.offset}`,
            where.args,
          )
        ).rows,
        (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n,
      ),
    );
  }
}
