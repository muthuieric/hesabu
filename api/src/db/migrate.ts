import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, escapeLiteral } from 'pg';
import { env } from '../env';

export async function migrate() {
  const app = new URL(env.databaseUrl);
  if (app.username !== 'hesabu_app') throw new Error('DATABASE_URL must use the hesabu_app role.');
  const db = new Client({ connectionString: env.adminDatabaseUrl });
  await db.connect();
  try {
    await db.query('SELECT pg_advisory_lock(7203301)');
    const exists = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = 'hesabu_app'`);
    await db.query(
      `${exists.rowCount ? 'ALTER' : 'CREATE'} ROLE hesabu_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${escapeLiteral(decodeURIComponent(app.password))}`,
    );
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    // Migrations are plain SQL, kept in src and read from there after the build too.
    const dir = join(__dirname, '../../src/db/migrations');
    for (const name of readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()) {
      if ((await db.query('SELECT 1 FROM migrations WHERE name = $1', [name])).rowCount) continue;
      await db.query('BEGIN');
      try {
        await db.query(readFileSync(join(dir, name), 'utf8'));
        await db.query('INSERT INTO migrations (name) VALUES ($1)', [name]);
        await db.query('COMMIT');
        console.log(`Applied ${name}`);
      } catch (e) {
        await db.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  migrate().then(
    () => console.log('Database is up to date.'),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
