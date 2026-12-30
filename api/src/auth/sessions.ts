import { Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Db } from '../db/db.service';
import { env } from '../env';
import { tellPerson } from './alerts';

const DAYS = 14,
  IDLE_DAYS = 5;
// The __Host- prefix makes browsers refuse this cookie unless it came over https from this exact site.
const COOKIE = env.secureCookie ? '__Host-hesabu' : 'hesabu_session',
  KNOWN = env.secureCookie ? '__Host-hesabu-known' : 'hesabu_known';
export const fingerprint = (t: string) => createHash('sha256').update(t).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
const read = (req: Request, name = COOKIE) =>
  req.headers.cookie
    ?.split(';')
    .map((c) => c.trim().split('='))
    .find(([k]) => k === name)?.[1];

/** Remembers on the browser itself who has signed in there before. It opens nothing: without it, a sign-in is only reported by email. */
const mark = (userId: string) =>
  createHmac('sha256', `known-browser:${process.env.APP_SECRET ?? ''}`)
    .update(userId)
    .digest('base64url');

export interface AppUser {
  id: string;
  email: string;
  name: string;
  mfa: boolean;
  operator: boolean;
  mayCreate: boolean;
}
const USER = `u.id, u.email, u.name, u.mfa_on AS mfa, u.is_operator AS operator, u.may_create_business AS "mayCreate"`;

/** Who is signed in, and where. The browser holds a random secret, and the database only its fingerprint. */
@Injectable()
export class Sessions {
  constructor(private readonly db: Db) {}
  async start(req: Request, res: Response, userId: string, isNew = false) {
    const token = newToken(),
      before = read(req);
    // Signing in again on the same browser replaces what was there, so no forgotten session stays open.
    if (before) await this.db.pool.query('DELETE FROM sessions WHERE token_hash = $1', [fingerprint(before)]);
    await this.db.pool.query(`DELETE FROM sessions WHERE expires_at < now() OR last_seen < now() - make_interval(days => $1)`, [IDLE_DAYS]);
    await this.db.pool.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at, device) VALUES ($1,$2, now() + make_interval(days => $3), $4)`,
      [fingerprint(token), userId, DAYS, deviceName(req.headers['user-agent'])],
    );
    // Strict: other websites cannot make your browser send this cookie at all.
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: env.secureCookie, path: '/', maxAge: DAYS * 86_400_000 });
    const known = (read(req, KNOWN) ?? '').split('.').filter(Boolean),
      me = mark(userId);
    res.cookie(KNOWN, [me, ...known.filter((x) => x !== me)].slice(0, 8).join('.'), {
      httpOnly: true,
      sameSite: 'strict',
      secure: env.secureCookie,
      path: '/',
      maxAge: 365 * 86_400_000,
    });
    if (!isNew && !known.includes(me))
      void tellPerson(
        this.db,
        userId,
        'New sign-in to Hesabu',
        `Someone signed in to your account from a browser we have not seen before: ${deviceName(req.headers['user-agent'])}.`,
      );
  }
  /** Ends by itself after 14 days, or after 5 days without use. */
  async who(req: Request): Promise<AppUser | null> {
    const token = read(req);
    if (!token) return null;
    const { stale, ...u } =
      (
        await this.db.pool.query(
          `SELECT ${USER}, s.last_seen < now() - interval '5 minutes' AS stale FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND s.last_seen > now() - make_interval(days => $2)`,
          [fingerprint(token), IDLE_DAYS],
        )
      ).rows[0] ?? {};
    if (!u.id) return null;
    if (stale) await this.db.pool.query('UPDATE sessions SET last_seen = now() WHERE token_hash = $1', [fingerprint(token)]);
    return u;
  }
  async end(req: Request, res: Response) {
    const token = read(req);
    if (token) await this.db.pool.query('DELETE FROM sessions WHERE token_hash = $1', [fingerprint(token)]);
    res.clearCookie(COOKIE, { path: '/', secure: env.secureCookie, sameSite: 'strict', httpOnly: true });
  }
  async endOthers(req: Request, userId: string) {
    return (
      await this.db.pool.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, fingerprint(read(req) ?? '')])
    ).rowCount;
  }
  async list(req: Request, userId: string) {
    return (
      await this.db.pool.query(
        "SELECT coalesce(device, 'Unknown device') AS device, created_at, last_seen, token_hash = $2 AS here FROM sessions WHERE user_id = $1 AND expires_at > now() AND last_seen > now() - make_interval(days => $3) ORDER BY here DESC, last_seen DESC LIMIT 50",
        [userId, fingerprint(read(req) ?? ''), IDLE_DAYS],
      )
    ).rows;
  }
}
/** "Chrome on Android" says enough to recognise a device. The full text a browser sends is not kept. */
export function deviceName(agent = '') {
  const pick = (l: [RegExp, string][]) => l.find(([r]) => r.test(agent))?.[1];
  const browser = pick([
      [/Edg/, 'Edge'],
      [/OPR|Opera/, 'Opera'],
      [/SamsungBrowser/, 'Samsung Internet'],
      [/Firefox|FxiOS/, 'Firefox'],
      [/Chrome|CriOS/, 'Chrome'],
      [/Safari/, 'Safari'],
    ]),
    system = pick([
      [/Android/, 'Android'],
      [/iPhone/, 'iPhone'],
      [/iPad/, 'iPad'],
      [/Windows/, 'Windows'],
      [/Mac OS/, 'Mac'],
      [/Linux/, 'Linux'],
    ]);
  return browser && system ? `${browser} on ${system}` : (browser ?? system ?? 'Unknown device');
}
