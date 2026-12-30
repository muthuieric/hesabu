// Keeping payments safe: forged messages, test money, and changes to where money goes.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PASSWORD, require, Session, setup, startTestApp } from './helper.mts';
import { calls, lastPrompt, LIVE, opened, payCard, prompts, startStandIns } from './standins.mts';
const { SMTPServer } = require('smtp-server');

const boss = new Session(),
  shop = new Session(),
  safaricom = new Session(),
  stranger = new Session();
stranger.address = '203.0.113.9';
const mails: string[] = [];
let run: any,
  fake: any,
  smtp: any,
  admin: any,
  acc: any[] = [],
  who = '',
  hook = '',
  today = '',
  plan = '';
const account = (code: string) => acc.find((a) => a.code === code).id;
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const mpesa = (o: object = {}) => ({
  environment: 'production',
  kind: 'paybill',
  shortcode: '600100',
  accountId: account('1010'),
  consumerKey: 'key',
  consumerSecret: 'secret',
  passkey: 'pass',
  password: PASSWORD,
  ...o,
});
const money = (id: string, amount: string, ref: string, o: object = {}) => ({
  TransID: id,
  TransAmount: amount,
  BillRefNumber: ref,
  BusinessShortCode: '600100',
  TransTime: `${today.replaceAll('-', '')}101010`,
  ...o,
});
const confirm = (s: Session, b: object) => status(s, 'POST', `/hooks/${hook}/confirm`, b);
const receipt = async (id: string) => (await admin.query('SELECT * FROM mpesa_receipts WHERE trans_id = $1', [id])).rows[0];
const waiting = async () => (await boss.ok('GET', '/mpesa/receipts')).waiting.map((x: any) => x.trans_id);
async function invoice(price: string) {
  const { id } = await boss.ok('POST', '/documents', {
    kind: 'invoice',
    contactId: who,
    issueDate: '2026-12-01',
    dueDate: '2026-12-31',
    lines: [{ description: 'Sign', quantity: '1', unitPrice: price, accountId: account('4000'), taxRateId: null }],
  });
  await boss.ok('POST', `/documents/${id}/post`);
  return { id, number: (await boss.ok('GET', `/documents/${id}`)).number as string };
}
const balance = async (id: string) => (await boss.ok('GET', `/documents/${id}`)).balance;
const mailed = async (n: number) => {
  for (let i = 0; i < 100 && mails.length < n; i++) await new Promise((ok) => setTimeout(ok, 50));
  return mails.length;
};

before(async () => {
  fake = await startStandIns();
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
  run = await startTestApp();
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  today = require('../dist/common/jobs.js').todayHere();
  await setup(boss, 'boss');
  acc = await boss.ok('GET', '/accounts');
  who = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa' })).id;
  await boss.ok('PUT', '/mpesa/settings', mpesa());
  await boss.ok('POST', '/mpesa/requests', { documentId: (await invoice('10')).id, amount: '10', phone: '0712345678' });
  hook = calls.at(-1).CallBackURL.match(/hooks\/([\w-]+)/)[1];
  await admin.query(`UPDATE users SET is_operator = true, mfa_on = true`);
  plan = (await boss.ok('POST', '/operator/billing/plans', { name: 'Starter', price: '800', months: 1 })).id;
  await boss.ok('PUT', '/operator/billing/settings', {
    isOn: true,
    trialDays: 10,
    graceDays: 0,
    billingOrgId: boss.org,
    password: PASSWORD,
  });
  await setup(shop, 'shop');
});
after(async () => {
  await admin?.end();
  await run?.stop();
  fake?.close();
  smtp?.close();
});

test('only the listed addresses count as Safaricom', () => {
  const { fromSafaricom: from } = require('../dist/mpesa/addresses.js');
  assert.deepEqual(
    [from('196.201.214.200', undefined), from('196.201.214.200', '196.201.214.200'), from('::ffff:10.1.2.3', '10.1.0.0/16')],
    [false, true, true],
    'a setting replaces the usual list',
  );
  delete process.env.MPESA_ADDRESSES;
  assert.deepEqual([from('196.201.214.200'), from('196.201.214.201'), from('127.0.0.1')], [true, false, false]);
  process.env.MPESA_ADDRESSES = '127.0.0.1, 10.0.0.0/8';
  for (const bad of ['', undefined, 'x']) assert.equal(from(bad, '0.0.0.0/0'), false);
  for (const typo of ['10.0.0.0/99', '10.0.0.0/x', 'any', ',']) assert.equal(from('10.0.0.1', typo), false, typo);
});

test('a forged payment message records nothing, and cannot block the real one', async () => {
  const i = await invoice('5000');
  assert.equal(await confirm(stranger, money('FORGED0001', '5000', i.number)), 200, 'not lost, in case it was real');
  assert.equal(await balance(i.id), '5000.00');
  assert.deepEqual(await waiting(), ['FORGED0001']);
  assert.match((await receipt('FORGED0001')).note, /^Not confirmed: this message came from 203\.0\.113\.9/);
  await confirm(stranger, money('FORGED0001', '1', 'other')); // cannot be changed by a second one
  assert.equal((await receipt('FORGED0001')).amount, '5000.00');
  // Safaricom then reports real money with that number. What it says replaces what the stranger said.
  await confirm(safaricom, money('FORGED0001', '3000', i.number));
  assert.equal(await balance(i.id), '2000.00');
  assert.deepEqual([(await receipt('FORGED0001')).note, await waiting()], [null, []]);
  // Even one that a person had already dismissed.
  await confirm(stranger, money('FORGED0002', '9', i.number));
  await boss.ok('POST', `/mpesa/receipts/${(await receipt('FORGED0002')).id}/dismiss`);
  await confirm(safaricom, money('FORGED0002', '500', i.number));
  assert.equal(await balance(i.id), '1500.00');
});

test('a forged receipt number cannot be attached to a prompt', async () => {
  const i = await invoice('700');
  await boss.ok('POST', '/mpesa/requests', { documentId: i.id, amount: '700', phone: '0712345678' });
  const id = lastPrompt(),
    answer = (code: string) => ({
      Body: {
        stkCallback: {
          CheckoutRequestID: id,
          ResultCode: 0,
          CallbackMetadata: {
            Item: [
              { Name: 'Amount', Value: 700 },
              { Name: 'MpesaReceiptNumber', Value: code },
            ],
          },
        },
      },
    });
  await confirm(stranger, money('FORGED0003', '700', i.number));
  prompts.set(id, '0');
  await stranger.ok('POST', `/hooks/${hook}/push`, answer('FORGED0004'));
  const d = await boss.ok('GET', `/documents/${i.id}`);
  assert.deepEqual([d.balance, d.payments.length, d.payments[0].reference], ['0.00', 1, null], 'paid, because Safaricom said so');
  await confirm(safaricom, money('REALCODE01', '700', i.number));
  const e = await boss.ok('GET', `/documents/${i.id}`);
  assert.deepEqual([e.payments.length, e.payments[0].reference], [1, 'REALCODE01']);
});

test('an impossible or future date becomes today', async () => {
  for (const [id, t] of [
    ['DATES00001', '20261399101010'],
    ['DATES00002', '29991231101010'],
    ['DATES00003', '20260230101010'],
  ])
    await confirm(safaricom, money(id!, '5', 'none', { TransTime: t }));
  const { rows } = await admin.query(`SELECT DISTINCT received_on::text AS d FROM mpesa_receipts WHERE trans_id LIKE 'DATES%'`);
  assert.deepEqual(rows, [{ d: today }]);
});

test('a forged message never extends a subscription, and cannot make one payment count twice', async () => {
  const b = await shop.ok('GET', '/billing');
  await confirm(stranger, money('FORGED0010', '800', b.code));
  assert.equal((await shop.ok('GET', '/billing')).endsOn, b.endsOn);
  const { id } = await shop.ok('POST', '/billing/pay', { planId: plan, phone: '0712345678' });
  await confirm(stranger, money('FORGED0011', '800', b.code));
  prompts.set(lastPrompt(), '0');
  assert.equal((await shop.ok('POST', `/billing/pay/${id}/check`)).status, 'paid');
  const once = (await shop.ok('GET', '/billing')).endsOn;
  assert.ok(once > b.endsOn);
  await confirm(safaricom, money('FORGED0011', '800', b.code)); // the paybill's report of the same money
  const now = await shop.ok('GET', '/billing');
  assert.deepEqual([now.endsOn, now.payments.length], [once, 1]);
});

test('test mode never reaches the books or a subscription', async () => {
  await boss.ok('PUT', '/mpesa/settings', mpesa({ environment: 'sandbox' }));
  const i = await invoice('900'),
    until = (await shop.ok('GET', '/billing')).endsOn,
    code = (await shop.ok('GET', '/billing')).code;
  const before = await waiting();
  await confirm(safaricom, money('TESTING001', '900', i.number));
  await confirm(safaricom, money('TESTING002', '800', code));
  await boss.ok('POST', '/mpesa/requests', { documentId: i.id, amount: '900', phone: '0712345678' });
  prompts.set(lastPrompt(), '0');
  const [r] = (await boss.ok('GET', `/documents/${i.id}`)).requests;
  const done = await boss.ok('POST', `/mpesa/requests/${r.id}/check`);
  assert.deepEqual([done.status, done.detail], ['paid', 'A test payment. It is not in your books.']);
  assert.equal(await balance(i.id), '900.00');
  assert.deepEqual(await waiting(), before, 'nothing for a person to record by mistake');
  const { id } = await shop.ok('POST', '/billing/pay', { planId: plan, phone: '0712345678' });
  prompts.set(lastPrompt(), '0');
  assert.match((await shop.ok('POST', `/billing/pay/${id}/check`)).detail, /test payment worked/);
  assert.equal((await shop.ok('GET', '/billing')).endsOn, until);
  await boss.ok('PUT', '/mpesa/settings', mpesa());
});

test('payment settings need the password again, and live keys need https', async () => {
  const { password: _, ...without } = mpesa();
  assert.equal(await status(boss, 'PUT', '/mpesa/settings', without), 400);
  assert.equal(await status(boss, 'PUT', '/mpesa/settings', mpesa({ password: 'wrong', shortcode: '999999' })), 400);
  assert.equal((await boss.ok('GET', '/mpesa/settings')).settings.shortcode, '600100');
  const card = { secretKey: LIVE, isOn: true, feeAccountId: account('6080') };
  assert.equal(await status(boss, 'PUT', '/cards/settings', { ...card, password: 'wrong' }), 400);
  const plans = { isOn: true, trialDays: 10, graceDays: 0, billingOrgId: boss.org };
  await boss.ok('PUT', '/operator/billing/settings', { ...plans, trialDays: 12 }); // moves no money
  for (const o of [{ billingOrgId: null }, { howToPay: 'Paybill 999' }, { howToPay: 'Paybill 999', password: 'wrong' }])
    assert.equal(await status(boss, 'PUT', '/operator/billing/settings', { ...plans, ...o }), 400);
  process.env.PUBLIC_URL = 'http://books.example.test';
  assert.equal(await status(boss, 'PUT', '/mpesa/settings', mpesa()), 400);
  assert.equal(await status(boss, 'PUT', '/cards/settings', { ...card, password: PASSWORD }), 400);
  process.env.PUBLIC_URL = 'https://books.example.test';
  // Guessing is stopped.
  const tries: number[] = [];
  for (let i = 0; i < 12; i++) tries.push(await status(boss, 'PUT', '/mpesa/settings', mpesa({ password: 'wrong' })));
  assert.equal(tries.at(-1), 429);
  run.app
    .get(require('../dist/common/limits.js').Limits)
    .clear(
      `change:${(await boss.ok('GET', '/auth/me')).user?.id ?? (await admin.query(`SELECT id FROM users WHERE email = 'boss@test.local'`)).rows[0].id}`,
    );
});

test('every owner hears about a change to where money goes', async () => {
  process.env.SMTP_URL = `smtp://127.0.0.1:${smtp.server.address().port}`;
  process.env.MAIL_FROM = 'books@example.test';
  await boss.ok('PUT', '/mpesa/settings', mpesa());
  assert.equal(await mailed(1), 1);
  assert.match(mails[0]!, /To:.*boss@test\.local/);
  assert.match(mails[0]!, /M-Pesa connection/);
  assert.doesNotMatch(mails[0]!, /secret|a-long-password/);
  const o = { name: 'boss Ltd', taxPin: null, lockDate: null, email: null, phone: null, address: null };
  await boss.ok('PATCH', '/orgs/current', { ...o, paymentDetails: 'Paybill 600100' });
  assert.equal(await mailed(2), 2);
  assert.match(mails[1]!, /Paybill 600100/);
  await boss.ok('PATCH', '/orgs/current', { ...o, phone: '0712345678', paymentDetails: 'Paybill 600100' });
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(mails.length, 2, 'only when it changes');
  delete process.env.SMTP_URL;
});

test('Paystack messages must carry its signature', async () => {
  await boss.ok('PUT', '/cards/settings', { secretKey: LIVE, isOn: true, feeAccountId: account('6080'), password: PASSWORD });
  const path = new URL((await boss.ok('GET', '/cards/settings')).hook).pathname,
    i = await invoice('250'),
    link = (await boss.ok('POST', `/documents/${i.id}/link`)).path.split('#')[1];
  await stranger.ok('POST', `/shared/${link}/card`, { email: 'a@b.co' });
  const ref = opened.at(-1).reference;
  payCard(ref);
  const body = `{ "event":"charge.success",  "data":{"reference":"${ref}"} }`, // spacing Hesabu would not write itself
    sign = (key: string, x = body) => createHmac('sha512', key).update(x).digest('hex');
  const tell = async (signature?: string) =>
    (
      await fetch(`${run.base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(signature ? { 'x-paystack-signature': signature } : {}) },
        body,
      })
    ).status;
  for (const bad of [undefined, 'x', sign('sk_live_someoneelse1'), sign(LIVE, `${body} `)]) assert.equal(await tell(bad), 401);
  assert.equal(await balance(i.id), '250.00');
  assert.equal(await tell(sign(LIVE)), 200);
  assert.equal(await balance(i.id), '0.00');
});

test('a leaked address can be replaced, by the owner with the password', async () => {
  for (const kind of ['mpesa', 'cards']) assert.equal(await status(boss, 'POST', `/${kind}/new-address`, { password: 'wrong' }), 400);
  const old = (await boss.ok('GET', '/cards/settings')).hook;
  await boss.ok('POST', '/cards/new-address', { password: PASSWORD });
  assert.notEqual((await boss.ok('GET', '/cards/settings')).hook, old);
  assert.equal(await status(stranger, 'POST', new URL(old).pathname.slice(4), {}), 404);
  await boss.ok('POST', '/mpesa/new-address', { password: PASSWORD });
  assert.equal(await confirm(safaricom, money('AFTER00001', '5', 'x')), 404);
  assert.equal(await receipt('AFTER00001'), undefined);
});

test('a flood of messages is slowed, but never Safaricom', async () => {
  const bad = `/hooks/${'z'.repeat(43)}/confirm`,
    flood = async (s: Session) => new Set(await Promise.all(Array.from({ length: 330 }, () => status(s, 'POST', bad, {}))));
  assert.ok((await flood(stranger)).has(429));
  assert.deepEqual([...(await flood(safaricom))], [404]);
});
