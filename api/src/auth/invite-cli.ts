import { Limits } from '../common/limits';
import { Db } from '../db/db.service';
import { Invites } from './invites';

/** For whoever runs the server: npm run invite -- owner@example.com [--operator]. An operator can invite more businesses from inside the app. */
async function main() {
  const email = process.argv[2]?.toLowerCase(),
    operator = process.argv.includes('--operator'),
    db = new Db(),
    limits = new Limits();
  try {
    if (!email?.includes('@')) throw new Error('Usage: npm run invite -- someone@example.com [--operator]');
    const u = (
      await db.pool.query(
        'UPDATE users SET may_create_business = true, is_operator = is_operator OR $2 WHERE lower(email) = $1 RETURNING id',
        [email, operator],
      )
    ).rows[0];
    if (u)
      return console.log(
        operator
          ? 'This account can now invite new businesses, under Settings, Invite businesses.'
          : 'This account can now add a business from its menu.',
      );
    const link = await db.run({ role: 'operator' }, (tx) => new Invites(db, limits).create(tx, null, email, null, operator));
    console.log(`Send them this link. It works once, for 7 days:\n${link}`);
  } finally {
    limits.onModuleDestroy();
    await db.onModuleDestroy();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
