// Paying an invoice by card, against a stand-in for Paystack.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { createHmac } from 'node:crypto';
import { join, PASSWORD, require, Session, setup, startTestApp } from './helper.mts';

const boss = new Session(),
  other = new Session(),
  seller = new Session(),
  customer = new Session();
const LIVE = 'sk_live_abcdefghij1234',
  TEST = 'sk_test_abcdefghij1234';
const opened: any[] = [],
  asked: string[] = [],
  pays = new Map<string, any>();
let run: any,
  fake: any,
  down = false,
  badUrl = '',
  accounts: any[] = [],
  sale = '',
  fees = '',
  who = '';
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const bal = async (name: string) => (await boss.ok('GET', '/accounts')).find((a: any) => a.name === name)?.balance;
const cardSettings = (o: object = {}) =>
  boss.ok('PUT', '/cards/settings', { password: PASSWORD, secretKey: LIVE, isOn: true, feeAccountId: fees, ...o });
const success = (ref: string, o: object = {}) => {
  const p = opened.find((x) => x.reference === ref);
  pays.set(ref, {
    status: 'success',
    amount: Number(p.amount),
    fees: 2900,
    currency: 'KES',
    domain: 'live',
    paid_at: '2026-12-29T09:00:00.000Z',
    ...o,
  });
};
async function invoice(price = '1000.50', s = boss, contact = who, account = sale) {
  const id = (
    await s.ok('POST', '/documents', {
      kind: 'invoice',
      contactId: contact,
      issueDate: '2026-12-01',
      dueDate: '2026-12-31',
      lines: [{ description: 'Sign', quantity: '1', unitPrice: price, accountId: account, taxRateId: null }],
    })
  ).id;
  await s.ok('POST', `/documents/${id}/post`);
  return { id, t: (await s.ok('POST', `/documents/${id}/link`)).path.split('#')[1] };
}
const start = async (t: string) => {
  const r = await customer.ok('POST', `/shared/${t}/card`, { email: 'buyer@test.local' });
  return { ...r, ref: opened.at(-1)?.reference as string };
};
const check = (t: string, reference: string) => customer.ok('POST', `/shared/${t}/card/check`, { reference });
const hook = async () => new URL((await boss.ok('GET', '/cards/settings')).hook).pathname.replace('/api', '');
const tell = async (reference: string, path?: string, key: string | null = LIVE) => {
  const body = JSON.stringify({ event: 'charge.success', data: { reference, status: 'success' } }),
    signed = key && createHmac('sha512', key).update(body).digest('hex');
  const r = await fetch(`${run.base}/api${path ?? (await hook())}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signed ? { 'x-paystack-signature': signed } : {}) },
    body,
  });
  return r.status;
};

before(async () => {
  fake = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const send = (o: object, code = 200) => {
        r.writeHead(code, { 'content-type': 'application/json' });
        r.end(JSON.stringify(o));
      };
      if (down) return send({}, 502);
      if (![LIVE, TEST].some((k) => q.headers.authorization === `Bearer ${k}`)) return send({ status: false, message: 'Invalid key' }, 401);
      if (q.url!.startsWith('/transaction?')) return send({ status: true, data: [] });
      if (q.url === '/transaction/initialize') {
        const b = JSON.parse(raw);
        opened.push(b);
        pays.set(b.reference, { status: 'abandoned', amount: Number(b.amount), currency: 'KES', domain: 'live' });
        return send({
          status: true,
          data: { authorization_url: badUrl || `https://checkout.paystack.com/${opened.length}`, reference: b.reference },
        });
      }
      const ref = q.url!.split('/').at(-1)!,
        p = pays.get(ref);
      asked.push(ref);
      return p
        ? send({ status: true, data: { ...p, reference: ref } })
        : send({ status: false, message: 'Transaction reference not found' }, 400);
    });
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  process.env.PAYSTACK_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.APP_SECRET = 'x'.repeat(40);
  process.env.PUBLIC_URL = 'https://books.example.test';
  run = await startTestApp();
  for (const [s, n] of [
    [boss, 'boss'],
    [other, 'other'],
    [seller, 'seller'],
  ] as const)
    await setup(s, n);
  await join(boss, seller, 'seller@test.local', { role: 'sales' });
  accounts = await boss.ok('GET', '/accounts');
  sale = accounts.find((a) => a.code === '4000').id;
  fees = accounts.find((a) => a.code === '6080').id;
  who = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa' })).id;
});
after(async () => {
  await run?.stop();
  fake?.close();
});

test('only the owner connects Paystack, with a key that works, and the key never comes back', async () => {
  const { t } = await invoice();
  assert.equal((await customer.ok('GET', `/shared/${t}`)).card, null, 'not offered before it is connected');
  assert.equal(await status(customer, 'POST', `/shared/${t}/card`, { email: 'a@b.co' }), 400);
  const put = (s: Session, o: object) => status(s, 'PUT', '/cards/settings', { password: PASSWORD, isOn: true, feeAccountId: fees, ...o });
  assert.equal(await put(seller, { secretKey: LIVE }), 403);
  assert.equal(await put(boss, {}), 400);
  assert.equal(await put(boss, { secretKey: 'pk_live_abcdefghij1234' }), 400);
  assert.equal(await put(boss, { secretKey: 'sk_live_wrongwrong99' }), 400);
  assert.equal(await put(boss, { secretKey: LIVE, feeAccountId: sale }), 400);
  await cardSettings();
  await cardSettings({ secretKey: null });
  assert.equal((await boss.ok('GET', '/accounts')).filter((a: any) => a.name === 'Paystack Balance').length, 1);
  const seen = await boss.ok('GET', '/cards/settings');
  assert.ok(!JSON.stringify(seen).includes(LIVE) && seen.settings.isLive && seen.hook);
  assert.equal((await seller.ok('GET', '/cards/settings')).hook, null);
  assert.equal((await customer.ok('GET', `/shared/${t}`)).card.amount, '1000.50');
});

test('a paid card settles the invoice in full and records the fee, once', async () => {
  const { id, t } = await invoice();
  assert.equal(await status(customer, 'POST', `/shared/${t}/card`, { email: 'nope' }), 400);
  const a = await start(t),
    sent = opened.at(-1);
  assert.match(a.url, /^https:\/\/checkout\.paystack\.com\//);
  assert.deepEqual([sent.amount, sent.currency, sent.channels], ['100050', 'KES', ['card']], 'cents, and the whole balance');
  assert.ok(!JSON.stringify(sent).includes(t), 'Paystack never learns the secret of the link');
  assert.equal((await start(t)).url, a.url, 'pressing again opens the same payment');
  assert.deepEqual([(await check(t, a.ref)).status, await tell(a.ref)], ['pending', 200], 'a message alone proves nothing');
  assert.equal((await customer.ok('GET', `/shared/${t}`)).balance, '1000.50');
  success(a.ref);
  await Promise.all([check(t, a.ref), check(t, a.ref), tell(a.ref), tell(a.ref)]);
  const d = await customer.ok('GET', `/shared/${t}`);
  assert.deepEqual([d.balance, d.card, d.received], ['0.00', null, null]);
  assert.deepEqual([await bal('Paystack Balance'), await bal('Bank and M-Pesa Charges')], ['971.50', '29.00']);
  const got = (await boss.ok('GET', '/payments?kind=received')).rows.filter((p: any) => p.documents === d.number);
  assert.deepEqual([got.length, got[0].method, got[0].amount], [1, 'card', '1000.50']);
  assert.equal((await boss.ok('GET', '/cards/recorded')).rows[0].number, got[0].number);
  assert.equal(await status(customer, 'POST', `/shared/${t}/card`, { email: 'a@b.co' }), 400);
  assert.ok(id);
});

test('someone who paid but never came back is not asked to pay again', async () => {
  const { t } = await invoice(),
    a = await start(t),
    n = opened.length;
  success(a.ref);
  assert.equal((await start(t)).paid, true);
  assert.equal(opened.length, n);
  assert.equal((await customer.ok('GET', `/shared/${t}`)).balance, '0.00');
});

test('a declined card can be tried again, and the wrong currency or mode is refused', async () => {
  const { t } = await invoice(),
    a = await start(t);
  pays.set(a.ref, { status: 'failed', gateway_response: 'Insufficient Funds' });
  assert.deepEqual(await check(t, a.ref), { status: 'pending', detail: 'Insufficient Funds', test: false });
  const b = await start(t);
  assert.notEqual(b.ref, a.ref);
  success(b.ref, { currency: 'NGN' });
  assert.equal((await check(t, b.ref)).status, 'pending');
  success(b.ref, { domain: 'test' });
  assert.equal((await check(t, b.ref)).status, 'pending');
  assert.equal((await customer.ok('GET', `/shared/${t}`)).balance, '1000.50');
  // The first page was still open, and the customer paid there after all.
  success(a.ref);
  assert.equal((await check(t, a.ref)).status, 'paid');
});

test('money that no longer fits the invoice waits for a person, and is not asked for twice', async () => {
  const { id, t } = await invoice(),
    a = await start(t);
  const bank = accounts.find((x) => x.code === '1000').id;
  await boss.ok('POST', '/payments', {
    kind: 'received',
    contactId: who,
    date: '2026-12-20',
    accountId: bank,
    method: 'bank',
    allocations: [{ documentId: id, amount: '500.00' }],
  });
  success(a.ref);
  const before = await bal('Paystack Balance');
  assert.equal((await check(t, a.ref)).status, 'paid');
  const d = await customer.ok('GET', `/shared/${t}`);
  assert.deepEqual([d.balance, d.card, d.pay, d.received], ['500.50', null, null, '1000.50']);
  assert.equal(await status(customer, 'POST', `/shared/${t}/card`, { email: 'a@b.co' }), 400);
  assert.equal(await bal('Paystack Balance'), before, 'neither the payment nor its fee');
  const w = (await seller.ok('GET', '/cards')).waiting;
  assert.equal(w.length, 1);
  assert.match(w[0].detail, /only 500\.50 left/);
  const next = await invoice('3000.00');
  assert.equal(await status(other, 'POST', `/cards/${w[0].id}/allocate`, { documentId: next.id }), 404);
  await seller.ok('POST', `/cards/${w[0].id}/allocate`, { documentId: next.id });
  assert.equal(await status(seller, 'POST', `/cards/${w[0].id}/allocate`, { documentId: next.id }), 409);
  assert.equal((await customer.ok('GET', `/shared/${next.t}`)).balance, '1999.50');
  assert.equal(await bal('Paystack Balance'), (Number(before) + 971.5).toFixed(2));
  assert.equal((await customer.ok('GET', `/shared/${t}`)).card.amount, '500.50', 'the rest can be paid now');
});

test('strangers, other businesses and forged messages get nowhere', async () => {
  const one = await invoice(),
    two = await invoice(),
    a = await start(one.t);
  assert.equal(await status(customer, 'POST', `/shared/${two.t}/card/check`, { reference: a.ref }), 404, 'only through its own invoice');
  assert.equal(await tell(a.ref, `/hooks/${'z'.repeat(43)}/paystack`), 404);
  const n = asked.length;
  assert.equal(await tell('not-ours'), 200);
  assert.equal(await tell('11111111-1111-4111-8111-111111111111'), 200);
  assert.equal(asked.length, n, 'unknown payments are not even looked up');
  assert.deepEqual((await other.ok('GET', '/cards/recorded')).rows, []);
  assert.equal((await other.ok('GET', '/cards/settings')).settings, null);
  badUrl = 'https://checkout.paystack.com.evil.example/x';
  assert.equal(await status(customer, 'POST', `/shared/${two.t}/card`, { email: 'a@b.co' }), 502);
  badUrl = '';
});

test('when Paystack cannot be reached nothing is lost, and the background job finishes it', async () => {
  const { t } = await invoice(),
    a = await start(t);
  success(a.ref);
  down = true;
  assert.equal(await tell(a.ref), 502, 'so Paystack sends it again');
  assert.equal(
    await status(customer, 'POST', `/shared/${t}/card`, { email: 'a@b.co' }),
    502,
    'no second payment while the first is unclear',
  );
  down = false;
  const { Client } = require('pg'),
    admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  await admin.query('UPDATE card_payments SET next_check = now() WHERE id = $1', [a.ref]);
  await admin.end();
  await run.app.get(require('../dist/cards/cards.js').Cards).checkPending();
  assert.equal((await customer.ok('GET', `/shared/${t}`)).balance, '0.00');
});

test('test mode says so and never touches the books, and it can be turned off', async () => {
  await cardSettings({ secretKey: TEST });
  const { t } = await invoice(),
    before = await bal('Paystack Balance');
  assert.equal((await customer.ok('GET', `/shared/${t}`)).card.test, true);
  const a = await start(t);
  success(a.ref, { domain: 'test' });
  assert.deepEqual([(await check(t, a.ref)).status, (await check(t, a.ref)).test], ['paid', true]);
  assert.equal(await bal('Paystack Balance'), before);
  const d = await customer.ok('GET', `/shared/${t}`);
  assert.deepEqual([d.balance, d.received, d.card.amount], ['1000.50', null, '1000.50']);
  await cardSettings({ secretKey: null, isOn: false });
  assert.equal((await customer.ok('GET', `/shared/${t}`)).card, null);
});
