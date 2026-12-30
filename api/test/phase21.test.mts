// How people sign in: stored passwords, notices, and asking again before something that matters.
import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PASSWORD, require, Session, setup, startTestApp } from './helper.mts';
const { SMTPServer } = require('smtp-server');

const boss = new Session(),
  mails: string[] = [];
let run: any, smtp: any, admin: any, totp: any;
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
/** Signs in as a browser would, keeping every cookie. */
async function browser(email: string, password: string, cookies: Record<string, string> = {}) {
  const r = await fetch(`${run.base}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
      cookie: Object.entries(cookies)
        .map((c) => c.join('='))
        .join('; '),
    },
    body: JSON.stringify({ email, password }),
  });
  for (const c of r.headers.getSetCookie()) {
    const [k, v] = c.split(';')[0]!.split('=');
    cookies[k!] = v!;
  }
  return { status: r.status, cookies };
}
const mailed = async (n: number) => {
  for (let i = 0; i < 100 && mails.length < n; i++) await new Promise((ok) => setTimeout(ok, 30));
  await new Promise((ok) => setTimeout(ok, 150)); // and no more than that
  assert.equal(mails.length, n);
  return mails.at(-1)!;
};
const stored = async (email: string) =>
  (await admin.query('SELECT password_hash FROM users WHERE email = $1', [email])).rows[0].password_hash;

before(async () => {
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData(s: any, _: any, done: any) {
      let raw = '';
      s.on('data', (c: Buffer) => (raw += c));
      s.on('end', () => (mails.push(raw), done()));
    },
  });
  await new Promise<void>((ok) => smtp.listen(0, '127.0.0.1', ok));
  process.env.APP_SECRET = 'x'.repeat(40);
  run = await startTestApp();
  totp = require('../dist/common/totp.js');
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  await setup(boss, 'boss');
  process.env.SMTP_URL = `smtp://127.0.0.1:${smtp.server.address().port}`;
  process.env.MAIL_FROM = 'books@example.test';
});
after(async () => {
  await admin?.end();
  await run?.stop();
  smtp?.close();
});

test('an older, weaker stored password still works, and is strengthened when it is used', async () => {
  const salt = randomBytes(16),
    old = `${salt.toString('hex')}:${scryptSync(PASSWORD, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex')}`;
  const cookies = (await browser('boss@test.local', PASSWORD)).cookies;
  await mailed(1);
  await admin.query('UPDATE users SET password_hash = $1', [old]);
  assert.equal((await browser('boss@test.local', 'not-the-password', cookies)).status, 401);
  assert.equal(await stored('boss@test.local'), old);
  assert.equal((await browser('boss@test.local', PASSWORD, cookies)).status, 200);
  const now = await stored('boss@test.local');
  assert.match(now, /^p3:[0-9a-f]{32}:[0-9a-f]{64}$/);
  assert.equal((await browser('boss@test.local', PASSWORD, cookies)).status, 200);
  assert.equal(await stored('boss@test.local'), now);
});

test('a sign-in from a new browser is reported once, and replaces the session there', async () => {
  mails.length = 0;
  const { cookies } = await browser('boss@test.local', PASSWORD);
  assert.match(await mailed(1), /New sign-in to Hesabu/);
  const first = cookies.hesabu_session!;
  await browser('boss@test.local', PASSWORD, cookies);
  await mailed(1);
  const me = (cookie: string) => fetch(`${run.base}/api/auth/me`, { headers: { cookie } }).then((r) => r.status);
  assert.deepEqual([await me(`hesabu_session=${first}`), await me(`hesabu_session=${cookies.hesabu_session}`)], [401, 200]);
  assert.equal(await me(`hesabu_known=${cookies.hesabu_known}`), 401, 'being known opens nothing');
});

test('a changed password is reported, and closes every older way in', async () => {
  mails.length = 0;
  const id = (await boss.ok('GET', '/auth/me')).user.id,
    link = await require('../dist/auth/auth.js').newResetToken({ pool: run.appDb }, id),
    ticket = 't'.repeat(43);
  const { fingerprint } = require('../dist/auth/sessions.js');
  await admin.query(`INSERT INTO login_tickets (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '5 minutes')`, [
    fingerprint(ticket),
    id,
  ]);
  await boss.ok('POST', '/auth/password', { current: PASSWORD, password: 'seven-green-kettles' });
  assert.match(await mailed(1), /password was changed/);
  assert.equal(await status(new Session(), 'POST', '/auth/reset', { token: link, password: 'taken-by-a-thief' }), 400);
  assert.equal((await admin.query('SELECT 1 FROM login_tickets')).rowCount, 0);
  const again = await require('../dist/auth/auth.js').newResetToken({ pool: run.appDb }, id);
  await new Session().ok('POST', '/auth/reset', { token: again, password: PASSWORD });
  assert.match(await mailed(2), /link sent to your email/);
  await boss.ok('POST', '/auth/login', { email: 'boss@test.local', password: PASSWORD });
  await mailed(3);
});

test('making an owner or an access key asks for the password', async () => {
  const owner = { email: 'next@test.local', role: 'owner' },
    key = { name: 'Shop', can: { sales: 'view' } };
  for (const password of [undefined, '', 'wrong']) {
    assert.equal(await status(boss, 'POST', '/orgs/current/members', { ...owner, password }), 400);
    assert.equal(await status(boss, 'POST', '/keys', { ...key, password }), 400);
  }
  await boss.ok('POST', '/orgs/current/members', { ...owner, role: 'viewer' }); // others as before
  await boss.ok('POST', '/orgs/current/members', { ...owner, password: PASSWORD });
  await boss.ok('POST', '/keys', { ...key, password: PASSWORD });
  assert.doesNotMatch(JSON.stringify((await admin.query('SELECT details FROM audit_log')).rows), new RegExp(PASSWORD));
});

test('on the internet, whoever runs the server needs two-step sign-in, and each change to it is reported', async () => {
  await admin.query('UPDATE users SET is_operator = true');
  assert.equal(await status(boss, 'GET', '/operator/billing'), 200, 'not on your own computer');
  process.env.PUBLIC_URL = 'https://books.example.test';
  for (const p of ['/operator/billing', '/operator/invites', '/operator/requests', '/OPERATOR/billing'])
    assert.equal(await status(boss, 'GET', p), 403, p);
  assert.equal(await status(boss, 'GET', '/accounts'), 200, 'their own business still opens');
  mails.length = 0;
  await new Promise((ok) => setTimeout(ok, 200));
  mails.length = 0;
  const { secret } = await boss.ok('POST', '/auth/mfa/start', { password: PASSWORD }),
    { codes } = await boss.ok('POST', '/auth/mfa/confirm', { code: totp.codeAt(secret, totp.stepAt()) });
  assert.match(await mailed(1), /Two-step sign-in is on/);
  assert.equal(await status(boss, 'GET', '/operator/billing'), 200);
  const phone = new Session(),
    { ticket } = await phone.ok('POST', '/auth/login', { email: 'boss@test.local', password: PASSWORD });
  await phone.ok('POST', '/auth/login/code', { ticket, code: codes[0] });
  await mailed(3); // the recovery code, and the new browser
  assert.match(mails.join(), /recovery code was used/);
  await boss.ok('POST', '/auth/mfa/off', { password: PASSWORD, code: codes[1] });
  assert.match(await mailed(4), /Two-step sign-in is off/);
  assert.doesNotMatch(mails.join(), new RegExp(`${secret}|${codes[2]}|${PASSWORD}`));
});
