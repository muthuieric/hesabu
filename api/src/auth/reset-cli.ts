import { Db } from '../db/db.service';
import { env } from '../env';
import { newResetToken } from './auth';

/** For the person who runs the server: npm run reset-password -- someone@example.com */
async function main() {
  const email = process.argv[2]?.toLowerCase(),
    db = new Db();
  try {
    const u = email && (await db.pool.query('SELECT id FROM users WHERE lower(email) = $1', [email])).rows[0];
    if (!u) throw new Error(email ? 'No account uses that email.' : 'Usage: npm run reset-password -- someone@example.com');
    console.log(
      `Send them this link. It works once, for one hour:\n${env.publicUrl || `http://localhost:${env.port}`}/reset#${await newResetToken(db, u.id)}`,
    );
  } finally {
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
