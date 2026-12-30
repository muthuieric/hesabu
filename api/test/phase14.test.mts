// Paying by M-Pesa from a customer's link, paying for Hesabu itself, and how many people a plan allows.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';

const boss = new Session(),
  shop = new Session(),
  helper = new Session();
const calls: any[] = [],
  prompts = new Map<string, string>();
let run: any,
  fake: any,
  hook = '',
  admin: any,
  sale = '',
  small = '',
  big = '';
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const last = () => [...prompts.keys()].at(-1)!;
const billing = () => shop.ok('GET', '/billing');
const confirm = (id: string, amount: string, ref: string) =>
  new Session().call('POST', `/hooks/${hook}/confirm`, {
    TransID: id,
    TransAmount: amount,
    BillRefNumber: ref,
    BusinessShortCode: '600100',
    TransTime: '20261201120000',
  });

before(async () => {
  fake = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const body = raw ? JSON.parse(raw) : null,
        send = (o: object, code = 200) => {
          r.writeHead(code, { 'content-type': 'application/json' });
          r.end(JSON.stringify(o));
        };
      if (q.url!.startsWith('/oauth')) return send({ access_token: 't', expires_in: '3599' });
      if (q.url!.includes('processrequest')) {
        calls.push(body);
        hook = body.CallBackURL.match(/hooks\/([\w-]+)/)[1];
        const id = `ws_${prompts.size + 1}`;
        prompts.set(id, '');
        return send({ ResponseCode: '0', CheckoutRequestID: id });
      }
      const c = prompts.get(body?.CheckoutRequestID);
      return c ? send({ ResponseCode: '0', ResultCode: c }) : send({ errorCode: '500.001.1001', errorMessage: 'processing' }, 500);
    });
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  process.env.DARAJA_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.APP_SECRET = 'x'.repeat(40);
  process.env.MPESA_ADDRESSES = '127.0.0.1, 10.0.0.0/8';
  process.env.PUBLIC_URL = 'https://books.example.test';
  run = await startTestApp();
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  await setup(boss, 'boss');
  await setup(helper, 'helper');
  const a = await boss.ok('GET', '/accounts');
  sale = a.find((x: any) => x.code === '4000').id;
  await boss.ok('PUT', '/mpesa/settings', {
    environment: 'production',
    password: 'a-long-password',
    kind: 'paybill',
    shortcode: '600100',
    accountId: a.find((x: any) => x.code === '1000').id,
    consumerKey: 'key',
    consumerSecret: 'secret',
    passkey: 'pass',
  });
  await admin.query(`UPDATE users SET is_operator = (email = 'boss@test.local'), mfa_on = (email = 'boss@test.local')`);
  small = (await boss.ok('POST', '/operator/billing/plans', { name: 'Starter', price: '800', months: 1, maxPeople: 2 })).id;
  big = (await boss.ok('POST', '/operator/billing/plans', { name: 'Starter', price: '8000', months: 12, maxPeople: 2 })).id;
  await boss.ok('PUT', '/operator/billing/settings', {
    password: 'a-long-password',
    isOn: true,
    trialDays: 10,
    graceDays: 0,
    billingOrgId: boss.org,
  });
  await setup(shop, 'shop');
});
after(async () => {
  await admin?.end();
  await run?.stop();
  fake?.close();
});

test('a customer pays an invoice from the link, and it is recorded once Safaricom says so', async () => {
  const c = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa' })).id,
    id = (
      await boss.ok('POST', '/documents', {
        kind: 'invoice',
        contactId: c,
        issueDate: '2026-12-01',
        dueDate: '2026-12-31',
        lines: [{ description: 'Sign', quantity: '1', unitPrice: '1500.75', accountId: sale, taxRateId: null }],
      })
    ).id;
  await boss.ok('POST', `/documents/${id}/post`);
  const t = (await boss.ok('POST', `/documents/${id}/link`)).path.split('#')[1],
    x = new Session();
  assert.equal((await x.ok('GET', `/shared/${t}`)).pay, '1500', 'whole shillings');
  assert.equal(await status(x, 'POST', `/shared/${t}/pay`, { phone: '123' }), 400);
  await x.ok('POST', `/shared/${t}/pay`, { phone: '0712345678', amount: '1' });
  assert.deepEqual([calls.at(-1).Amount, calls.at(-1).PhoneNumber], [1500, '254712345678'], 'the amount is not theirs to choose');
  assert.equal(await status(x, 'POST', `/shared/${t}/pay`, { phone: '0712345678' }), 409, 'one prompt at a time');
  assert.equal((await x.ok('GET', `/shared/${t}`)).asked.status, 'pending');
  prompts.set(last(), '0');
  const req = (await boss.ok('GET', `/documents/${id}`)).requests[0].id;
  await boss.ok('POST', `/mpesa/requests/${req}/check`);
  const d = await x.ok('GET', `/shared/${t}`);
  assert.deepEqual([d.asked.status, d.balance, d.pay], ['paid', '0.75', null]);
});

test('paying for a plan from the page extends once, whichever message comes first', async () => {
  let b = await billing();
  assert.deepEqual([b.state, b.canPay, b.maxPeople, b.people, b.plans.length], ['trial', true, null, 1, 2]);
  const until = b.endsOn;
  assert.equal(await status(boss, 'POST', '/billing/pay', { planId: small, phone: '0712345678' }), 400, 'the operator is not charged');
  const one = (await shop.ok('POST', '/billing/pay', { planId: small, phone: '0712345678' })).id;
  assert.deepEqual([calls.at(-1).Amount, calls.at(-1).AccountReference], [800, b.code]);
  assert.equal((await shop.ok('POST', `/billing/pay/${one}/check`)).status, 'pending');
  assert.equal((await billing()).endsOn, until, 'nothing yet');
  assert.equal(await status(boss, 'POST', `/billing/pay/${one}/check`), 404, 'not anyone else’s to see');
  prompts.set(last(), '0');
  const both = await Promise.all([1, 2, 3].map(() => shop.ok('POST', `/billing/pay/${one}/check`)));
  assert.ok(both.every((r) => r.status === 'paid'));
  b = await billing();
  assert.deepEqual([b.state, b.plan, b.payments.length, b.maxPeople], ['paid', 'Starter', 1, 2]);
  const first = b.endsOn;
  assert.ok(first > until);
  // The paybill now reports the same money with its receipt number.
  assert.equal((await confirm('SAME000001', '800', b.code)).status, 200);
  b = await billing();
  assert.deepEqual([b.endsOn, b.payments.length], [first, 1], 'the same money is not counted twice');
  const got = await admin.query('SELECT trans_id FROM mpesa_receipts WHERE reference = $1', [b.code]);
  assert.deepEqual(got.rows, [{ trans_id: 'SAME000001' }]);
  // The other way round: the paybill message lands before the prompt is checked.
  const two = (await shop.ok('POST', '/billing/pay', { planId: big, phone: '0712345678' })).id;
  prompts.set(last(), '0');
  await confirm('SAME000002', '8000', b.code);
  const second = (await billing()).endsOn;
  await shop.ok('POST', `/billing/pay/${two}/check`);
  b = await billing();
  assert.deepEqual([b.endsOn, b.payments.length, b.planId], [second, 2, big]);
});
test('a cancelled payment says why and extends nothing, and nobody can mark their own as paid', async () => {
  const before = (await billing()).endsOn,
    id = (await shop.ok('POST', '/billing/pay', { planId: small, phone: '0712345678' })).id;
  const db = run.appDb;
  await db.query('BEGIN');
  await db.query(`SELECT set_config('app.org_id', $1, true), set_config('app.role', 'owner', true)`, [shop.org]);
  await assert.rejects(db.query(`UPDATE subscription_prompts SET status = 'paid' WHERE id = $1`, [id]), /row-level security/);
  await db.query('ROLLBACK');
  prompts.set(last(), '1032');
  assert.deepEqual(await shop.ok('POST', `/billing/pay/${id}/check`), { id, status: 'failed', detail: 'The customer cancelled.' });
  const b = await billing();
  assert.deepEqual([b.endsOn, b.prompts[0].status], [before, 'failed']);
});
test('a plan has room for so many people, and a lapsed business can still pay', async () => {
  await join(shop, helper, 'helper@test.local', { role: 'staff' });
  assert.equal(await status(shop, 'POST', '/orgs/current/members', { email: 'third@test.local', role: 'staff' }), 400);
  assert.equal(
    await status(shop, 'POST', '/orgs/current/members', { email: 'helper@test.local', role: 'sales' }),
    201,
    'changing a role is not adding',
  );
  assert.equal(await status(helper, 'POST', '/billing/pay', { planId: small, phone: '0712345678' }), 403, 'only the owner pays');
  assert.equal((await helper.ok('GET', '/billing')).canPay, false);
  const one = (await boss.ok('POST', '/operator/billing/plans', { name: 'Solo', price: '300', months: 1, maxPeople: 1 })).id;
  assert.equal(await status(shop, 'POST', '/billing/pay', { planId: one, phone: '0712345678' }), 400, 'too small for them');
  await admin.query(`UPDATE subscriptions SET ends_on = current_date - 3 WHERE org_id = $1`, [shop.org]);
  assert.equal(await status(shop, 'POST', '/contacts', { kind: 'customer', name: 'x' }), 402);
  const id = (await shop.ok('POST', '/billing/pay', { planId: small, phone: '0712345678' })).id;
  prompts.set(last(), '0');
  await shop.ok('POST', `/billing/pay/${id}/check`);
  assert.equal(await status(shop, 'POST', '/contacts', { kind: 'customer', name: 'x' }), 201);
});
