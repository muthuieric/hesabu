import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Preset, ROLES } from '../common/access';
import { Org, OwnerOnly, SignedIn, User, Zod } from '../common/http';
import { Limits } from '../common/limits';
import { canEmail, sendPlain } from '../common/mailer';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { env } from '../env';

export const zInviteEmail = z
  .email('Enter a valid email')
  .max(200)
  .transform((e) => e.toLowerCase());
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const DAYS = 7;
/** Names go into our emails, so one that carries a web address or looks like a message is left out. Otherwise strangers could send scams in our name. */
const safeName = (s: string | null, instead: string) => (!s || s.length > 60 || /[\r\n]|:\/\/|www\.|\.[a-z]{2,}\b/i.test(s) ? instead : s);
export function inviteText(business: string | null, from: string, link: string) {
  const who = safeName(from, 'Someone'),
    what = business && safeName(business, 'a business');
  return {
    subject: what ? `${who} invited you to ${what}` : `${who} invited you to Hesabu`,
    text: `Hello,\n\n${who} has invited you to ${what ? `join ${what} on Hesabu` : 'keep your business accounts on Hesabu'}. Use this link to start. It works once, for ${DAYS} days.\n\n${link}\n\nIf you were not expecting this, ignore this email.`,
  };
}
export interface Invitation {
  id: string;
  org_id: string | null;
  email: string;
  role: string | null;
  role_id: string | null;
  operator: boolean;
  business: string | null;
  invited_by: string | null;
}

/** Links that let someone in. The secret comes after the # in the address, so it never reaches a server log, and only its hash is stored. */
@Injectable()
export class Invites {
  private readonly log = new Logger('Invites');
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
  ) {}

  async create(
    tx: Tx,
    by: string | null,
    email: string,
    to: { orgId: string; role: string; roleId: string | null } | null,
    operator = false,
  ) {
    const token = randomBytes(32).toString('base64url');
    await tx.query('DELETE FROM invitations WHERE lower(email) = $1 AND org_id IS NOT DISTINCT FROM $2', [email, to?.orgId ?? null]); // a new link replaces the old one
    await tx.query(
      `INSERT INTO invitations (org_id, email, role, role_id, token_hash, invited_by, expires_at, operator) VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7), $8)`,
      [to?.orgId ?? null, email, to?.role ?? null, to?.roleId ?? null, hash(token), by, DAYS, operator],
    );
    return `${env.publicUrl || `http://localhost:${env.port}`}/invite#${token}`;
  }
  /** Emails the link when email is set up. The link is shown to the person inviting either way, to send by WhatsApp or SMS. */
  async send(email: string, link: string, business: string | null, from: string) {
    if (!canEmail()) return false;
    try {
      const m = inviteText(business, from, link);
      await sendPlain({ name: email, address: email }, m.subject, m.text);
      return true;
    } catch (e: any) {
      this.log.error(`Invitation email failed: ${e?.message}`);
      return false;
    }
  }
  limit(userId: string) {
    this.limits.use(`invite:${userId}`, 40, 3600, 'Too many invitations in a short time.');
  }

  /** Whether the plan of this business has room for one more. People already invited count too, so links are not handed out that cannot be used. */
  async room(tx: Tx, orgId: string, email: string | null) {
    const most = (await tx.query('SELECT people_limit() AS n')).rows[0].n as number | null;
    if (most === null) return;
    await tx.query('SELECT pg_advisory_xact_lock(7203303, hashtext($1))', [orgId]);
    const n = (
      await tx.query(
        `SELECT (SELECT count(*) FROM memberships WHERE org_id = $1)::int + (SELECT count(*) FROM invitations WHERE org_id = $1 AND expires_at > now() AND $2::text IS NOT NULL AND lower(email) <> $2)::int AS n`,
        [orgId, email],
      )
    ).rows[0].n;
    if (n >= most)
      throw new BadRequestException(
        email
          ? `Your plan allows ${most} people. Choose a bigger one under Settings, Subscription.`
          : 'This business has no room for more people on its plan. Tell its owner.',
      );
  }

  async find(token: string): Promise<Invitation> {
    const i = (await this.db.pool.query('SELECT * FROM invitation_by_token($1)', [hash(token)])).rows[0];
    if (!i) throw new BadRequestException('This invitation has been used, replaced or is too old. Ask for a new one.');
    return i;
  }
  waiting(userId: string): Promise<Invitation[]> {
    return this.db.run({ userId, readOnly: true }, async (tx) => (await tx.query('SELECT * FROM my_invitations()')).rows);
  }
  decline(i: Invitation) {
    return this.db.run({ orgId: i.org_id!, role: 'owner' }, (tx) => tx.query('DELETE FROM invitations WHERE id = $1', [i.id]));
  }
  /** Uses the invitation up, and gives what it promised. Everything happens together or not at all. */
  use<T extends { id: string }>(i: Invitation, who: (tx: Tx) => Promise<T>) {
    return this.db.run(i.org_id ? { orgId: i.org_id, role: 'owner' } : { role: 'operator' }, async (tx) => {
      if (!(await tx.query('DELETE FROM invitations WHERE id = $1', [i.id])).rowCount)
        throw new BadRequestException('This invitation has already been used.');
      const user = await who(tx);
      if (i.org_id) {
        if (!(await tx.query('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2', [i.org_id, user.id])).rowCount)
          await this.room(tx, i.org_id, null);
        const r = await tx.query('INSERT INTO memberships (org_id, user_id, role, role_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [
          i.org_id,
          user.id,
          i.role,
          i.role_id,
        ]);
        if (r.rowCount)
          await audit(tx, { userId: user.id, orgId: i.org_id, role: 'owner' }, 'joined', 'business', null, {
            number: i.email,
            role: i.role,
          });
      } else
        await tx.query('UPDATE users SET may_create_business = true, is_operator = is_operator OR $2 WHERE id = $1', [user.id, i.operator]);
      return user;
    });
  }
}

@OwnerOnly()
@Controller('orgs/current/invites')
export class OrgInvitesController {
  constructor(private readonly db: Db) {}
  @OwnerOnly()
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) =>
      (
        await tx.query(
          `SELECT i.id, i.email, i.role, r.name AS role_name, i.expires_at FROM invitations i LEFT JOIN roles r ON r.id = i.role_id AND r.org_id = i.org_id WHERE i.org_id = $1 AND i.expires_at > now() ORDER BY i.created_at DESC`,
          [ctx.orgId],
        )
      ).rows.map((i) => ({ ...i, role_name: i.role_name ?? ROLES[i.role as Preset]?.name })),
    );
  }
  @OwnerOnly()
  @HttpCode(204)
  @Delete(':id')
  revoke(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('DELETE FROM invitations WHERE id = $1 AND org_id = $2 RETURNING email', [id, ctx.orgId]);
      if (r.rowCount) await audit(tx, ctx, 'cancelled', 'invitation', null, { number: r.rows[0].email });
    });
  }
}

type AppUser = { id: string; name: string; operator: boolean };
/** For whoever runs this server: letting new businesses in. */
@SignedIn()
@Controller('operator/invites')
export class OperatorController {
  constructor(
    private readonly db: Db,
    private readonly invites: Invites,
  ) {}
  private check(u: AppUser) {
    if (!u.operator) throw new ForbiddenException('Only the person who runs this server can do this.');
  }
  @SignedIn()
  @Get()
  list(@User() u: AppUser) {
    this.check(u);
    return this.db.run(
      { role: 'operator' },
      async (tx) =>
        (
          await tx.query(
            'SELECT id, email, expires_at FROM invitations WHERE org_id IS NULL AND expires_at > now() ORDER BY created_at DESC',
          )
        ).rows,
    );
  }
  @SignedIn()
  @Post()
  async invite(@User() u: AppUser, @Body(new Zod(z.object({ email: zInviteEmail }))) b: { email: string }) {
    this.check(u);
    this.invites.limit(u.id);
    const has = (await this.db.pool.query('UPDATE users SET may_create_business = true WHERE lower(email) = $1 RETURNING id', [b.email]))
      .rowCount;
    if (has) return { already: true }; // they have an account, so they can add a business from their menu now
    const link = await this.db.run({ role: 'operator' }, (tx) => this.invites.create(tx, u.id, b.email, null));
    return { link, emailed: await this.invites.send(b.email, link, null, u.name) };
  }
  @SignedIn()
  @HttpCode(204)
  @Delete(':id')
  async revoke(@User() u: AppUser, @Param('id', ParseUUIDPipe) id: string) {
    this.check(u);
    await this.db.run({ role: 'operator' }, (tx) => tx.query('DELETE FROM invitations WHERE id = $1 AND org_id IS NULL', [id]));
  }
}
