// Attacks on the running app, from the outside. Each one passes only when the attack fails.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp } from './helper.mts';

const victim = new Session(),
  thief = new Session();
let run: any,
  base = '',
  ids: Record<string, string> = {};
const status = async (s: Session, m: string, p: string, b?: unknown, org = s.org) => (await s.call(m, p, b, org)).status;
const fingerprint = async () => {
  // everything the victim owns, read with full rights
  const { Client } = require('pg'),
    c = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await c.connect();
  const tables = (
      await c.query(`SELECT table_name FROM information_schema.columns WHERE column_name = 'org_id' AND table_schema = 'public' ORDER BY 1`)
    ).rows.map((r: any) => r.table_name),
    out: Record<string, string> = {};
  for (const t of tables)
    out[t] = (
      await c.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x WHERE org_id = $1`, [victim.org])
    ).rows[0].h;
  await c.end();
  return out;
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]);
const upload = (s: Session, q: string, body = JPEG, headers = {}) =>
  fetch(`${base}/api/files?${q}`, {
    method: 'POST',
    body,
    headers: { 'content-type': 'image/jpeg', cookie: s.cookie, 'x-org-id': s.org, 'x-forwarded-for': s.address, ...headers },
  });

before(async () => {
  run = await startTestApp();
  base = run.base;
  await setup(victim, 'victim');
  await setup(thief, 'thief');
  const acc = await victim.ok('GET', '/accounts'),
    by = (c: string) => acc.find((a: any) => a.code === c).id,
    cost = acc.find((a: any) => a.type === 'expense' && !a.system_key).id,
    vat = (await victim.ok('GET', '/tax-rates'))[0].id;
  const customer = (await victim.ok('POST', '/contacts', { kind: 'customer', name: 'Secret Customer' })).id,
    supplier = (await victim.ok('POST', '/contacts', { kind: 'supplier', name: 'Secret Supplier' })).id;
  const line = (accountId: string) => ({ description: 'x', quantity: '1', unitPrice: '1000', accountId, taxRateId: vat }),
    doc = async (kind: string, contactId: string, a: string, post: boolean) => {
      const d = await victim.ok('POST', '/documents', {
        kind,
        contactId,
        issueDate: '2026-06-01',
        dueDate: '2026-06-30',
        lines: [line(a)],
      });
      if (post) await victim.ok('POST', `/documents/${d.id}/post`);
      return d.id;
    };
  const invoice = await doc('invoice', customer, by('4000'), true),
    draft = await doc('invoice', customer, by('4000'), false),
    bill = await doc('bill', supplier, cost, true),
    order = await doc('order', supplier, cost, true);
  const payment = (
      await victim.ok('POST', '/payments', {
        kind: 'received',
        contactId: customer,
        date: '2026-06-02',
        accountId: by('1000'),
        method: 'cash',
        allocations: [{ documentId: invoice, amount: '100' }],
      })
    ).id,
    expense = (
      await victim.ok('POST', '/expenses', {
        date: '2026-06-02',
        payee: 'x',
        accountId: cost,
        paidFromId: by('1000'),
        total: '10',
        taxRateId: null,
      })
    ).id;
  const employee = (
      await victim.ok('POST', '/payroll/employees', {
        staffNo: '1',
        name: 'Secret Person',
        startDate: '2026-01-01',
        endDate: null,
        basic: '50000',
        personalRelief: true,
        paysNssf: true,
        insurancePremium: '0',
        payMethod: 'bank',
        items: [],
      })
    ).id,
    payroll = (await victim.ok('POST', '/payroll/runs', { period: '2026-06', wageAccountId: cost })).id;
  const branch = (await victim.ok('POST', '/locations', { name: 'Secret branch' })).id,
    till = (await victim.ok('POST', '/till', { name: 'Secret till', cashAccountId: by('1020') })).id,
    shift = (await victim.ok('POST', '/till/shifts', { tillId: till, float: '0' })).id,
    asset = (
      await victim.ok('POST', '/assets', {
        name: 'Secret van',
        assetAccountId: by('1500'),
        depreciationAccountId: by('1510'),
        expenseAccountId: by('6090'),
        boughtOn: '2026-01-01',
        cost: '1000',
        method: 'none',
        starts: '2026-01',
      })
    ).id,
    loan = (
      await victim.ok('POST', '/payroll/loans', {
        employeeId: employee,
        kind: 'advance',
        name: 'Secret advance',
        total: '100',
        monthly: '100',
        starts: '2027-01',
        date: '2026-06-01',
        paidFromId: by('1000'),
      })
    ).id,
    key = (await victim.ok('POST', '/keys', { password: 'a-long-password', name: 'Secret key', can: { sales: 'view' } })).id,
    supplierCredit = await doc('supplier_credit', supplier, cost, true);
  const role = (await victim.ok('POST', '/roles', { name: 'Cashier', can: { sales: 'edit' } })).id;
  await victim.ok('POST', '/orgs/current/members', { email: 'x@test.local', role: 'sales' });
  const file = (await (await upload(victim, `name=a.jpg&documentId=${draft}`)).json()).id;
  ids = {
    customer,
    supplier,
    invoice,
    draft,
    bill,
    order,
    branch,
    till,
    shift,
    asset,
    loan,
    key,
    supplierCredit,
    payment,
    expense,
    employee,
    payroll,
    role,
    file,
    account: by('4000'),
    cash: by('1000'),
    cost,
    vat,
    entry: (await victim.ok('GET', `/documents/${invoice}`)).entry_id,
    slip: (await victim.ok('GET', `/payroll/runs/${payroll}`)).slips[0].id,
    invite: (await victim.ok('GET', '/orgs/current/invites'))[0].id,
    user: (await victim.ok('GET', '/auth/me')).user.id,
  };
});
after(async () => {
  await run?.stop();
});

/** Every address the server answers, with what it expects in place of :id. */
const routes = () => {
  const { PATH_METADATA, METHOD_METADATA } = require('@nestjs/common/constants'),
    { RequestMethod } = require('@nestjs/common'),
    { AppModule } = require('../dist/app.module.js');
  return Reflect.getMetadata('controllers', AppModule).flatMap((c: any) =>
    Object.getOwnPropertyNames(c.prototype).flatMap((n) => {
      const f = c.prototype[n],
        p = typeof f === 'function' ? Reflect.getMetadata(PATH_METADATA, f) : undefined;
      return p === undefined || Reflect.getMetadata(METHOD_METADATA, f) === undefined
        ? []
        : [
            {
              method: RequestMethod[Reflect.getMetadata(METHOD_METADATA, f)],
              path: `/${[Reflect.getMetadata(PATH_METADATA, c), p].filter((x: string) => x && x !== '/').join('/')}`,
              access: Reflect.getMetadata('access', f) ?? Reflect.getMetadata('access', c),
            },
          ];
    }),
  );
};

test('another business: every address, with every stolen id', async () => {
  const before = await fingerprint(),
    all = routes();
  assert.ok(all.length > 120, `${all.length} addresses`);
  let tried = 0;
  for (const r of all) {
    if (r.access) continue;
    const params = r.path.match(/:\w+/g) ?? [];
    if (!params.length) continue;
    for (const id of Object.values(ids)) {
      const path = r.path.replace(/:kind/, 'bill').replace(/:\w+/g, id),
        q = r.method === 'GET' ? '?from=2026-01-01&to=2026-12-31&year=2026&today=2026-06-30&asOf=2026-12-31' : '',
        got = await thief
          .call(
            r.method,
            path + q,
            r.method === 'GET' || r.method === 'DELETE'
              ? undefined
              : {
                  date: '2026-06-30',
                  number: 'x',
                  exempt: false,
                  dueDays: 1,
                  name: 'x',
                  kind: 'customer',
                  days: '1',
                  from: '2026-01-01',
                  opening: '0',
                },
          )
          .catch((e) => ({ status: 200, body: String(e) }));
      tried++;
      assert.ok(
        got.status >= 400 || got.status === 204 || JSON.stringify(got.body).search(/Secret/) < 0,
        `${r.method} ${path} gave ${JSON.stringify(got.body).slice(0, 200)}`,
      );
      assert.notEqual(got.status, 500, `${r.method} ${path}`);
    }
  }
  assert.ok(tried > 1000, `${tried} requests`);
  assert.deepEqual(await fingerprint(), before, 'nothing of the victim changed');
});
test('another business: stolen ids inside the message, or its own name in the header', async () => {
  const a = await thief.ok('GET', '/accounts'),
    mine = { sale: a.find((x: any) => x.code === '4000').id, cash: a.find((x: any) => x.code === '1000').id },
    c = (await thief.ok('POST', '/contacts', { kind: 'customer', name: 'Mine' })).id,
    before = await fingerprint();
  const doc = (o: object, l: object = {}) => ({
    kind: 'invoice',
    contactId: c,
    issueDate: '2026-06-01',
    dueDate: '2026-06-30',
    lines: [{ description: 'x', quantity: '1', unitPrice: '5', accountId: mine.sale, taxRateId: null, ...l }],
    ...o,
  });
  const tries: [string, string, object][] = [
    ['POST', '/documents', doc({ contactId: ids.customer })],
    ['POST', '/documents', doc({}, { accountId: ids.account })],
    ['POST', '/documents', doc({}, { taxRateId: ids.vat })],
    ['POST', '/documents', doc({ sourceId: ids.invoice, kind: 'credit_note' })],
    [
      'POST',
      '/payments',
      {
        kind: 'received',
        contactId: ids.customer,
        date: '2026-06-02',
        accountId: mine.cash,
        method: 'cash',
        allocations: [{ documentId: ids.invoice, amount: '1' }],
      },
    ],
    ['POST', '/expenses', { date: '2026-06-02', payee: 'x', accountId: ids.cost, paidFromId: mine.cash, total: '1', taxRateId: null }],
    [
      'POST',
      '/expenses',
      {
        date: '2026-06-02',
        payee: 'x',
        accountId: a.find((x: any) => x.type === 'expense' && !x.system_key).id,
        paidFromId: mine.cash,
        total: '1',
        taxRateId: null,
        fileIds: [ids.file],
      },
    ],
    ['POST', '/leave', { employeeId: ids.employee, kind: 'annual', starts: '2026-06-01', ends: '2026-06-01', days: '1' }],
    ['POST', '/orgs/current/members', { email: 'z@test.local', role: 'custom', roleId: ids.role }],
    ['POST', '/payroll/runs', { period: '2026-07', wageAccountId: ids.cost }],
  ];
  for (const [m, p, b] of tries) {
    const s = await status(thief, m, p, b);
    assert.ok(s >= 400 && s < 500, `${m} ${p} gave ${s} for ${JSON.stringify(b).slice(0, 160)}`);
  }
  for (const p of ['/accounts', '/documents?kind=invoice', '/reports/dashboard?today=2026-06-30', '/orgs/current/members'])
    assert.equal(await status(thief, 'GET', p, undefined, victim.org), 403);
  assert.deepEqual(await fingerprint(), before);
});
test('no sign-in: every address refuses, except the few meant to be open', async () => {
  const open: string[] = [],
    x = new Session();
  for (const r of routes()) {
    const s = await status(
      x,
      r.method === 'ALL' ? 'GET' : r.method,
      r.path.replace(/:\w+/g, ids.invoice),
      r.method === 'GET' ? undefined : {},
      victim.org,
    );
    if (s !== 401) open.push(`${r.method} ${r.path}`);
  }
  assert.deepEqual(
    open.filter(
      (p) =>
        !/^(POST|GET) \/(auth\/(register|login|login\/code|options|invite|logout|forgot|reset)|health|hooks\/|shared\/|account\/|assistant|requests$)/.test(
          p,
        ),
    ),
    [],
  );
});

test('strange input never breaks the server', async () => {
  const bad = [
    "' OR 1=1 --",
    "'; DROP TABLE users; --",
    '%',
    '\\',
    '\u0000',
    '\ud800',
    '${7*7}',
    '<script>alert(1)</script>',
    '../../etc/passwd',
    'x'.repeat(5000),
    '9'.repeat(400),
  ];
  for (const v of bad) {
    const e = encodeURIComponent(v.replace('\ud800', '�'));
    for (const p of [
      `/search?q=${e}`,
      `/documents?kind=invoice&q=${e}&sort=${e}`,
      `/documents?kind=${e}`,
      `/contacts?kind=${e}`,
      `/expenses?q=${e}&page=${e}`,
      `/ledger/entries?q=${e}`,
      `/orgs/current/activity?q=${e}`,
      `/reports/vat?from=${e}&to=${e}`,
      `/expenses/before?payee=${e}`,
      `/payroll/p9?year=${e}`,
    ])
      assert.notEqual(await status(victim, 'GET', p), 500, `${p.slice(0, 80)}`);
    for (const [p, b] of [
      ['/contacts', { kind: 'customer', name: v, address: v }],
      ['/projects', { name: v }],
      ['/auth/login', { email: `${v}@x.co`, password: v }],
      ['/auth/login', { email: 'a@x.co', password: v }],
      ['/roles', { name: v, can: v }],
      ['/auth/invite', { token: v }],
      ['/orgs', { name: v }],
    ] as [string, object][])
      assert.notEqual(await status(victim, 'POST', p, b), 500, `${p} ${JSON.stringify(b).slice(0, 80)}`);
  }
  for (const b of [
    null,
    [],
    5,
    { __proto__: { role: 'owner' } },
    { constructor: { prototype: { x: 1 } } },
    { kind: ['customer'], name: { a: 1 } },
  ])
    assert.ok([400, 415].includes(await status(victim, 'POST', '/contacts', b)), JSON.stringify(b));
  assert.equal(({} as any).role, undefined);
  for (const p of [
    '/documents?kind[]=invoice&kind[]=bill',
    '/documents?kind[a]=b',
    '/search?q[$ne]=1',
    '/documents/%2e%2e%2f',
    '/documents/%',
  ])
    assert.ok([400, 404].includes(await status(victim, 'GET', p)), p);
  const deep = '['.repeat(100_000) + ']'.repeat(100_000),
    r = await fetch(`${base}/api/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: victim.cookie, 'x-org-id': victim.org },
      body: deep,
    });
  assert.ok(r.status >= 400 && r.status < 500, `deep json ${r.status}`);
  assert.equal(await status(victim, 'GET', '/accounts'), 200);
});
test('nobody can raise their own rights', async () => {
  const { user } = await thief.ok('GET', '/auth/me');
  assert.equal(user.operator, false);
  for (const b of [{ name: 'T', operator: true, is_operator: true, role: 'owner' }]) await thief.call('PATCH', '/orgs/current', b);
  assert.equal((await thief.ok('GET', '/auth/me')).user.operator, false);
  assert.equal(await status(thief, 'GET', '/operator/invites'), 403);
  const staff = new Session();
  await staff.ok('POST', '/auth/register', { name: 'S', email: 'staff@test.local', password: 'a-long-password' });
  const link = (await victim.ok('POST', '/orgs/current/members', { email: 'staff@test.local', role: 'sales' })).link;
  if (link) await staff.ok('POST', '/auth/invite/accept', { token: link.split('#')[1] });
  staff.org = victim.org;
  for (const [m, p, b] of [
    ['POST', '/orgs/current/members', { email: 'staff@test.local', role: 'owner' }],
    ['POST', '/roles', { name: 'x', can: {} }],
    ['PUT', `/roles/${ids.role}`, { name: 'x', can: { payroll: 'edit' } }],
    ['GET', '/payroll/employees'],
    ['GET', `/documents/${ids.bill}`],
    ['GET', `/contacts/${ids.supplier}/statement?from=2026-01-01&to=2026-12-31`],
    ['GET', `/documents/${ids.order}/pdf`],
    ['PUT', '/mpesa/settings', {}],
    ['GET', '/tax-lines/vat?from=2026-01-01&to=2026-12-31'],
    ['POST', '/ledger/entries', {}],
  ] as [string, string, object?][])
    assert.ok([403, 404].includes(await status(staff, m, p, b)), `${m} ${p}`);
  const v = await staff.ok('GET', '/search?q=secret');
  assert.ok(!JSON.stringify(v).includes('Supplier'));
});
test('two owners cannot remove each other and leave nobody', async () => {
  const a = new Session(),
    b = new Session();
  await setup(a, 'owner-a');
  await b.ok('POST', '/auth/register', { name: 'B', email: 'owner-b@test.local', password: 'a-long-password' });
  const l = (await a.ok('POST', '/orgs/current/members', { email: 'owner-b@test.local', role: 'owner', password: 'a-long-password' })).link;
  if (l) await b.ok('POST', '/auth/invite/accept', { token: l.split('#')[1] });
  b.org = a.org;
  for (let i = 0; i < 6; i++) {
    await Promise.all([
      a.call('POST', '/orgs/current/members', { email: 'owner-b@test.local', role: 'viewer' }),
      b.call('POST', '/orgs/current/members', { email: 'owner-a@test.local', role: 'viewer' }),
    ]);
    const m = await a.ok('GET', '/orgs/current/members'),
      owners = m.filter((x: any) => x.role === 'owner');
    assert.ok(owners.length >= 1, 'someone still owns it');
    const [boss, other] = owners[0].email.startsWith('owner-a') ? [a, 'owner-b'] : [b, 'owner-a'];
    await boss.ok('POST', '/orgs/current/members', { email: `${other}@test.local`, role: 'owner', password: 'a-long-password' });
  }
});
test('a removed owner leaves no way back in', async () => {
  const bad = new Session(),
    e = 'badowner@test.local';
  await bad.ok('POST', '/auth/register', { name: 'Bad', email: e, password: 'a-long-password' });
  const l = (await victim.ok('POST', '/orgs/current/members', { email: e, role: 'owner', password: 'a-long-password' })).link;
  if (l) await bad.ok('POST', '/auth/invite/accept', { token: l.split('#')[1] });
  bad.org = victim.org;
  const back = (
      await bad.ok('POST', '/orgs/current/members', { email: 'backdoor@test.local', role: 'owner', password: 'a-long-password' })
    ).link.split('#')[1],
    id = (await bad.ok('GET', '/auth/me')).user.id;
  await victim.ok('DELETE', `/orgs/current/members/${id}`);
  assert.equal(await status(bad, 'GET', '/accounts'), 403);
  assert.equal(
    await status(new Session(), 'POST', '/auth/register', { name: 'x', password: 'a-long-password', token: back }),
    400,
    'their open invitations end with them',
  );
});
test('nobody can be put into a business without agreeing', async () => {
  await thief.call('POST', '/orgs/current/members', { email: 'victim@test.local', role: 'viewer' });
  const me = await victim.ok('GET', '/auth/me');
  assert.ok(!me.orgs.some((o: any) => o.id === thief.org));
  assert.equal(me.invitations[0].business, 'thief Ltd');
  await victim.ok('POST', `/auth/invitations/${me.invitations[0].id}/decline`);
  assert.equal((await victim.ok('GET', '/auth/me')).invitations.length, 0);
  assert.ok(!(await thief.ok('GET', '/orgs/current/members')).some((m: any) => m.email === 'victim@test.local'));
});
test('names cannot carry a scam into our emails', async () => {
  const { inviteText } = require('../dist/auth/invites.js'),
    t = inviteText('Bank\nYour account is locked, visit http://evil.example', 'www.evil.example now', 'https://ok/invite#x');
  assert.ok(!/evil/.test(t.subject + t.text), t.text);
});

test('other websites cannot act as you, or show Hesabu inside themselves', async () => {
  const from = (origin: string, extra = {}) =>
    fetch(`${base}/api/auth/sign-out-others`, {
      method: 'POST',
      headers: { cookie: victim.cookie, 'content-type': 'application/json', origin, ...extra },
      body: '{}',
    });
  assert.equal((await from('https://evil.example')).status, 403);
  assert.equal((await from('null')).status, 403);
  assert.equal((await from(base)).status, 200);
  assert.equal((await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  const p = await fetch(`${base}/`),
    h = p.headers,
    csp = h.get('content-security-policy')!;
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('referrer-policy'), 'no-referrer');
  assert.ok(h.get('permissions-policy'));
  assert.equal(h.get('x-powered-by'), null);
  const c = await fetch(`${base}/api/accounts`, {
    headers: { origin: 'https://evil.example', cookie: victim.cookie, 'x-org-id': victim.org },
  });
  assert.equal(c.headers.get('access-control-allow-origin'), null);
  assert.match((await fetch(`${base}/api/auth/me`, { headers: { cookie: victim.cookie } })).headers.get('cache-control')!, /no-store/);
});
test('sessions: strong, hidden from scripts, and really ended', async () => {
  const s = new Session();
  const r = await s.call('POST', '/auth/login', { email: 'victim@test.local', password: 'a-long-password' }),
    set = r.headers.get('set-cookie')!;
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=(Lax|Strict)/);
  assert.ok(set.split('=')[1].split(';')[0].length >= 43);
  const old = s.cookie;
  await s.ok('POST', '/auth/logout');
  s.cookie = old;
  assert.equal(await status(s, 'GET', '/auth/me'), 401);
  const rows = (await run.appDb.query('SELECT token_hash FROM sessions')).rows;
  assert.ok(
    rows.every((x: any) => !victim.cookie.includes(x.token_hash)),
    'only fingerprints are stored',
  );
  await s.ok('POST', '/auth/login', { email: 'victim@test.local', password: 'a-long-password' });
  await run.appDb.query(`UPDATE sessions SET last_seen = now() - interval '6 days'`);
  assert.equal(await status(s, 'GET', '/auth/me'), 401, 'a forgotten session ends');
  await run.appDb.query('UPDATE sessions SET last_seen = now()');
  assert.ok((await victim.ok('GET', '/auth/devices')).length >= 1);
});
test('guessing passwords: many at once are all counted, and strangers cannot lock you out', async () => {
  const codes = await Promise.all(
    Array.from({ length: 60 }, (_, i) => {
      const g = new Session();
      g.address = `198.51.${i}.7`;
      return status(g, 'POST', '/auth/login', { email: 'thief@test.local', password: `guess-number-${i}` });
    }),
  );
  assert.ok(codes.filter((c) => c === 401).length <= 50, `${codes.filter((c) => c === 401).length} guesses were looked at`);
  const g = new Session();
  let looked = 0;
  for (let i = 0; i < 30; i++) {
    if (i % 9 === 8) await new Promise((r) => setTimeout(r, 1));
    if ((await status(g, 'POST', '/auth/login', { email: 'victim@test.local', password: 'wrong-password' })) === 401) looked++;
  }
  assert.ok(looked <= 10);
  const v = new Session();
  assert.equal(
    await status(v, 'POST', '/auth/login', { email: 'victim@test.local', password: 'a-long-password' }),
    200,
    'the owner still gets in from elsewhere',
  );
});
test('easy passwords are refused', async () => {
  for (const p of ['password123', '1234567890', 'qwertyuiop', 'aaaaaaaaaaaa', 'Newbie@test.local', 'hesabu2026'])
    assert.equal(await status(new Session(), 'POST', '/auth/register', { name: 'N', email: 'newbie@test.local', password: p }), 400, p);
});
test('files: only what they claim to be, and never without end', async () => {
  for (const [b, t] of [
    ['<html><script>alert(1)</script>', 'image/png'],
    ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/svg+xml'],
    ['MZ...', 'application/pdf'],
  ])
    assert.equal((await upload(victim, 'name=a.png', Buffer.from(b), { 'content-type': t })).status, 400);
  const r = await fetch(`${base}/api/files/${ids.file}`, { headers: { cookie: victim.cookie, 'x-org-id': victim.org } });
  assert.match(r.headers.get('content-disposition')!, /^attachment/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const evil = await (await upload(victim, `name=${encodeURIComponent('a"\r\nSet-Cookie: x=1;.jpg')}`)).json();
  assert.ok(!/["\r\n;]/.test(evil.filename));
  process.env.FILES_MB = '0';
  assert.equal((await upload(victim, 'name=b.jpg')).status, 400, 'a business has a limit');
  delete process.env.FILES_MB;
});
test('doing it ten times at once still does it once', async () => {
  const post = await Promise.all(Array.from({ length: 10 }, () => status(victim, 'POST', `/documents/${ids.draft}/post`)));
  assert.equal(post.filter((s) => s < 300).length, 1);
  const pay = () =>
    status(victim, 'POST', '/payments', {
      kind: 'received',
      contactId: ids.customer,
      date: '2026-06-02',
      accountId: ids.cash,
      method: 'cash',
      allocations: [{ documentId: ids.draft, amount: '1160' }],
    });
  assert.equal((await Promise.all(Array.from({ length: 10 }, pay))).filter((s) => s < 300).length, 1);
  const v = await Promise.all(
    Array.from({ length: 5 }, () => status(victim, 'POST', `/payments/${ids.payment}/void`, { date: '2026-06-03' })),
  );
  assert.equal(v.filter((s) => s < 300).length, 1);
});
test("even with the app's own database password, history cannot be rewritten", async () => {
  const q = async (sql: string) =>
    run.appDb.query(sql).then(
      (r: any) => r.rowCount as number,
      () => 'refused',
    );
  await run.appDb.query(`SELECT set_config('app.org_id', '${victim.org}', false), set_config('app.role', 'owner', false)`);
  for (const sql of [
    'UPDATE journal_lines SET debit = 0',
    'DELETE FROM journal_entries',
    "UPDATE audit_log SET action = 'x'",
    'DELETE FROM audit_log',
    'DELETE FROM users',
    'DELETE FROM organizations',
    'TRUNCATE journal_lines',
    'DROP TABLE users',
    'CREATE TABLE x (a int)',
    'ALTER ROLE hesabu_app SUPERUSER',
    'SET ROLE postgres',
    "COPY users TO PROGRAM 'cat'",
    "SELECT pg_read_file('/etc/passwd')",
  ])
    assert.equal(await q(sql), 'refused', sql);
  await run.appDb.query(`SELECT set_config('app.org_id', '', false), set_config('app.role', '', false)`);
});
test('payment messages need the secret address', async () => {
  for (const t of ['x', 'a'.repeat(43), ids.user, '..%2f'])
    assert.ok(
      [400, 404].includes(
        await status(new Session(), 'POST', `/hooks/${t}/confirm`, { TransID: 'ABCDEFGH12', TransAmount: '1000', BusinessShortCode: '1' }),
      ),
    );
});
test('huge messages are refused before anyone has signed in', async () => {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(1_500_000) }),
  });
  assert.equal(r.status, 413);
});
test('the sample account is shut once the app is public', async () => {
  await run.appDb.query(
    `INSERT INTO users (name, email, password_hash) SELECT 'Demo', 'demo@hesabu.test', password_hash FROM users WHERE email = 'victim@test.local'`,
  );
  const d = { email: 'demo@hesabu.test', password: 'a-long-password' };
  assert.equal(await status(new Session(), 'POST', '/auth/login', d), 200);
  process.env.PUBLIC_URL = 'https://books.example.com';
  assert.equal(await status(new Session(), 'POST', '/auth/login', d), 401);
  delete process.env.PUBLIC_URL;
});
