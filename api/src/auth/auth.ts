import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public, SignedIn, User, Zod, zName } from '../common/http';
import { Preset, rights, ROLES } from '../common/access';
import { canStoreImages, logoUrl } from '../common/cloudinary';
import { Invites } from './invites';
import { Mfa } from './mfa';
import { tellPerson } from './alerts';
import { checkNewPassword, hashPassword, outdated, verifyPassword } from './passwords';
import { AppUser, fingerprint, newToken, Sessions } from './sessions';
import { Limits, network, TooMany } from '../common/limits';
import { canEmail, sendPlain } from '../common/mailer';
import { Db, Tx } from '../db/db.service';
import { env } from '../env';

/** A link that works once, for an hour. */
export async function newResetToken(db: Db, userId: string) {
  const token = newToken();
  await db.pool.query('DELETE FROM password_resets WHERE expires_at < now()');
  await db.pool.query(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, [
    fingerprint(token),
    userId,
  ]);
  return token;
}

const zEmail = z
  .email('Enter a valid email')
  .max(200)
  .transform((e) => e.toLowerCase());
const zPassword = z.string().min(10, 'Use at least 10 characters').max(200);
const Register = z.object({
  name: zName(100),
  email: zEmail.optional(),
  password: zPassword,
  token: z.string().min(20).max(100).optional(),
  /** The box on the join page: they agree to the terms and the privacy page. */
  terms: z.boolean().optional(),
});
const zToken = z.object({ token: z.string().min(20).max(100) });
const zCode = z.string().trim().max(30);
const WRONG_LIMIT = 10,
  WRONG_EVERYWHERE = 50,
  WRONG_WINDOW = 15 * 60;
export const SAMPLE_EMAIL = 'demo@hesabu.test';
const Reset = z.object({ token: z.string().min(20).max(100), password: zPassword });
const Change = z.object({ current: z.string().max(200), password: zPassword });
const Login = z.object({ email: zEmail, password: z.string().max(200) });

@Controller('auth')
export class AuthController {
  private readonly log = new Logger('Auth');
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
    private readonly mfa: Mfa,
    private readonly invites: Invites,
    private readonly sessions: Sessions,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  async register(@Req() req: Request, @Body(new Zod(Register)) b: z.infer<typeof Register>, @Res({ passthrough: true }) res: Response) {
    if (!b.token && (!env.openSignUp || !b.email))
      throw new ForbiddenException(
        'Hesabu is by invitation. Ask the person who runs it, or the owner of the business you work for, to invite you.',
      );
    const invite = b.token ? await this.invites.find(b.token) : null,
      email = (invite?.email ?? b.email)!;
    await checkNewPassword(b.password, email);
    const hash = await hashPassword(b.password);
    const add = async (db: { query: Tx['query'] }) => {
      const r = await db.query(
        'INSERT INTO users (name, email, password_hash, may_create_business, terms_at) VALUES ($1,$2,$3,$4,CASE WHEN $5::boolean THEN now() END) ON CONFLICT DO NOTHING RETURNING id, name, email',
        [b.name, email, hash, !invite, b.terms ?? false],
      );
      if (!r.rowCount) throw new ConflictException('An account with that email already exists. Sign in instead.');
      return r.rows[0] as { id: string; name: string; email: string };
    };
    const user = invite ? await this.invites.use(invite, add) : await add(this.db.pool as unknown as Tx);
    await this.sessions.start(req, res, user.id, true);
    return user;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login')
  async login(@Req() req: Request, @Body(new Zod(Login)) b: z.infer<typeof Login>, @Res({ passthrough: true }) res: Response) {
    // Counted before looking, so many guesses sent at once are all counted. A few wrong ones from one place block only that place, which stops a stranger
    // from locking you out. Many from everywhere block the email for a while.
    const here = `login:${b.email}:${network(req.ip)}`,
      all = `login:${b.email}`,
      wait = this.limits.waiting(here, WRONG_LIMIT) || this.limits.waiting(all, WRONG_EVERYWHERE);
    if (wait) {
      this.log.warn(`Sign-in is paused for an account after too many wrong passwords. Last try from ${req.ip}.`);
      throw new TooMany(wait, 'Too many wrong passwords for this email.');
    }
    this.limits.add(here, WRONG_WINDOW);
    this.limits.add(all, WRONG_WINDOW);
    const u = (await this.db.pool.query('SELECT * FROM users WHERE lower(email) = $1', [b.email])).rows[0];
    // Everyone knows the sample account's password, so it stops working once the app is public.
    if (!(await verifyPassword(b.password, u?.password_hash)) || (env.isPublic && b.email === SAMPLE_EMAIL))
      throw new UnauthorizedException('Wrong email or password.');
    this.limits.clear(here);
    this.limits.clear(all);
    if (outdated(u.password_hash))
      await this.db.pool.query('UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3', [
        u.id,
        await hashPassword(b.password),
        u.password_hash,
      ]);
    if (u.mfa_on) {
      const ticket = newToken();
      await this.db.pool.query('DELETE FROM login_tickets WHERE expires_at < now()');
      await this.db.pool.query(`INSERT INTO login_tickets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '5 minutes')`, [
        fingerprint(ticket),
        u.id,
      ]);
      return { ticket }; // no session yet
    }
    await this.sessions.start(req, res, u.id);
    return { id: u.id, name: u.name, email: u.email };
  }

  /** What the sign-in pages need to know before anyone has signed in. */
  @Public()
  @Get('options')
  async options() {
    const plans = (
      await this.db.pool.query(
        'SELECT p.name, p.about, p.price, p.months, p.max_people, b.trial_days FROM plans p CROSS JOIN billing_settings b WHERE b.is_on AND p.is_active ORDER BY p.months, p.price',
      )
    ).rows;
    return {
      openSignUp: env.openSignUp,
      contact: env.contact || null,
      operator: env.operatorName || null,
      address: env.operatorAddress || null,
      plans,
    };
  }
  /** Shows who an invitation is for. The secret is sent in the body, so it stays out of addresses and logs. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  @Post('invite')
  async invitation(@Body(new Zod(zToken)) b: { token: string }) {
    const i = await this.invites.find(b.token);
    return {
      email: i.email,
      business: i.business,
      invitedBy: i.invited_by,
      hasAccount: !!(await this.db.pool.query('SELECT 1 FROM users WHERE lower(email) = $1', [i.email.toLowerCase()])).rowCount,
    };
  }
  /** For someone who already has an account. */
  @SignedIn()
  @HttpCode(200)
  @Post('invite/accept')
  async accept(@User() user: AppUser, @Body(new Zod(zToken)) b: { token: string }) {
    const i = await this.invites.find(b.token);
    if (i.email.toLowerCase() !== user.email.toLowerCase())
      throw new ForbiddenException(`This invitation is for ${i.email}. Sign in with that account.`);
    await this.invites.use(i, async () => user);
    return { orgId: i.org_id };
  }
  /** Being asked into a business shows up here. Nobody is added to one without agreeing. */
  @SignedIn()
  @HttpCode(200)
  @Post('invitations/:id/:answer')
  async answer(
    @User() user: AppUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('answer', new Zod(z.enum(['accept', 'decline']))) answer: string,
  ) {
    const i = (await this.invites.waiting(user.id)).find((x) => x.id === id);
    if (!i) throw new BadRequestException('This invitation is no longer open.');
    await (answer === 'accept' ? this.invites.use(i, async () => user) : this.invites.decline(i));
    return { orgId: answer === 'accept' ? i.org_id : null };
  }

  /** The second step: a code from the authenticator app, or a recovery code. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('login/code')
  async loginCode(
    @Req() req: Request,
    @Body(new Zod(z.object({ ticket: z.string().max(100), code: zCode }))) b: { ticket: string; code: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const t = (
      await this.db.pool.query('SELECT user_id FROM login_tickets WHERE token_hash = $1 AND expires_at > now()', [fingerprint(b.ticket)])
    ).rows[0];
    if (!t) throw new BadRequestException('That took too long. Enter your password again.');
    const how = await this.mfa.check(t.user_id, b.code);
    if (!(await this.db.pool.query('DELETE FROM login_tickets WHERE token_hash = $1', [fingerprint(b.ticket)])).rowCount)
      throw new BadRequestException('Enter your password again.');
    await this.sessions.start(req, res, t.user_id);
    if (how === 'recovery')
      this.tell(
        t.user_id,
        'A recovery code was used',
        'Someone signed in to your account with one of your recovery codes instead of the app.',
      );
    return { ok: true };
  }

  @SignedIn()
  @Get('mfa')
  mfaStatus(@User() user: { id: string; mfa: boolean }) {
    return this.mfa.status(user);
  }
  @SignedIn()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/start')
  async mfaStart(@User() user: AppUser, @Body(new Zod(z.object({ password: z.string().max(200) }))) b: { password: string }) {
    await this.password(user.id, b.password);
    return this.mfa.start(user);
  }
  @SignedIn()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/confirm')
  async mfaConfirm(@Req() req: Request, @User() user: AppUser, @Body(new Zod(z.object({ code: zCode }))) b: { code: string }) {
    const codes = await this.mfa.confirm(user, b.code);
    await this.signOutOthers(req, user); // those sessions began without a code
    this.tell(user.id, 'Two-step sign-in is on', 'Two-step sign-in was turned on for your account.');
    return { codes };
  }
  @SignedIn()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/codes')
  async mfaCodes(@User() user: AppUser, @Body(new Zod(z.object({ code: zCode }))) b: { code: string }) {
    await this.mfa.check(user.id, b.code);
    const codes = await this.mfa.newCodes(user.id);
    this.tell(user.id, 'New recovery codes', 'New recovery codes were made for your account. The old ones no longer work.');
    return { codes };
  }
  @SignedIn()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('mfa/off')
  async mfaOff(
    @User() user: AppUser,
    @Body(new Zod(z.object({ password: z.string().max(200), code: zCode }))) b: { password: string; code: string },
  ) {
    await this.password(user.id, b.password);
    await this.mfa.check(user.id, b.code);
    await this.mfa.off(user.id);
    this.tell(user.id, 'Two-step sign-in is off', 'Two-step sign-in was turned off for your account. A password alone now opens it.');
    return { ok: true };
  }
  private tell(userId: string, subject: string, what: string) {
    void tellPerson(this.db, userId, subject, what);
  }
  /** Asked again before anything that weakens or changes how someone signs in, in case they left a computer open. */
  private async password(userId: string, password: string) {
    this.limits.use(`change:${userId}`, WRONG_LIMIT, WRONG_WINDOW);
    const u = (await this.db.pool.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0];
    if (!(await verifyPassword(password, u.password_hash))) throw new BadRequestException('Your current password is not right.');
  }

  @Public()
  @HttpCode(204)
  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.sessions.end(req, res);
  }

  /** Always gives the same answer, so nobody can use it to find out who has an account. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('forgot')
  forgot(@Body(new Zod(z.object({ email: zEmail }))) b: { email: string }) {
    if (!env.smtpUrl || !env.mailFrom || !env.publicUrl)
      throw new BadRequestException('This server cannot send email yet. Ask the person who runs it to reset your password.');
    if (!this.limits.waiting(`forgot:${b.email}`, 3)) {
      this.limits.add(`forgot:${b.email}`, 3600);
      void this.sendReset(b.email).catch((e) => this.log.error(`Password email failed: ${e?.message}`));
    }
    return { ok: true };
  }
  private async sendReset(email: string) {
    const u = (await this.db.pool.query('SELECT id, name, email FROM users WHERE lower(email) = $1', [email])).rows[0];
    if (!u) return;
    const link = `${env.publicUrl}/reset#${await newResetToken(this.db, u.id)}`;
    await sendPlain(
      { name: u.name, address: u.email },
      'Choose a new Hesabu password',
      `Hello ${u.name},\n\nUse this link to choose a new password. It works once, for one hour.\n\n${link}\n\nIf you did not ask for this, ignore this email. Your password has not changed.`,
    );
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('reset')
  async reset(@Body(new Zod(Reset)) b: z.infer<typeof Reset>) {
    const who = (
      await this.db.pool.query('SELECT u.email FROM password_resets p JOIN users u ON u.id = p.user_id WHERE p.token_hash = $1', [
        fingerprint(b.token),
      ])
    ).rows[0];
    await checkNewPassword(b.password, who?.email);
    const hash = await hashPassword(b.password);
    const id = await this.db.run({}, async (tx) => {
      const r = (
        await tx.query('DELETE FROM password_resets WHERE token_hash = $1 AND expires_at > now() RETURNING user_id', [fingerprint(b.token)])
      ).rows[0];
      if (!r) throw new BadRequestException('This link has been used or is too old. Ask for a new one.');
      const u = (await tx.query('UPDATE users SET password_hash = $2 WHERE id = $1 RETURNING lower(email) AS email', [r.user_id, hash]))
        .rows[0];
      await tx.query('DELETE FROM password_resets WHERE user_id = $1', [r.user_id]);
      await tx.query('DELETE FROM sessions WHERE user_id = $1', [r.user_id]);
      await tx.query('DELETE FROM login_tickets WHERE user_id = $1', [r.user_id]);
      this.limits.clear(`login:${u.email}`);
      return r.user_id as string;
    });
    this.tell(
      id,
      'Your Hesabu password was changed',
      'Your password was changed with a link sent to your email. Every device was signed out.',
    );
    return { ok: true };
  }

  @SignedIn()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('password')
  async change(@Req() req: Request, @User() user: AppUser, @Body(new Zod(Change)) b: z.infer<typeof Change>) {
    await this.password(user.id, b.current);
    await checkNewPassword(b.password, user.email);
    await this.db.pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, await hashPassword(b.password)]);
    // A link or a half-finished sign-in from before must not get around the new password.
    await this.db.pool.query('DELETE FROM password_resets WHERE user_id = $1', [user.id]);
    await this.db.pool.query('DELETE FROM login_tickets WHERE user_id = $1', [user.id]);
    this.tell(user.id, 'Your Hesabu password was changed', 'Your password was changed from Your account. Other devices were signed out.');
    return this.signOutOthers(req, user);
  }

  /** Where this person is signed in now. */
  @SignedIn()
  @Get('devices')
  devices(@Req() req: Request, @User() user: AppUser) {
    return this.sessions.list(req, user.id);
  }
  /** For a lost phone or a shared computer. */
  @SignedIn()
  @HttpCode(200)
  @Post('sign-out-others')
  async signOutOthers(@Req() req: Request, @User() user: { id: string }) {
    return { ended: await this.sessions.endOthers(req, user.id) };
  }

  @SignedIn()
  @Get('me')
  async me(@User() user: { id: string }) {
    const orgs = await this.db.run({ userId: user.id }, (tx) =>
      tx.query(
        `SELECT o.id, o.name, o.tax_pin, o.currency, o.fiscal_start_month, o.lock_date, o.email, o.phone, o.address, o.payment_details, o.features, o.taxes, o.approval_limit, o.require_mfa, o.logo_id, o.logo_version, coalesce(kra_sends(o.id), '{}') AS kra, o.id = ANY (works_in($1)) AS on_payroll, m.role, r.name AS role_name, r.can
       FROM memberships m JOIN organizations o ON o.id = m.org_id LEFT JOIN roles r ON r.org_id = m.org_id AND r.id = m.role_id WHERE m.user_id = $1 ORDER BY o.name`,
        [user.id],
      ),
    );
    const invitations = (await this.invites.waiting(user.id)).map((i) => ({ id: i.id, business: i.business, invitedBy: i.invited_by }));
    return {
      user,
      invitations,
      canEmail: canEmail(),
      canLogo: canStoreImages(),
      orgs: orgs.rows.map(({ logo_id, logo_version, ...o }) => ({
        ...o,
        role_name: o.role === 'custom' ? o.role_name : ROLES[o.role as Preset].name,
        can: rights(o),
        logo: logoUrl({ logo_id, logo_version }),
      })),
    };
  }
}
