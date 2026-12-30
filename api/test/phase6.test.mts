import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { require, Session, setup, startTestApp, join } from './helper.mts';
process.env.APP_SECRET = 'x'.repeat(40);
const totp = require('../dist/common/totp.js'),
  access = require('../dist/common/access.js');

const owner = new Session(),
  acc: Record<string, string> = {},
  uploads: any[] = [],
  destroyed: string[] = [];
let run: any,
  cloud: any,
  refuse = 0,
  customer = '',
  supplier = '',
  invoice = '',
  bill = '',
  runId = '';
/** A real 2 by 2 PNG. */
const png = (() => {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (t: string, d: Buffer) => {
    const body = Buffer.concat([Buffer.from(t), d]),
      out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(d.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(2, 0);
  head.writeUInt32BE(2, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
})();
const person = async (name: string, role: object) => {
  const p = new Session();
  await p.ok('POST', '/auth/register', { name, email: `${name}@test.local`, password: 'a-long-password' });
  await join(owner, p, `${name}@test.local`, role);
  return p;
};
const status = async (p: Session, method: string, path: string, body?: unknown) => (await p.call(method, path, body)).status;

before(async () => {
  cloud = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', async () => {
      if (req.method === 'GET') {
        res.setHeader('content-type', 'image/png');
        return res.end(png);
      }
      const form: any = await new Response(Buffer.concat(parts), { headers: { 'content-type': req.headers['content-type']! } }).formData();
      if (refuse) {
        res.statusCode = refuse;
        return res.end(JSON.stringify({ error: { message: 'Invalid Signature' } }));
      }
      const f = Object.fromEntries([...form.entries()].filter(([k]) => !['file', 'api_key', 'signature'].includes(k)));
      const expected = createHash('sha1')
        .update(
          Object.keys(f)
            .sort()
            .map((k) => `${k}=${f[k]}`)
            .join('&') + 's3cret',
        )
        .digest('hex');
      if (form.get('signature') !== expected || form.get('api_key') !== '123') {
        res.statusCode = 401;
        return res.end('{}');
      }
      if (req.url!.endsWith('/destroy')) {
        destroyed.push(String(form.get('public_id')));
        return res.end('{"result":"ok"}');
      }
      uploads.push({ url: req.url, id: form.get('public_id'), size: (form.get('file') as File).size, all: [...form.values()].map(String) });
      res.end(JSON.stringify({ public_id: form.get('public_id'), version: 1700000000 + uploads.length }));
    });
  });
  await new Promise<void>((ok) => cloud.listen(0, '127.0.0.1', ok));
  process.env.CLOUDINARY_API = process.env.CLOUDINARY_CDN = `http://127.0.0.1:${cloud.address().port}`;
  run = await startTestApp();
  await setup(owner, 'boss');
  for (const a of await owner.ok('GET', '/accounts')) acc[a.code] = a.id;
  customer = (await owner.ok('POST', '/contacts', { kind: 'customer', name: 'Cust' })).id;
  supplier = (await owner.ok('POST', '/contacts', { kind: 'supplier', name: 'Supp' })).id;
  const doc = async (kind: string, contactId: string, account: string) => {
    const d = await owner.ok('POST', '/documents', {
      kind,
      contactId,
      issueDate: '2026-03-01',
      dueDate: '2026-03-01',
      lines: [{ description: 'x', quantity: '1', unitPrice: '100', accountId: account, taxRateId: null }],
    });
    await owner.ok('POST', `/documents/${d.id}/post`);
    return d.id;
  };
  const cost = (await owner.ok('GET', '/accounts')).find((a: any) => a.type === 'expense' && !a.system_key).id;
  invoice = await doc('invoice', customer, acc['4000']);
  bill = await doc('bill', supplier, cost);
  await owner.ok('POST', '/payroll/employees', {
    staffNo: '1',
    name: 'Worker',
    startDate: '2026-01-01',
    endDate: null,
    basic: '50000',
    insurancePremium: '0',
    payMethod: 'bank',
    personalRelief: true,
    paysNssf: true,
    items: [],
  });
  runId = (await owner.ok('POST', '/payroll/runs', { period: '2026-03', wageAccountId: cost })).id;
});
after(async () => {
  await run?.stop();
  cloud?.close();
});

test('codes match the published test values of the standard', () => {
  const secret = totp.encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [time, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ] as const)
    assert.equal(totp.codeAt(secret, Math.floor(time / 30)), code);
});
test('two-step sign-in: setup, sign-in, no reuse, recovery codes and turning it off', async () => {
  const a = new Session(),
    email = 'mfa@test.local';
  await a.ok('POST', '/auth/register', { name: 'M', email, password: 'a-long-password' });
  const other = new Session();
  await other.ok('POST', '/auth/login', { email, password: 'a-long-password' });
  assert.equal(await status(a, 'POST', '/auth/mfa/start', { password: 'wrong' }), 400);
  const { secret, qr } = await a.ok('POST', '/auth/mfa/start', { password: 'a-long-password' });
  assert.match(qr, /^data:image\/png/);
  assert.equal(
    (await run.appDb.query('SELECT count(*)::int AS n FROM user_mfa')).rows[0].n,
    0,
    'the database hides it without the right person',
  );
  assert.equal(
    'ticket' in (await new Session().ok('POST', '/auth/login', { email, password: 'a-long-password' })),
    false,
    'not on until confirmed',
  );
  assert.equal(
    await status(a, 'POST', '/auth/mfa/confirm', { code: '000000' === totp.codeAt(secret, totp.stepAt()) ? '000001' : '000000' }),
    400,
  );
  const now = totp.stepAt(),
    first = totp.codeAt(secret, now),
    { codes } = await a.ok('POST', '/auth/mfa/confirm', { code: `${first.slice(0, 3)} ${first.slice(3)}` });
  assert.equal(codes.length, 10);
  assert.equal(await status(other, 'GET', '/auth/me'), 401, 'older sessions end');
  assert.equal((await a.ok('GET', '/auth/me')).user.mfa, true);
  const b = new Session(),
    step1 = await b.ok('POST', '/auth/login', { email, password: 'a-long-password' });
  assert.ok(step1.ticket);
  assert.equal(step1.id, undefined);
  assert.equal(await status(b, 'GET', '/auth/me'), 401, 'a password alone is not enough');
  assert.equal(
    await status(b, 'POST', '/auth/login/code', { ticket: step1.ticket, code: first }),
    400,
    'the same code does not work twice',
  );
  assert.equal(await status(b, 'POST', '/auth/login/code', { ticket: step1.ticket, code: totp.codeAt(secret, now + 1) }), 200);
  assert.equal(await status(b, 'GET', '/auth/me'), 200);
  assert.equal(await status(b, 'POST', '/auth/login/code', { ticket: step1.ticket, code: codes[0] }), 400, 'a ticket works once');
  const c = new Session(),
    t2 = (await c.ok('POST', '/auth/login', { email, password: 'a-long-password' })).ticket;
  assert.equal(await status(c, 'POST', '/auth/login/code', { ticket: t2, code: codes[1].toUpperCase() }), 200);
  assert.equal((await c.ok('GET', '/auth/mfa')).codesLeft, 9);
  const t3 = (await c.ok('POST', '/auth/login', { email, password: 'a-long-password' })).ticket;
  assert.equal(await status(c, 'POST', '/auth/login/code', { ticket: t3, code: codes[1] }), 400, 'a recovery code works once');
  assert.equal(await status(b, 'POST', '/auth/mfa/off', { password: 'a-long-password', code: 'nonsense' }), 400);
  assert.equal(await status(b, 'POST', '/auth/mfa/off', { password: 'a-long-password', code: codes[2] }), 200);
  assert.equal('ticket' in (await new Session().ok('POST', '/auth/login', { email, password: 'a-long-password' })), false);
});
test('codes cannot be guessed, even many at once', async () => {
  const a = new Session(),
    email = 'guess@test.local';
  await a.ok('POST', '/auth/register', { name: 'G', email, password: 'a-long-password' });
  const { secret } = await a.ok('POST', '/auth/mfa/start', { password: 'a-long-password' }),
    n = totp.stepAt();
  await a.ok('POST', '/auth/mfa/confirm', { code: totp.codeAt(secret, n) });
  const { Mfa } = require('../dist/auth/mfa.js'),
    mfa = run.app.get(Mfa),
    id = (await a.ok('GET', '/auth/me')).user.id;
  const r = await Promise.allSettled(Array.from({ length: 30 }, () => mfa.check(id, '12345x')));
  assert.equal(r.filter((x: any) => /not right/.test(x.reason?.message)).length, 5);
  assert.equal(r.filter((x: any) => /Too many/.test(x.reason?.message)).length, 25);
  await assert.rejects(mfa.check(id, totp.codeAt(secret, n + 1)), /Too many/);
});
test('a business can require two-step sign-in', async () => {
  const v = await person('strict', { role: 'viewer' });
  assert.equal(await status(owner, 'PUT', '/orgs/current/require-mfa', { on: true }), 400, 'the owner needs it first');
  const { secret } = await owner.ok('POST', '/auth/mfa/start', { password: 'a-long-password' });
  await owner.ok('POST', '/auth/mfa/confirm', { code: totp.codeAt(secret, totp.stepAt()) });
  await owner.ok('PUT', '/orgs/current/require-mfa', { on: true });
  const r = await v.call('GET', '/reports/dashboard?today=2026-12-01');
  assert.equal(r.status, 403);
  assert.match(r.body.message, /two-step/);
  assert.equal(await status(v, 'GET', '/auth/me'), 200);
  const s2 = (await v.ok('POST', '/auth/mfa/start', { password: 'a-long-password' })).secret;
  await v.ok('POST', '/auth/mfa/confirm', { code: totp.codeAt(s2, totp.stepAt()) });
  assert.equal(await status(v, 'GET', '/accounts'), 200);
  assert.equal(await status(owner, 'PUT', '/orgs/current/require-mfa', { on: false }), 400, 'asks for the password');
  await owner.ok('PUT', '/orgs/current/require-mfa', { on: false, password: 'a-long-password' });
});

test('every route says who may use it', () => {
  const { AppModule } = require('../dist/app.module.js'),
    R = Reflect as any,
    open: string[] = [];
  let n = 0;
  for (const c of R.getMetadata('controllers', AppModule))
    for (const name of Object.getOwnPropertyNames(c.prototype)) {
      const f = c.prototype[name];
      if (name === 'constructor' || !R.hasMetadata('path', f)) continue;
      n++;
      if (!['access', 'needs', 'ownerOnly'].some((k) => R.getMetadata(k, f) ?? R.getMetadata(k, c))) open.push(`${c.name}.${name}`);
    }
  assert.ok(n > 120, String(n));
  assert.deepEqual(open, []);
});
test('each ready-made role reaches its own work and nothing else', async () => {
  const pay = {
    kind: 'received',
    contactId: customer,
    date: '2026-04-01',
    accountId: acc['1000'],
    method: 'cash',
    allocations: [{ documentId: invoice, amount: '1' }],
  };
  const reads: [string, string][] = [
    ['invoices', '/documents?kind=invoice'],
    ['bills', '/documents?kind=bill'],
    ['an invoice', `/documents/${invoice}`],
    ['a bill', `/documents/${bill}`],
    ['pdf', `/documents/${invoice}/email`],
    ['customers', '/contacts?kind=customer'],
    ['suppliers', '/contacts?kind=supplier'],
    ['received', '/payments?kind=received'],
    ['made', '/payments?kind=made'],
    ['expenses', '/expenses'],
    ['banking', '/banking'],
    ['payroll', '/payroll/runs'],
    ['taxes', '/taxes/owed?asOf=2026-12-01&vatUpTo=2026-12-01'],
    ['journal', '/journal'],
    ['reports', '/reports/balance-sheet?asOf=2026-12-01'],
    ['activity', '/orgs/current/activity'],
    ['roles', '/roles'],
    ['items', '/items'],
  ];
  const see = async (p: Session) => {
    const out: string[] = [];
    for (const [n, path] of reads) {
      const s = (await fetch(`${run.base}/api${path}`, { headers: { cookie: p.cookie, 'x-org-id': p.org } })).status;
      if (s === 200) out.push(n);
      else assert.equal(s, 403, n);
    }
    return out.join(', ');
  };
  const people = {
    sales: await person('sally', { role: 'sales' }),
    purchases: await person('paul', { role: 'purchases' }),
    payroll: await person('pam', { role: 'payroll' }),
    viewer: await person('vic', { role: 'viewer' }),
    accountant: await person('ann', { role: 'accountant' }),
  };
  assert.equal(await see(people.sales), 'invoices, an invoice, pdf, customers, received, items');
  assert.equal(await see(people.purchases), 'bills, a bill, suppliers, made, expenses, items');
  assert.equal(await see(people.payroll), 'payroll, taxes');
  assert.equal(
    await see(people.viewer),
    reads
      .map((r) => r[0])
      .filter((x) => !['payroll', 'taxes', 'roles'].includes(x))
      .join(', '),
  );
  assert.equal(
    await see(people.accountant),
    reads
      .map((r) => r[0])
      .filter((x) => x !== 'roles')
      .join(', '),
  );
  const { sales, purchases, viewer, payroll } = people;
  assert.equal(await status(sales, 'POST', '/payments', pay), 201);
  assert.equal(await status(purchases, 'POST', '/payments', pay), 403);
  assert.equal(await status(viewer, 'POST', '/payments', pay), 403);
  assert.equal(await status(sales, 'POST', `/documents/${bill}/void`, { date: '2026-04-01' }), 403);
  assert.equal(await status(sales, 'PUT', `/contacts/${supplier}`, { name: 'Hacked' }), 403);
  assert.equal((await owner.ok('GET', '/contacts?kind=supplier'))[0].name, 'Supp');
  const bill2 = {
    kind: 'bill',
    contactId: supplier,
    issueDate: '2026-03-01',
    dueDate: '2026-03-01',
    lines: [{ description: 'x', quantity: '1', unitPrice: '1', accountId: acc['4000'], taxRateId: null }],
  };
  assert.equal(await status(sales, 'POST', '/documents', bill2), 403);
  assert.equal(await status(sales, 'PUT', `/documents/${bill}`, { ...bill2, kind: 'invoice' }), 403);
  for (const p of Object.values(people))
    for (const [m, path, body] of [
      ['PATCH', '/orgs/current', { name: 'x' }],
      ['POST', '/orgs/current/members', { email: 'vic@test.local', role: 'owner' }],
      ['POST', '/roles', { name: 'All', can: { payroll: 'edit' } }],
      ['DELETE', '/orgs/current/logo', undefined],
      ['PUT', '/orgs/current/require-mfa', { on: false }],
    ] as const)
      assert.equal(await status(p, m, path, body), 403);
  assert.equal((await sales.ok('GET', '/accounts'))[0].balance, null, 'names without balances');
  assert.notEqual((await viewer.ok('GET', '/accounts'))[0].balance, null);
  const home = await sales.ok('GET', '/reports/dashboard?today=2026-12-01');
  assert.equal(home.cash, null);
  assert.equal(home.payable, null);
  assert.equal(home.months, null);
  assert.equal(home.todo.draft_bills, null);
  assert.ok(home.receivable.open);
  assert.deepEqual((await sales.ok('GET', '/search?q=supp')).contacts, []);
  assert.equal((await purchases.ok('GET', '/search?q=supp')).contacts.length, 1);
  assert.equal(await status(payroll, 'GET', `/payroll/runs/${runId}`), 200);
});
test('a business can make its own roles, and changes count at once', async () => {
  assert.equal(await status(owner, 'POST', '/roles', { name: 'Empty', can: {} }), 400);
  assert.equal(await status(owner, 'POST', '/roles', { name: 'Owner', can: { sales: 'view' } }), 400);
  assert.equal(await status(owner, 'POST', '/roles', { name: 'X', can: { settings: 'edit' } }), 400);
  const { id } = await owner.ok('POST', '/roles', { name: 'Cashier', can: { banking: 'edit', sales: 'view' } });
  const c = await person('cash', { role: 'custom', roleId: id });
  assert.deepEqual(
    [
      await status(c, 'GET', '/banking'),
      await status(c, 'GET', '/documents?kind=invoice'),
      await status(c, 'POST', `/documents/${invoice}/void`, { date: '2026-04-01' }),
      await status(c, 'GET', '/expenses'),
    ],
    [200, 200, 403, 403],
  );
  const me = (await c.ok('GET', '/auth/me')).orgs[0];
  assert.equal(me.role_name, 'Cashier');
  assert.equal(me.can.banking, 'edit');
  assert.equal(me.can.payroll, 'none');
  await owner.ok('PUT', `/roles/${id}`, { name: 'Cashier', can: { banking: 'view' } });
  assert.equal(await status(c, 'GET', '/documents?kind=invoice'), 403);
  assert.equal(await status(owner, 'DELETE', `/roles/${id}`), 409);
  await owner.ok('POST', '/orgs/current/members', { email: 'cash@test.local', role: 'viewer' });
  assert.equal(await status(owner, 'DELETE', `/roles/${id}`), 204);
  const outsider = new Session();
  await setup(outsider, 'outside');
  const theirs = (await outsider.ok('POST', '/roles', { name: 'Theirs', can: { sales: 'edit' } })).id;
  assert.ok(
    (await owner.call('POST', '/orgs/current/members', { email: 'cash@test.local', role: 'custom', roleId: theirs })).status >= 400,
    "not another business's role",
  );
  assert.equal((await owner.ok('GET', '/roles')).own.length, 0);
});
test('reports kept for one role are not shown to another', async () => {
  const v = new Session();
  await v.ok('POST', '/auth/login', { email: 'vic@test.local', password: 'a-long-password' });
  v.org = owner.org;
  await owner.ok('GET', '/accounts');
  const s = new Session();
  await s.ok('POST', '/auth/login', { email: 'sally@test.local', password: 'a-long-password' });
  s.org = owner.org;
  assert.equal((await s.ok('GET', '/accounts'))[0].balance, null);
  assert.notEqual((await v.ok('GET', '/accounts'))[0].balance, null);
});

test('the database refuses on its own, even if the API forgot to ask', async () => {
  const db = run.appDb,
    as = async (role: string, can: object, sql: string, org = owner.org) => {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.org_id', $1, true), set_config('app.role', $2, true), set_config('app.can', $3, true)`, [
        org,
        role,
        JSON.stringify(can),
      ]);
      try {
        return (await db.query(sql)).rowCount;
      } catch (e: any) {
        return e.code;
      } finally {
        await db.query('ROLLBACK');
      }
    };
  assert.equal(await as('sales', access.ROLES.sales.can, 'SELECT * FROM payslips'), 0);
  assert.equal(await as('payroll', access.ROLES.payroll.can, 'SELECT * FROM payslips'), 1);
  assert.equal(await as('', {}, 'SELECT * FROM employees'), 0);
  assert.equal(await as('custom', { payroll: 'view' }, 'UPDATE employees SET basic = 1'), 0);
  assert.equal(await as('custom', { payroll: 'edit' }, 'UPDATE employees SET basic = basic'), 1);
  assert.equal(
    await as('accountant', access.ROLES.accountant.can, `UPDATE memberships SET role = 'owner'`),
    0,
    'nobody can promote themselves',
  );
  assert.equal(await as('accountant', {}, `UPDATE organizations SET lock_date = NULL`), 0);
  assert.equal(await as('sales', {}, `INSERT INTO roles (org_id, name, can) VALUES ('${owner.org}', 'z', '{}')`), '42501');
  const { Db } = require('../dist/db/db.service.js');
  await assert.rejects(
    run.app.get(Db).run({ orgId: owner.org, role: 'owner', readOnly: true }, (tx: any) => tx.query('UPDATE organizations SET name = name')),
    /read-only/,
  );
});
test('every table that belongs to a business is behind row-level security', async () => {
  const q = async (sql: string) => (await run.appDb.query(sql)).rows.map((r: any) => r.t);
  const tables = await q(
    `SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND NOT a.attisdropped`,
  );
  assert.ok(tables.length >= 30, String(tables.length));
  assert.deepEqual(
    await q(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND (NOT c.relrowsecurity OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive))`,
    ),
    [],
  );
  assert.deepEqual((await run.appDb.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user')).rows[0], {
    rolsuper: false,
    rolbypassrls: false,
  });
  for (const t of tables)
    assert.equal(
      (await run.appDb.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n,
      0,
      `${t} is empty to a connection with no business`,
    );
});

test('uploads are signed the way Cloudinary documents', () => {
  assert.equal(
    require('../dist/common/cloudinary.js').sign(
      { timestamp: '1315060510', public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' },
      'abcd',
    ),
    'bfd09f95f331f558cbd1320e67aa8d488770583e',
  );
});
test('logos: upload, show, print, replace, remove', async () => {
  const send = async (body: Buffer, type = 'image/png', who = owner) => {
    const r = await fetch(`${run.base}/api/orgs/current/logo`, {
      method: 'POST',
      body: new Uint8Array(body),
      headers: { cookie: who.cookie, 'x-org-id': who.org, 'content-type': type },
    });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await send(png)).status, 400, 'says so when Cloudinary is not set up');
  assert.equal((await owner.ok('GET', '/auth/me')).canLogo, false);
  process.env.CLOUDINARY_URL = 'cloudinary://123:s3cret@my-cloud';
  assert.equal((await owner.ok('GET', '/auth/me')).canLogo, true);
  assert.equal((await send(Buffer.from('<svg onload="alert(1)"/>'))).status, 400, 'goes by the contents, not the label');
  assert.equal((await send(Buffer.from('%PDF-1.4'))).status, 400);
  assert.equal(uploads.length, 0);
  const plain = Buffer.from(
    await (
      await fetch(`${run.base}/api/documents/${invoice}/pdf`, { headers: { cookie: owner.cookie, 'x-org-id': owner.org } })
    ).arrayBuffer(),
  );
  const r = await send(png);
  assert.equal(r.status, 201);
  assert.equal(uploads[0].url, '/v1_1/my-cloud/image/upload');
  assert.equal(uploads[0].size, png.length);
  assert.ok(!uploads[0].all.some((v: string) => v.includes('s3cret')), 'the secret is never sent');
  const me = (await owner.ok('GET', '/auth/me')).orgs[0];
  assert.match(me.logo, /\/my-cloud\/image\/upload\/c_limit,h_160,w_480\/v1700000001\/hesabu\/logos\/[0-9a-f]{32}\.png$/);
  assert.equal(me.logo_id, undefined);
  const pdf = async () =>
    Buffer.from(
      await (
        await fetch(`${run.base}/api/documents/${invoice}/pdf`, { headers: { cookie: owner.cookie, 'x-org-id': owner.org } })
      ).arrayBuffer(),
    );
  assert.ok(!plain.includes('/Subtype /Image'));
  assert.ok((await pdf()).includes('/Subtype /Image'), 'the invoice carries the logo');
  await send(png);
  assert.deepEqual(destroyed, [uploads[0].id], 'the old one is deleted');
  refuse = 401;
  const bad = await send(png);
  assert.equal(bad.status, 502);
  assert.match(bad.body.message, /did not accept the key/);
  refuse = 0;
  assert.match((await owner.ok('GET', '/auth/me')).orgs[0].logo, /v1700000002/, 'a failed upload keeps the current logo');
  const cdn = process.env.CLOUDINARY_CDN;
  process.env.CLOUDINARY_CDN = 'http://127.0.0.1:9';
  assert.ok((await pdf()).subarray(0, 5).equals(Buffer.from('%PDF-')), 'a PDF is still made when Cloudinary is down');
  process.env.CLOUDINARY_CDN = cdn;
  assert.equal(await status(owner, 'DELETE', '/orgs/current/logo'), 204);
  assert.equal((await owner.ok('GET', '/auth/me')).orgs[0].logo, null);
  assert.equal(destroyed.length, 2);
});
