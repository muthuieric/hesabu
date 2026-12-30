// Paying for Hesabu by card, and one screen for someone who looks after many businesses.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';
import { LIVE, opened, payCard, startStandIns, TEST } from './standins.mts';

const boss = new Session(),
  shop = new Session(),
  duka = new Session(),
  books = new Session();
let run: any,
  fake: any,
  admin: any,
  fees = '',
  small = '',
  big = '',
  now = '';
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const billing = () => shop.ok('GET', '/billing');
const card = (planId: string) => shop.ok('POST', '/billing/pay/card', { planId, email: 'a@test.local' });
const connect = (secretKey: string, isOn = true) =>
  boss.ok('PUT', '/cards/settings', { password: 'a-long-password', secretKey, isOn, feeAccountId: fees });
const day = (n: number) => new Date(Date.parse(`${now}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

before(async () => {
  fake = await startStandIns();
  run = await startTestApp();
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  now = require('../dist/common/jobs.js').todayHere();
  await setup(boss, 'boss');
  await admin.query(`UPDATE users SET is_operator = (email = 'boss@test.local'), mfa_on = (email = 'boss@test.local')`);
  fees = (await boss.ok('GET', '/accounts')).find((a: any) => a.code === '6080').id;
  small = (await boss.ok('POST', '/operator/billing/plans', { name: 'Starter', price: '800.50', months: 1, maxPeople: 3 })).id;
  big = (await boss.ok('POST', '/operator/billing/plans', { name: 'Starter', price: '8000', months: 12 })).id;
  await boss.ok('PUT', '/operator/billing/settings', {
    password: 'a-long-password',
    isOn: true,
    trialDays: 10,
    graceDays: 0,
    billingOrgId: boss.org,
  });
  await setup(shop, 'shop');
  await setup(duka, 'duka');
  await setup(books, 'books');
});
after(async () => {
  await admin?.end();
  await run?.stop();
  fake?.close();
});

test('a business pays its subscription by card, once, and only when Paystack says so', async () => {
  assert.equal((await billing()).canPayByCard, false);
  assert.equal(await status(shop, 'POST', '/billing/pay/card', { planId: small, email: 'a@test.local' }), 400);
  await connect(TEST);
  assert.equal((await billing()).canPayByCard, false, 'test money buys nothing');
  await connect(LIVE);
  const start = await billing();
  assert.deepEqual([start.canPayByCard, start.canPay], [true, false]);
  assert.equal(
    await status(boss, 'POST', '/billing/pay/card', { planId: small, email: 'a@test.local' }),
    400,
    'the operator is not charged',
  );
  const { url } = await card(small),
    sent = opened.at(-1),
    id = sent.reference;
  assert.match(url, /^https:\/\/checkout\.paystack\.com\//);
  assert.deepEqual([sent.amount, sent.callback_url], ['80050', 'https://books.example.test/settings/subscription']);
  assert.equal((await card(small)).url, url, 'pressing again opens the same payment');
  assert.equal((await shop.ok('POST', `/billing/pay/${id}/check`)).status, 'pending');
  assert.equal(await status(duka, 'POST', `/billing/pay/${id}/check`), 404, 'not anyone else’s to see');
  for (const wrong of [{ domain: 'test' }, { currency: 'USD' }, { amount: 100 }]) {
    payCard(id, wrong);
    assert.equal((await shop.ok('POST', `/billing/pay/${id}/check`)).status, 'pending', JSON.stringify(wrong));
  }
  assert.equal((await billing()).endsOn, start.endsOn);
  payCard(id);
  await Promise.all([1, 2, 3].map(() => shop.ok('POST', `/billing/pay/${id}/check`)));
  const paid = await billing();
  assert.deepEqual([paid.state, paid.payments.length, paid.payments[0].amount], ['paid', 1, '800.50']);
  assert.ok(paid.endsOn > start.endsOn);
  // The operator sees the money among their card payments, to put in their own books.
  const w = (await boss.ok('GET', '/cards')).waiting;
  assert.equal(w.length, 1);
  assert.deepEqual([w[0].invoice, w[0].amount, w[0].fee], [`Subscription ${paid.code}`, '800.50', '29.00']);
  assert.match(w[0].detail, /extended/);
  assert.equal((await shop.ok('GET', '/cards')).waiting.length, 0);
  assert.equal((await boss.ok('GET', `/reports/dashboard?today=${now}`)).todo.cards, 1);
  const c = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Shop' })).id,
    sale = (await boss.ok('GET', '/accounts')).find((a: any) => a.code === '4000').id,
    inv = (
      await boss.ok('POST', '/documents', {
        kind: 'invoice',
        contactId: c,
        issueDate: day(-1),
        dueDate: now,
        lines: [{ description: 'Hesabu', quantity: '1', unitPrice: '800.50', accountId: sale, taxRateId: null }],
      })
    ).id;
  await boss.ok('POST', `/documents/${inv}/post`);
  await boss.ok('POST', `/cards/${w[0].id}/allocate`, { documentId: inv });
  assert.equal((await boss.ok('GET', `/documents/${inv}`)).balance, '0.00');
});
test('the background job finishes what a closed browser left, and gives up on what nobody paid', async () => {
  const { SubscriptionPay } = require('../dist/billing/pay.js');
  const job = async () => {
    await admin.query('UPDATE subscription_prompts SET next_check = now()');
    for (const p of (await run.appDb.query('SELECT * FROM subscription_prompts_due()')).rows)
      await run.app.get(SubscriptionPay).check({ userId: p.created_by, orgId: p.org_id, role: 'owner' }, p.id);
  };
  const was = await billing();
  await card(big);
  await job();
  assert.equal((await run.appDb.query('SELECT * FROM subscription_prompts_due()')).rowCount, 0, 'asked less and less often');
  payCard(opened.at(-1).reference);
  await job();
  assert.equal((await billing()).payments.length, was.payments.length + 1);
  // Paid between two presses of the button: no second payment is opened.
  await card(small);
  payCard(opened.at(-1).reference);
  const n = opened.length;
  assert.deepEqual([await card(small), opened.length], [{ paid: true }, n]);
  await card(small);
  await admin.query(`UPDATE subscription_prompts SET created_at = now() - interval '4 days' WHERE status = 'pending'`);
  await job();
  const [p] = (await billing()).prompts;
  assert.deepEqual([p.status, p.method, p.detail], ['failed', 'card', 'It was not finished.']);
  await connect(LIVE, false);
  assert.equal((await billing()).canPayByCard, false);
});

test('an accountant sees the deadlines and problems of every client, and nothing they could not open', async () => {
  const strict = new Session();
  await setup(strict, 'strict');
  await join(shop, books, 'books@test.local', { role: 'accountant' });
  await join(strict, books, 'books@test.local', { role: 'accountant' });
  const role = (await duka.ok('POST', '/roles', { name: 'Reader', can: { reports: 'view' } })).id;
  await join(duka, books, 'books@test.local', { role: 'custom', roleId: role });
  for (const s of [shop, duka, strict]) {
    const sale = (await s.ok('GET', '/accounts')).find((a: any) => a.code === '4000').id,
      c = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Someone' })).id;
    for (const post of [true, false]) {
      const id = (
        await s.ok('POST', '/documents', {
          kind: 'invoice',
          contactId: c,
          issueDate: day(-40),
          dueDate: day(-10),
          lines: [{ description: 'x', quantity: '1', unitPrice: '1234', accountId: sale, taxRateId: null }],
        })
      ).id;
      if (post) await s.ok('POST', `/documents/${id}/post`);
    }
    await admin.query(`UPDATE organizations SET taxes = '{vat}', created_at = created_at - interval '3 months' WHERE id = $1`, [s.org]);
  }
  await admin.query(`UPDATE subscriptions SET ends_on = current_date - 30 WHERE org_id = $1`, [duka.org]);
  await admin.query('UPDATE organizations SET require_mfa = true WHERE id = $1', [strict.org]);
  const { clients } = await books.ok('GET', `/clients?today=${now}`),
    of = (n: string) => clients.find((c: any) => c.name === `${n} Ltd`);
  assert.deepEqual(
    clients.map((c: any) => c.name),
    ['books Ltd', 'duka Ltd', 'shop Ltd', 'strict Ltd'],
  );
  const a = of('shop');
  assert.deepEqual(
    [a.overdue.invoices, a.todo.draft_invoices, a.lastEntry, a.ended],
    [{ count: 1, amount: '1234.00' }, 1, day(-40), false],
  );
  assert.ok(a.taxes.length > 0 && a.taxes.every((t: any) => t.due <= day(32)), 'deadlines a month ahead');
  assert.ok(a.taxes.some((t: any) => t.late));
  const d = of('duka');
  assert.deepEqual([d.todo.draft_invoices, d.taxes, d.seesTaxes, d.overdue.invoices.count, d.ended], [null, [], false, 1, true]);
  assert.deepEqual(of('strict'), { id: strict.org, name: 'strict Ltd', role: 'accountant', locked: true }, 'two-step sign-in first');
  // The same figures as opening the client.
  const home = await books.call('GET', `/reports/dashboard?today=${now}`, undefined, shop.org);
  assert.equal(home.body.receivable.overdue, a.overdue.invoices.amount);
  assert.equal(await status(new Session(), 'GET', `/clients?today=${now}`), 401);
  assert.deepEqual(
    (await boss.ok('GET', `/clients?today=${now}`)).clients.map((c: any) => c.name),
    ['boss Ltd'],
  );
  // A salesperson has no books to look after.
  await join(shop, boss, 'boss@test.local', { role: 'sales' });
  assert.equal((await boss.ok('GET', `/clients?today=${now}`)).clients.length, 1);
});
