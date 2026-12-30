import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import { allowed, Area, clean } from '../common/access';
import { AppRequest } from '../common/http';
import { Limits } from '../common/limits';
import { standing } from '../billing/billing';
import { todayHere } from '../common/jobs';
import { Ctx, Db } from '../db/db.service';
import { env } from '../env';
import { hashKey } from '../keys/keys';
import { Sessions } from './sessions';

const PAID = 's.is_free, s.ends_on, s.is_trial, b.is_on, b.grace_days',
  PAID_FROM = 'LEFT JOIN subscriptions s ON s.org_id = o.id CROSS JOIN billing_settings b';

/** Every route is closed by default: signed in, in the business, and with a role that covers it. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly db: Db,
    private readonly reflector: Reflector,
    private readonly limits: Limits,
    private readonly sessions: Sessions,
  ) {}

  async canActivate(c: ExecutionContext) {
    const at = [c.getHandler(), c.getClass()];
    const access = this.reflector.getAllAndOverride<string>('access', at);
    if (access === 'public') return true;

    const req = c.switchToHttp().getRequest<AppRequest>();
    const bearer = /^Bearer (hk_[\w-]{43})$/.exec(req.headers.authorization ?? '')?.[1];
    if (bearer) return this.withKey(req, at, bearer);
    const u = await this.sessions.who(req);
    if (!u) throw new UnauthorizedException('Please sign in.');
    req.user = u;
    // Per person rather than per address, because an office or a phone network can share one address.
    this.limits.use(`all:${u.id}`, env.perPerson, 60);
    if (req.method !== 'GET') this.limits.use(`change:all:${u.id}`, env.changesPerPerson, 60, 'Too many changes in a short time.');
    // Whoever runs the server can let businesses in and decide who has paid, so on the internet a password alone is not enough.
    if (u.operator && !u.mfa && env.isPublic && String(Reflect.getMetadata('path', c.getClass())).startsWith('operator'))
      throw new ForbiddenException('You run this server, so turn on two-step sign-in first, under Settings, Your account.');
    if (access === 'signed-in') return true;

    const orgId = req.headers['x-org-id'];
    if (typeof orgId !== 'string' || !z.uuid().safeParse(orgId).success) throw new BadRequestException('Choose a business first.');
    const m = (
      await this.db.run({ userId: u.id, orgId, readOnly: true }, (tx) =>
        tx.query(
          `SELECT m.role, r.can, o.require_mfa, ${PAID} FROM memberships m JOIN organizations o ON o.id = m.org_id ${PAID_FROM} LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role_id
       WHERE m.org_id = $1 AND m.user_id = $2`,
          [orgId, u.id],
        ),
      )
    ).rows[0];
    if (!m) throw new ForbiddenException('You do not have access to this business.');
    if (this.reflector.getAllAndOverride<boolean>('ownerOnly', at) && m.role !== 'owner')
      throw new ForbiddenException('Only the owner can do this.');
    if (m.require_mfa && !u.mfa)
      throw new ForbiddenException('This business asks everyone to use two-step sign-in. Turn it on under Your account.');
    const ctx = { userId: u.id, orgId, role: m.role, can: m.role === 'custom' ? clean(m.can) : undefined, readOnly: req.method === 'GET' };
    if (!this.reflector.getAllAndOverride<boolean>('ownerOnly', at)) this.covers(ctx, at, req.method);
    this.paid(m, at, req.method);
    req.ctx = ctx;
    return true;
  }

  /** A route that says nothing about who may use it is refused, so forgetting to say so can never open a door. */
  private covers(ctx: Ctx, at: any[], method: string) {
    const needs = this.reflector.getAllAndOverride<Area[] | 'member'>('needs', at),
      level = method === 'GET' ? 'view' : 'edit';
    if (needs !== 'member' && !needs?.some((a) => allowed(ctx, a, level)))
      throw new ForbiddenException(
        needs?.some((a) => allowed(ctx, a)) ? 'You have view-only access to this.' : 'Your access does not include this.',
      );
  }

  /** When a subscription has run out, a business can still see and download everything it has. It only cannot add to it. */
  private paid(m: any, at: any[], method: string) {
    if (method === 'GET' || !m.is_on || this.reflector.getAllAndOverride<boolean>('even-unpaid', at)) return;
    if (standing(m, m, todayHere()).readOnly)
      throw new HttpException(
        'The Hesabu subscription of this business has ended. You can still see and download everything. Pay to carry on.',
        402,
      );
  }

  /** Other software, with a key an owner made. It has the rights on the key, in one business, and never an owner's. */
  private async withKey(req: AppRequest, at: any[], key: string) {
    this.limits.use(`key-from:${req.ip}`, 1200, 60);
    const k = (await this.db.pool.query('SELECT * FROM api_key($1)', [hashKey(key)])).rows[0];
    if (!k) throw new UnauthorizedException('This access key is not valid.');
    if (this.reflector.getAllAndOverride<string>('access', at) || this.reflector.getAllAndOverride<boolean>('ownerOnly', at))
      throw new ForbiddenException('Access keys cannot do this.');
    this.limits.use(`key:${k.id}`, env.perPerson, 60);
    if (req.method !== 'GET') this.limits.use(`key-change:${k.id}`, env.changesPerPerson, 60, 'Too many changes in a short time.');
    const ctx: Ctx = { userId: k.user_id, orgId: k.org_id, role: 'custom', can: clean(k.can), readOnly: req.method === 'GET', key: k.id };
    this.covers(ctx, at, req.method);
    const m = (
      await this.db.run({ ...ctx, readOnly: true }, (tx) =>
        tx.query(`SELECT ${PAID} FROM organizations o ${PAID_FROM} WHERE o.id = $1`, [k.org_id]),
      )
    ).rows[0];
    this.paid(m, at, req.method);
    req.ctx = ctx;
    return true;
  }
}
