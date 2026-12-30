import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import QRCode from 'qrcode';
import { Limits, TooMany } from '../common/limits';
import { open, seal } from '../common/secrets';
import { match, newSecret, uri } from '../common/totp';
import { Db, Tx } from '../db/db.service';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // without the ones people mix up
const hash = (userId: string, code: string) => createHash('sha256').update(`${userId}:${code}`).digest('hex');
const WRONG = 5,
  WINDOW = 15 * 60;

/** Two-step sign-in with an authenticator app. No text messages, which cost money and can be taken over by swapping a SIM card. */
@Injectable()
export class Mfa {
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
  ) {}

  async status(user: { id: string; mfa: boolean }) {
    return {
      on: user.mfa,
      codesLeft: user.mfa
        ? await this.db.run(
            { userId: user.id },
            async (tx) => (await tx.query('SELECT count(*)::int AS n FROM user_recovery_codes WHERE user_id = $1', [user.id])).rows[0].n,
          )
        : 0,
    };
  }

  /** Nothing is switched on until a code from the app has been entered, so a half-finished setup cannot lock anyone out. */
  async start(user: { id: string; email: string; mfa: boolean }) {
    if (user.mfa) throw new BadRequestException('Two-step sign-in is already on.');
    const secret = newSecret();
    await this.db.run({ userId: user.id }, (tx) =>
      tx.query('INSERT INTO user_mfa (user_id, secret) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET secret = $2, last_step = 0', [
        user.id,
        seal(secret),
      ]),
    );
    return { secret, qr: await QRCode.toDataURL(uri(secret, user.email), { margin: 1, width: 240 }) };
  }

  confirm(user: { id: string; mfa: boolean }, code: string) {
    if (user.mfa) throw new BadRequestException('Two-step sign-in is already on.');
    return this.guarded(
      user.id,
      (tx) => this.fromApp(tx, user.id, code),
      async (tx) => {
        await tx.query('UPDATE users SET mfa_on = true WHERE id = $1', [user.id]);
        return this.fill(tx, user.id);
      },
    );
  }

  /** Throws unless this is the current code from the app, or a recovery code that has not been used. */
  check(userId: string, code: string) {
    return this.guarded(
      userId,
      async (tx) => {
        if (await this.fromApp(tx, userId, code)) return 'app' as const;
        const used = (
          await tx.query('DELETE FROM user_recovery_codes WHERE user_id = $1 AND code_hash = $2', [
            userId,
            hash(userId, code.toLowerCase().replace(/[^a-z0-9]/g, '')),
          ])
        ).rowCount;
        return used ? ('recovery' as const) : false;
      },
      async (_, how) => how,
    );
  }
  newCodes(userId: string) {
    return this.db.run({ userId }, (tx) => this.fill(tx, userId));
  }
  off(userId: string) {
    return this.db.run({ userId }, async (tx) => {
      await tx.query('DELETE FROM user_mfa WHERE user_id = $1', [userId]);
      await tx.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
      await tx.query('UPDATE users SET mfa_on = false WHERE id = $1', [userId]);
    });
  }

  /** Five wrong codes in 15 minutes and no more are looked at. With a million possible codes, guessing is hopeless. */
  private async guarded<T, H>(userId: string, right: (tx: Tx) => Promise<H | false>, then: (tx: Tx, how: H) => Promise<T>) {
    const key = `mfa:${userId}`,
      wait = this.limits.waiting(key, WRONG);
    if (wait) throw new TooMany(wait, 'Too many wrong codes.');
    this.limits.add(key, WINDOW); // counted before looking, so many guesses sent at once are all counted
    const result = await this.db.run({ userId }, async (tx) => {
      const how = await right(tx);
      return how ? { value: await then(tx, how) } : null;
    });
    if (!result) throw new BadRequestException('That code is not right. Use the newest one in your app.');
    this.limits.clear(key);
    return result.value;
  }
  private async fromApp(tx: Tx, userId: string, code: string) {
    const digits = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) return false;
    const m = (await tx.query('SELECT secret, last_step FROM user_mfa WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
    const step = m && match(open(m.secret), digits, Number(m.last_step));
    if (!step) return false;
    await tx.query('UPDATE user_mfa SET last_step = $2 WHERE user_id = $1', [userId, step]);
    return true;
  }
  private async fill(tx: Tx, userId: string) {
    const codes = Array.from({ length: 10 }, () => Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join(''));
    await tx.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
    await tx.query('INSERT INTO user_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])', [
      userId,
      codes.map((c) => hash(userId, c)),
    ]);
    return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  }
}
