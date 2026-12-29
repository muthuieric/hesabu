// What people are told when something they typed is wrong, and lists that reach all the way back.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp } from './helper.mts';

const boss = new Session(),
  other = new Session();
let run: any,
  admin: any,
  accounts: any[] = [];
before(async () => {
  run = await startTestApp();
  await setup(boss, 'boss');
  await setup(other, 'other');
  accounts = await boss.ok('GET', '/accounts');
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
});
after(async () => {
  await admin?.end();
  await run?.stop();
});
const bad = async (path: string, body: unknown, method = 'POST') => {
  const r = await boss.call(method, path, body);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  return r.body;
};

test('each wrong field is named in words, all at once', async () => {
  const r = await bad('/documents', {
    kind: 'invoice',
    contactId: 'nobody',
    issueDate: '2026-02-31',
    dueDate: '2026-12-31',
    lines: [
      { description: 'Fine', quantity: '1', unitPrice: '100', accountId: accounts[0].id, taxRateId: null },
      { description: '', quantity: '1', unitPrice: 'ten', accountId: accounts[0].id, taxRateId: null },
    ],
  });
  const by = Object.fromEntries(r.errors.map((e: any) => [e.field, e.message]));
  assert.equal(by.contactId, 'Choose one from the list');
  assert.equal(by.issueDate, 'That date does not exist');
  assert.equal(by['lines.1.description'], 'This is required');
  assert.ok(by['lines.1.unitPrice'] && !by['lines.0.unitPrice']);
  assert.match(r.message, /^Contact: Choose one from the list$/m);
  assert.match(r.message, /^Line 2, unit price: /m);
  assert.doesNotMatch(r.message, /Invalid|expected|uuid|undefined/i, 'nothing a programmer would say');
  assert.deepEqual((await bad('/contacts', { kind: 'customer' })).errors, [{ field: 'name', message: 'This is required' }]);
  assert.match((await bad('/contacts', { kind: 'customer', name: 'A', email: 'nope' })).message, /^Email: /);
});

test('PINs and phone numbers are checked, tidied, and may be left empty', async () => {
  const add = (o: object) => ({ kind: 'customer', name: 'Ziwa', ...o });
  assert.match((await bad('/contacts', add({ taxPin: 'P12345' }))).message, /looks like A123456789B/);
  for (const phone of ['12', 'call me', '0712<script>']) assert.match((await bad('/contacts', add({ phone }))).message, /^Phone: /);
  await boss.ok('POST', '/contacts', add({ taxPin: ' p051234567a ', phone: '+254 712 345-678' }));
  await boss.ok('POST', '/contacts', add({ name: 'Plain', taxPin: '', phone: null }));
  const all = await boss.ok('GET', '/contacts?kind=customer');
  assert.deepEqual(
    [all.find((c: any) => c.name === 'Ziwa').tax_pin, all.find((c: any) => c.name === 'Plain').phone],
    ['P051234567A', null],
  );
});

test('every recorded M-Pesa and card payment can be reached, found and sorted', async () => {
  const who = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Baraka' })).id,
    bank = accounts.find((a) => a.code === '1010').id,
    sale = accounts.find((a) => a.code === '4000').id;
  const id = (
    await boss.ok('POST', '/documents', {
      kind: 'invoice',
      contactId: who,
      issueDate: '2026-01-01',
      dueDate: '2026-12-31',
      lines: [{ description: 'Desks', quantity: '1', unitPrice: '100000', accountId: sale, taxRateId: null }],
    })
  ).id;
  await boss.ok('POST', `/documents/${id}/post`);
  const p = await boss.ok('POST', '/payments', {
    kind: 'received',
    contactId: who,
    date: '2026-06-01',
    accountId: bank,
    method: 'mpesa',
    allocations: [{ documentId: id, amount: '500' }],
  });
  await admin.query(
    `INSERT INTO mpesa_receipts (org_id, trans_id, received_on, amount, reference, payer, payment_id)
     SELECT $1, 'TX' || lpad(n::text, 8, '0'), date '2026-01-01' + n, n * 10, 'INV', 'JANE', $2 FROM generate_series(1, 63) n`,
    [boss.org, p.id],
  );
  const get = (q: string, s = boss) => s.ok('GET', `/mpesa/recorded?${q}`);
  const first = await get('size=25'),
    last = await get('size=25&page=3');
  assert.deepEqual([first.total, first.pages, first.rows.length, last.rows.length], [63, 3, 25, 13]);
  assert.equal(first.rows[0].trans_id, 'TX00000063');
  assert.equal((await get('sort=amount&dir=asc')).rows[0].amount, '10.00');
  assert.deepEqual(
    (await get('q=TX00000007')).rows.map((r: any) => r.amount),
    ['70.00'],
  );
  assert.equal((await get('from=2026-01-05&to=2026-01-08')).total, 4);
  assert.equal((await get('sort=1;drop table x')).total, 63, 'an unknown column is ignored');
  assert.equal((await get('', other)).total, 0, 'only your own');
  assert.equal((await boss.call('GET', '/mpesa/recorded?size=5000')).status, 400);
  assert.equal((await boss.call('GET', '/mpesa/recorded?from=yesterday')).status, 400);
  assert.equal((await boss.ok('GET', '/cards/recorded?show=test&sort=fee&dir=desc&q=a')).total, 0);
});

test('a fault gives a reference and nothing about the inside', async () => {
  await admin.query('ALTER TABLE approval_requests RENAME TO approval_requests_away');
  try {
    const r = await boss.call('GET', '/approvals');
    assert.equal(r.status, 500);
    assert.match(r.body.reference, /^[0-9A-F]{8}$/);
    assert.ok(r.body.message.includes(r.body.reference));
    assert.doesNotMatch(JSON.stringify(r.body), /approval_requests|relation|select/i);
  } finally {
    await admin.query('ALTER TABLE approval_requests_away RENAME TO approval_requests');
  }
});
