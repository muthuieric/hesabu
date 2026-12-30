import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { Limits } from '../common/limits';
import { canEmail, sendPlain } from '../common/mailer';
import { Ctx, Db } from '../db/db.service';
import { env } from '../env';
import { verifyPassword } from './passwords';

export const zPassword = z.string('Enter your password').min(1, 'Enter your password').max(200);

/** Guards the settings that decide where money goes. */
@Injectable()
export class Confirm {
  private readonly log = new Logger('Payment settings');
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
  ) {}
  /** Asked again in case someone else is at an owner's open computer. */
  async password(userId: string, password: string) {
    const key = `change:${userId}`;
    this.limits.use(key, 10, 900);
    const u = (await this.db.pool.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0];
    if (!(await verifyPassword(password, u.password_hash))) throw new BadRequestException('Your password is not right.');
    this.limits.clear(key);
  }
  /** For something that needs it only sometimes. */
  async need(userId: string, password: string | null | undefined, why: string) {
    if (!password) throw new BadRequestException(`Enter your password to ${why}.`);
    await this.password(userId, password);
  }
  /** Emails every owner, so that a change nobody expected is noticed. It never holds up or undoes the change itself. */
  async tellOwners(ctx: Ctx, what: string, now: string) {
    if (!canEmail()) return;
    try {
      const { people, business, by } = await this.db.run({ ...ctx, readOnly: true }, async (tx) => ({
        people: (
          await tx.query(
            `SELECT u.name, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND m.role = 'owner'`,
            [ctx.orgId],
          )
        ).rows,
        business: (await tx.query('SELECT name FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].name as string,
        by: (await tx.query('SELECT name FROM users WHERE id = $1', [ctx.userId])).rows[0].name as string,
      }));
      const at = new Date().toLocaleString('en-GB', { timeZone: env.timeZone, dateStyle: 'long', timeStyle: 'short' });
      const text = `${by} changed the ${what} of ${business} on ${at}.\n\n${now}\n\nIf you expected this, there is nothing to do. If not, sign in to Hesabu, put it right under Settings, change your password, and check who else is an owner.\n`;
      for (const p of people)
        await sendPlain({ name: p.name, address: p.email }, `${business}: the ${what} changed`, text).catch((e) =>
          this.log.error(`An owner could not be told: ${e?.message}`),
        );
    } catch (e: any) {
      this.log.error(`Owners could not be told: ${e?.message}`);
    }
  }
}
