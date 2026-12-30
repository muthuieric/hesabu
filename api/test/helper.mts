// Runs against a real PostgreSQL database called hesabu_test, which is wiped every time.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

export const require = createRequire(import.meta.url);
require('reflect-metadata');
const { Client } = require('pg');
const { env } = require('../dist/env.js');

const onTestDb = (url: string) => {
  const u = new URL(url);
  u.pathname = '/hesabu_test';
  return u.toString();
};
const adminUrl: string = env.adminDatabaseUrl;
process.env.DATABASE_URL = onTestDb(env.databaseUrl);
process.env.ADMIN_DATABASE_URL = onTestDb(adminUrl);

let app: any,
  base = '';
process.env.DISABLE_JOBS = '1';
// Each test person comes from their own address, as real people do.
process.env.TRUST_PROXY = '1';
// phase7 turns this off again to test invitations.
process.env.OPEN_SIGNUP = 'true';
process.env.PASSWORD_LEAK_CHECK = 'off'; // tests never ask outside services
let people = 0;
// Tests send far more requests than a person. phase5 lowers these again to test the limits themselves.
process.env.RATE_PER_ADDRESS ??= '100000';
process.env.RATE_PER_PERSON ??= '100000';
process.env.RATE_CHANGES ??= '100000';

/** What setup() gives everyone. */
export const PASSWORD = 'a-long-password';

export class Session {
  cookie = '';
  org = '';
  address = `10.0.${++people >> 8}.${people & 255}`;
  async call(method: string, path: string, body?: unknown, org = this.org) {
    const r = await fetch(`${base}/api${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        cookie: this.cookie,
        'x-forwarded-for': this.address,
        ...(org ? { 'x-org-id': org } : {}),
      },
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
  }
  async ok(method: string, path: string, body?: unknown) {
    const r = await this.call(method, path, body);
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}

export async function startTestApp() {
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS hesabu_test WITH (FORCE)');
  await admin.query('CREATE DATABASE hesabu_test');
  await admin.end();
  await require('../dist/db/migrate.js').migrate();
  app = await require('../dist/app.js').createApp(true);
  await app.listen(0);
  base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const appDb = new Client({ connectionString: process.env.DATABASE_URL });
  await appDb.connect();
  return {
    app,
    base,
    appDb,
    stop: async () => {
      await appDb.end();
      await app.close();
    },
  };
}
export async function setup(s: Session, name: string) {
  await s.ok('POST', '/auth/register', { name, email: `${name}@test.local`, password: 'a-long-password' });
  s.org = (await s.ok('POST', '/orgs', { name: `${name} Ltd` })).id;
}
/** Invites someone who has an account, and accepts for them. */
export async function join(owner: Session, person: Session, email: string, role: object) {
  const { link } = await owner.ok('POST', '/orgs/current/members', { email, ...role });
  await person.ok('POST', '/auth/invite/accept', { token: link.split('#')[1] });
  person.org = owner.org;
}
