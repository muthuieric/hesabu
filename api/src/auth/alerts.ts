import { Logger } from '@nestjs/common';
import { canEmail, sendPlain } from '../common/mailer';
import { Db } from '../db/db.service';
import { env } from '../env';

const log = new Logger('Account notices');
/** Tells someone about a change to how they sign in, so that one they did not make is noticed. It never holds up the change itself. */
export async function tellPerson(db: Db, userId: string, subject: string, what: string) {
  if (!canEmail()) return;
  try {
    const u = (await db.pool.query('SELECT name, email FROM users WHERE id = $1', [userId])).rows[0];
    const at = new Date().toLocaleString('en-GB', { timeZone: env.timeZone, dateStyle: 'long', timeStyle: 'short' });
    await sendPlain(
      { name: u.name, address: u.email },
      subject,
      `Hello ${u.name},\n\n${what}\n\nWhen: ${at}\n\nIf this was you, there is nothing to do. If not, open Hesabu yourself, choose "Forgot your password?" to set a new one, which signs out every device, and tell the owner of your business.\n`,
    );
  } catch (e: any) {
    log.error(`A notice could not be sent: ${e?.message}`);
  }
}
