// Asking for an account, messages from the public pages, and page sizes.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Session, setup, startTestApp } from './helper.mts';

const boss = new Session(),
  owner = new Session();
let run: any;
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const ask = (o: object = {}) => ({ kind: 'access', name: 'Wanjiru', email: 'wanjiru@test.local', business: 'Wanjiru Foods', ...o });
const waiting = async () => (await boss.ok('GET', '/operator/requests')).rows as any[];
const as = async (set: Record<string, string>, sql: string, args: unknown[] = []) => {
  await run.appDb.query('BEGIN');
  try {
    for (const [k, v] of Object.entries(set)) await run.appDb.query('SELECT set_config($1, $2, true)', [`app.${k}`, v]);
    return await run.appDb.query(sql, args);
  } finally {
    await run.appDb.query('ROLLBACK');
  }
};

before(async () => {
  run = await startTestApp();
  await setup(boss, 'boss');
  await setup(owner, 'owner');
  process.env.OPEN_SIGNUP = 'false';
  await run.appDb.query(`UPDATE users SET is_operator = (email = 'boss@test.local')`);
});
after(async () => {
  await run?.stop();
});

test('a request makes no account, and only an operator sees it', async () => {
  const x = new Session();
  assert.deepEqual(await x.ok('POST', '/requests', ask({ phone: '0712345678' })), { ok: true });
  assert.equal(await status(x, 'POST', '/auth/login', { email: 'wanjiru@test.local', password: 'a-long-password' }), 401);
  assert.equal((await run.appDb.query(`SELECT 1 FROM users WHERE email = 'wanjiru@test.local'`)).rowCount, 0);
  assert.equal(await status(x, 'GET', '/operator/requests'), 401);
  assert.equal(await status(owner, 'GET', '/operator/requests'), 403);
  const r = (await waiting())[0];
  assert.deepEqual([r.kind, r.business, r.phone, r.status], ['access', 'Wanjiru Foods', '0712345678', 'new']);
  for (const what of ['approve', 'decline']) assert.equal(await status(owner, 'POST', `/operator/requests/${r.id}/${what}`), 403);
  assert.equal(await status(owner, 'DELETE', `/operator/requests/${r.id}`), 403);
});
test('the answer never tells who has an account, and bad or automatic ones are not kept', async () => {
  const x = new Session();
  assert.deepEqual(await x.ok('POST', '/requests', ask({ email: 'owner@test.local' })), { ok: true });
  assert.deepEqual(await x.ok('POST', '/requests', ask({ email: 'robot@test.local', website: 'http://spam.test' })), { ok: true });
  assert.ok(!(await waiting()).some((r) => r.email === 'robot@test.local'));
  assert.equal(await status(x, 'POST', '/requests', ask({ business: ' ' })), 400);
  assert.equal(await status(x, 'POST', '/requests', ask({ email: 'no' })), 400);
  assert.equal(await status(x, 'POST', '/requests', { kind: 'message', name: 'A', email: 'a@test.local' }), 400);
});
test('one address cannot flood the list', async () => {
  const x = new Session(),
    got = [];
  for (let i = 0; i < 7; i++)
    got.push(await status(x, 'POST', '/requests', { ...ask({ email: `m${i}@test.local` }), kind: 'message', message: 'Hi' }));
  assert.deepEqual(got, [201, 201, 201, 201, 201, 429, 429]);
});
test('approving gives a link that works once, and the person starts their own business', async () => {
  await new Session().ok('POST', '/requests', ask({ email: 'Wanjiru@test.local', name: 'Again' })); // asked twice
  const id = (await waiting()).find((r) => r.name === 'Wanjiru' && r.email === 'wanjiru@test.local').id,
    all = await Promise.all([1, 2, 3].map(() => boss.call('POST', `/operator/requests/${id}/approve`))),
    good = all.filter((r) => r.status === 200);
  assert.equal(good.length, 1, 'pressing twice makes one link');
  assert.ok(!(await waiting()).some((r) => r.email === 'wanjiru@test.local'), 'the second request is answered too');
  const token = /\/invite#([\w-]{43})$/.exec(good[0].body.link)![1],
    x = new Session();
  await x.ok('POST', '/auth/register', { name: 'Wanjiru', password: 'a-long-password', token, terms: true });
  assert.equal(await status(new Session(), 'POST', '/auth/register', { name: 'W', password: 'a-long-password', token }), 400);
  const me = await x.ok('GET', '/auth/me');
  assert.deepEqual([me.user.mayCreate, me.user.operator, me.orgs.length], [true, false, 0]);
  await x.ok('POST', '/orgs', { name: 'Wanjiru Foods' });
  assert.equal(await status(x, 'GET', '/operator/requests'), 403);
  x.org = boss.org;
  assert.equal(await status(x, 'GET', '/contacts'), 403, 'and sees nobody else’s books');
});
test('someone with an account is let in without a link, and a decline lets nobody in', async () => {
  const rows = await waiting();
  assert.deepEqual(await boss.ok('POST', `/operator/requests/${rows.find((r) => r.email === 'owner@test.local').id}/approve`), {
    already: true,
  });
  await new Session().ok('POST', '/requests', ask({ email: 'no@test.local' }));
  const no = (await waiting()).find((r) => r.email === 'no@test.local').id;
  assert.equal(await status(boss, 'POST', `/operator/requests/${no}/done`), 400, 'a request needs a yes or a no');
  await boss.ok('POST', `/operator/requests/${no}/decline`);
  assert.equal(await status(boss, 'POST', `/operator/requests/${no}/approve`), 400);
  const m = (await waiting()).find((r) => r.kind === 'message').id;
  assert.equal(await status(boss, 'POST', `/operator/requests/${m}/approve`), 400, 'a message is not a request');
  await boss.ok('POST', `/operator/requests/${m}/done`);
  const done = await boss.ok('GET', '/operator/requests?state=done&size=2');
  assert.deepEqual([done.rows.length, done.total, done.pages], [2, 5, 3]);
  await boss.ok('DELETE', `/operator/requests/${m}`);
  assert.equal((await boss.ok('GET', '/operator/requests?state=done')).total, 4);
});
test('the database itself guards requests, whatever the app says', async () => {
  const id = async (e: string) => (await run.appDb.query('SELECT id FROM users WHERE email = $1', [e])).rows[0].id,
    chief = await id('boss@test.local'),
    other = await id('owner@test.local'),
    count = async (set: Record<string, string>) => (await as(set, 'SELECT 1 FROM requests')).rowCount;
  assert.equal(await count({}), 0);
  assert.equal(await count({ role: 'operator' }), 0, 'the role alone is not enough');
  assert.equal(await count({ role: 'operator', user_id: other }), 0, 'nor with someone who is not an operator');
  assert.equal(await count({ role: 'owner', user_id: chief }), 0, 'nor an operator who acts as an owner');
  assert.ok((await count({ role: 'operator', user_id: chief }))! > 0);
  assert.equal((await as({ role: 'operator', user_id: other }, 'DELETE FROM requests')).rowCount, 0);
  await assert.rejects(
    as({}, `INSERT INTO requests (kind, name, email, status, handled_at) VALUES ('access','x','x@x.x','approved',now())`),
    /row-level security/,
  );
  await assert.rejects(as({ role: 'operator', user_id: chief }, `UPDATE requests SET email = 'me@x.x'`), /permission denied/);
});
test('every list takes a page size', async () => {
  for (let i = 0; i < 12; i++) await owner.ok('POST', '/contacts', { kind: 'customer', name: `C${i}` });
  for (const p of ['/journal?', '/expenses?', '/payments?kind=received&', '/documents?kind=invoice&', '/orgs/current/activity?']) {
    const r = await owner.ok('GET', `${p}size=3`);
    assert.ok(r.rows.length <= 3 && r.pages === Math.max(1, Math.ceil(r.total / 3)), p);
    assert.equal(await status(owner, 'GET', `${p}size=0`), 400, p);
  }
  assert.equal(await status(owner, 'GET', '/journal?size=5000'), 400);
});
