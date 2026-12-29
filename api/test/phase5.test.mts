import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp } from './helper.mts';
const { SMTPServer } = require('smtp-server');

const s = new Session(),
  other = new Session(),
  acc: Record<string, string> = {},
  mail: string[] = [];
let run: any,
  smtp: any,
  ada = '',
  zed = '';
const line = (amount: string) => ({ description: 'Work', quantity: '1', unitPrice: amount, accountId: acc['4000'], taxRateId: null });
const invoice = async (contactId: string, date: string, amount: string, post = true, over: object = {}) => {
  const d = await s.ok('POST', '/documents', {
    kind: 'invoice',
    contactId,
    issueDate: date,
    dueDate: date,
    lines: [line(amount)],
    ...over,
  });
  return post ? s.ok('POST', `/documents/${d.id}/post`) : d;
};
const list = (q: string) => s.ok('GET', `/documents?kind=invoice&today=2026-12-31&${q}`);
const totals = async (q: string) => (await list(q)).rows.map((r: any) => Number(r.total));

before(async () => {
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData(st: any, _: any, done: () => void) {
      let t = '';
      st.on('data', (c: Buffer) => {
        t += c;
      });
      st.on('end', () => {
        mail.push(t.replace(/=\r?\n/g, '').replace(/=3D/g, '='));
        done();
      });
    },
  });
  await new Promise<void>((ok) => smtp.listen(0, '127.0.0.1', ok));
  run = await startTestApp();
  await setup(s, 'lists');
  await setup(other, 'elsewhere');
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  ada = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Ada' })).id;
  zed = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'zed 100%' })).id;
  await invoice(ada, '2026-03-01', '900');
  await invoice(zed, '2026-01-01', '1500', true, { reference: 'PO-77' });
  await invoice(ada, '2026-02-01', '20', true, { currency: 'USD', fxRate: '130' });
  await invoice(zed, '2026-04-01', '5', false);
});
after(async () => {
  await run?.stop();
  smtp?.close();
});

test('documents sort by any column, in both directions', async () => {
  assert.deepEqual(await totals(''), [5, 900, 20, 1500]);
  assert.deepEqual(await totals('sort=date&dir=asc'), [1500, 20, 900, 5]);
  assert.deepEqual(
    await totals('sort=total&dir=desc'),
    [20, 1500, 900, 5],
    'foreign invoices are compared at their value in your currency',
  );
  assert.deepEqual(
    (await list('sort=contact&dir=asc')).rows.map((r: any) => r.contact),
    ['Ada', 'Ada', 'zed 100%', 'zed 100%'],
  );
  assert.equal((await list('sort=number&dir=desc')).rows[3].number, null, 'drafts have no number, so they come last');
});
test('filters work together, and the count matches', async () => {
  assert.deepEqual(await totals('q=ada&sort=total&dir=asc'), [900, 20]);
  assert.deepEqual(await totals('q=po-77'), [1500]);
  assert.deepEqual(await totals('q=1,500'), [1500]);
  assert.deepEqual(await totals('from=2026-02-01&to=2026-03-01'), [900, 20]);
  assert.deepEqual(await totals('q=zed&status=draft'), [5]);
  const r = await list('q=zed&status=open');
  assert.equal(r.total, 1);
  assert.equal(r.rows.length, 1);
  assert.equal((await list('q=%25')).total, 2, 'a percent sign is just a character');
  assert.equal((await list('q=_')).total, 0);
});
test('sorting cannot be used to run SQL', async () => {
  for (const x of ['total;DROP TABLE users', '(SELECT 1)', 'constructor', '__proto__'])
    assert.deepEqual(await totals(`sort=${encodeURIComponent(x.slice(0, 20))}`), [5, 900, 20, 1500]);
  assert.equal((await s.call('GET', '/documents?kind=invoice&dir=sideways')).status, 400);
  assert.equal((await list(`q=${encodeURIComponent("' OR 1=1 --")}`)).total, 0);
});
test('payments, expenses, journal, bank lines and activity can be searched and sorted', async () => {
  for (const [payee, total, date] of [
    ['Shell', '300', '2026-05-02'],
    ['airtel', '50', '2026-05-09'],
    ['Shell', '700', '2026-06-01'],
  ])
    await s.ok('POST', '/expenses', {
      date,
      payee,
      accountId: (await s.ok('GET', '/accounts')).find((a: any) => a.type === 'expense' && !a.system_key).id,
      paidFromId: acc['1000'],
      total,
      taxRateId: null,
    });
  const e = async (q: string) => (await s.ok('GET', `/expenses?${q}`)).rows.map((r: any) => Number(r.total));
  assert.deepEqual(await e('q=shell&sort=total&dir=asc'), [300, 700]);
  assert.deepEqual(await e('sort=payee&dir=asc'), [50, 700, 300]);
  assert.deepEqual(await e('to=2026-05-31&sort=date&dir=asc'), [300, 50]);
  const inv = (await list('q=po-77')).rows[0];
  await s.ok('POST', '/payments', {
    kind: 'received',
    contactId: zed,
    date: '2026-06-01',
    accountId: acc['1000'],
    method: 'mpesa',
    reference: 'SFX9',
    allocations: [{ documentId: inv.id, amount: '400' }],
  });
  const p = async (q: string) => (await s.ok('GET', `/payments?kind=received&${q}`)).total;
  assert.equal(await p(`q=${inv.number}`), 1);
  assert.equal(await p('q=sfx9&method=mpesa&sort=account'), 1);
  assert.equal(await p('method=cash'), 0);
  assert.equal((await s.call('GET', '/payments?kind=nope')).status, 400);
  const j = await s.ok('GET', '/journal?source=expense&sort=total&dir=desc');
  assert.deepEqual(
    j.rows.map((r: any) => Number(r.total)),
    [700, 300, 50],
  );
  assert.equal((await s.ok('GET', '/journal?q=700')).total, 1);
  await s.ok('POST', `/banking/${acc['1000']}/import`, {
    filename: 'a.csv',
    rows: [
      { date: '2026-06-01', description: 'Rent', amount: '-90.00', reference: null },
      { date: '2026-06-02', description: 'Ada paid', amount: '40.00', reference: null },
    ],
  });
  const b = async (q: string) =>
    (await s.ok('GET', `/banking/${acc['1000']}/lines?status=unmatched&${q}`)).rows.map((r: any) => r.description);
  assert.deepEqual(await b('sort=amount&dir=desc'), ['Ada paid', 'Rent']);
  assert.deepEqual(await b('side=out'), ['Rent']);
  assert.deepEqual(await b('q=90'), ['Rent']);
  const a = await s.ok('GET', '/orgs/current/activity?q=lists');
  assert.ok(a.total > 5 && a.rows.length === Math.min(50, a.total));
});

test('reports are kept until something changes, and never cross businesses', async () => {
  const path = '/reports/profit-and-loss?from=2026-01-01&to=2026-12-31',
    get = async (who = s) => {
      const r = await who.call('GET', path);
      return [r.headers.get('x-cache'), r.body];
    };
  const [, first] = await get(),
    [again, same] = await get();
  assert.equal(again, 'hit');
  assert.deepEqual(same, first);
  const [o, empty] = await get(other);
  assert.equal(o, 'miss');
  assert.notDeepEqual(empty, first);
  const d = await invoice(ada, '2026-07-01', '1000', false);
  assert.equal((await get())[0], 'miss', 'even a draft counts as a change');
  await get();
  await s.ok('POST', `/documents/${d.id}/post`);
  const [state, after] = await get();
  assert.equal(state, 'miss');
  assert.equal(Number(after.net ?? after.netProfit ?? after.profit) - Number(first.net ?? first.netProfit ?? first.profit), 1000);
  assert.equal((await get(other))[0], 'hit', 'another business keeps its own');
  assert.equal((await s.call('POST', '/documents', { nonsense: 1 })).status, 400);
  assert.equal((await get())[0], 'hit', 'a refused change changes nothing');
  const out = new Session();
  out.org = s.org;
  assert.equal((await out.call('GET', path)).status, 401, 'access is checked before the kept answer');
  out.cookie = other.cookie;
  assert.equal((await out.call('GET', path)).status, 403);
});
test('a write while a report is being added up does not leave an old answer behind', async () => {
  const path = '/reports/trial-balance?asOf=2026-12-31';
  for (let i = 0; i < 12; i++) {
    const d = await invoice(ada, '2026-08-01', '1', false);
    await Promise.all([s.ok('GET', path), s.ok('POST', `/documents/${d.id}/post`), s.ok('GET', path)]);
    const kept = await s.ok('GET', path);
    process.env.CACHE_SECONDS = '0';
    const fresh = await s.ok('GET', path);
    delete process.env.CACHE_SECONDS;
    assert.deepEqual(kept, fresh);
  }
});
test('answers are compressed and never stored by the browser', async () => {
  const r = await fetch(`${run.base}/api/accounts`, { headers: { cookie: s.cookie, 'x-org-id': s.org, 'accept-encoding': 'gzip' } });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('limits apply per person, and say when to try again', async () => {
  process.env.RATE_CHANGES = '0';
  const r = await other.call('POST', '/contacts', { kind: 'customer', name: 'One' });
  process.env.RATE_CHANGES = '100000';
  if (r.status !== 429) {
    process.env.RATE_CHANGES = '1';
    const again = await other.call('POST', '/contacts', { kind: 'customer', name: 'Two' });
    process.env.RATE_CHANGES = '100000';
    assert.equal(again.status, 429);
    assert.ok(Number(again.headers.get('retry-after')) > 0);
    assert.match(again.body.message, /Try again in \d+ seconds/);
  }
  process.env.RATE_CHANGES = '1';
  assert.equal((await other.call('GET', '/contacts?kind=customer')).status, 200, 'reading still works');
  process.env.RATE_CHANGES = '100000';
  assert.equal((await s.call('POST', '/contacts', { kind: 'customer', name: 'Fine' })).status, 201, 'other people are not affected');
});
const register = async (name: string) => {
  const x = new Session();
  await x.ok('POST', '/auth/register', { name, email: `${name}@test.local`, password: 'first-password' });
  return x;
};
test('forgotten password: a link that works once, and signs every device out', async () => {
  const a = await register('forgetful');
  assert.equal((await a.call('POST', '/auth/forgot', { email: 'forgetful@test.local' })).status, 400, 'says so when email is off');
  process.env.SMTP_URL = `smtp://127.0.0.1:${smtp.server.address().port}`;
  process.env.MAIL_FROM = 'books@test.local';
  process.env.PUBLIC_URL = 'https://books.test';
  const known = await a.call('POST', '/auth/forgot', { email: 'Forgetful@test.local' }),
    unknown = await a.call('POST', '/auth/forgot', { email: 'nobody@test.local' });
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body], 'does not reveal who has an account');
  for (let i = 0; i < 40 && !mail.length; i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.equal(mail.length, 1);
  const token = /https:\/\/books\.test\/reset#([\w-]{43})/.exec(mail[0])![1];
  assert.equal(
    (await run.appDb.query('SELECT 1 FROM password_resets WHERE token_hash = $1', [token])).rowCount,
    0,
    'only a hash is stored',
  );
  assert.equal((await a.call('POST', '/auth/reset', { token, password: 'short' })).status, 400);
  assert.equal((await a.call('POST', '/auth/reset', { token, password: 'second-password' })).status, 200);
  assert.equal((await a.call('GET', '/auth/me')).status, 401);
  assert.equal((await a.call('POST', '/auth/reset', { token, password: 'third-password' })).status, 400);
  assert.equal((await a.call('POST', '/auth/login', { email: 'forgetful@test.local', password: 'second-password' })).status, 200);
  const old = await require('../dist/auth/auth.js').newResetToken({ pool: run.appDb }, (await a.ok('GET', '/auth/me')).user.id);
  await run.appDb.query('DELETE FROM password_resets');
  assert.equal((await a.call('POST', '/auth/reset', { token: old, password: 'third-password' })).status, 400);
});
test('changing a password needs the current one and signs out other devices', async () => {
  const a = await register('changer'),
    phone = new Session();
  await phone.ok('POST', '/auth/login', { email: 'changer@test.local', password: 'first-password' });
  assert.equal((await a.call('POST', '/auth/password', { current: 'wrong', password: 'second-password' })).status, 400);
  assert.equal((await phone.call('GET', '/auth/me')).status, 200);
  assert.equal((await a.ok('POST', '/auth/password', { current: 'first-password', password: 'second-password' })).ended, 1);
  assert.equal((await phone.call('GET', '/auth/me')).status, 401);
  assert.equal((await a.call('GET', '/auth/me')).status, 200);
});
test('guessing a password is stopped, even with the right one at the end', async () => {
  await register('target');
  const { Limits } = require('../dist/common/limits.js'),
    limits = run.app.get(Limits);
  const x = new Session(),
    here = `login:target@test.local:${x.address}`;
  for (let i = 0; i < 9; i++) limits.add(here, 900);
  assert.equal((await x.call('POST', '/auth/login', { email: 'target@test.local', password: 'guess' })).status, 401);
  const r = await x.call('POST', '/auth/login', { email: 'target@test.local', password: 'first-password' });
  assert.equal(r.status, 429);
  assert.match(r.body.message, /Try again in 15 minutes/);
  limits.clear(here);
  assert.equal((await x.call('POST', '/auth/login', { email: 'target@test.local', password: 'first-password' })).status, 200);
});
