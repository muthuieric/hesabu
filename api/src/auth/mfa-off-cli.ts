import { Limits } from '../common/limits';
import { Db } from '../db/db.service';
import { Mfa } from './mfa';

/** For someone who lost both their phone and their recovery codes: npm run turn-off-mfa -- someone@example.com. Make sure it is really them first. */
async function main() {
  const email = process.argv[2]?.toLowerCase(),
    db = new Db(),
    limits = new Limits();
  try {
    const u = email && (await db.pool.query('SELECT id FROM users WHERE lower(email) = $1', [email])).rows[0];
    if (!u) throw new Error(email ? 'No account uses that email.' : 'Usage: npm run turn-off-mfa -- someone@example.com');
    await new Mfa(db, limits).off(u.id);
    await db.pool.query('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    console.log('Two-step sign-in is off for this account, and it is signed out everywhere. They can now sign in with their password.');
  } finally {
    limits.onModuleDestroy();
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
