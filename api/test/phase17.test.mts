// A page for each customer with everything they owe, and deposits on quotes.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';
import { calls, lastPrompt, LIVE, opened, payCard, prompts, startStandIns } from './standins.mts';

const boss = new Session(),
  other = new Session(),
  buyer = new Session(),
  clerk = new Session(),
  x = new Session();
let run: any,
  fake: any,
  admin: any,
  acc: any[] = [],
  vat = '',
  now = '';
const account = (code: string) => acc.find((a) => a.code === code).id;
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const why = async (s: Session, m: string, p: string, b?: unknown) => {
  const r = await s.call(m, p, b);
  assert.ok(r.status >= 400 && r.status < 500, `${p} gave ${r.status}`);
  return r.body.message as string;
};
/** What an account holds, credits as positive. */
const holds = async (key: string) =>
  (
    await admin.query(
      `SELECT coalesce(sum(l.credit - l.debit), 0)::numeric(18,2) AS v FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.org_id = $1 AND (a.system_key = $2 OR a.code = $2)`,
      [boss.org, key],
    )
  ).rows[0].v as string;
const customer = async (name: string) => (await boss.ok('POST', '/contacts', { kind: 'customer', name, phone: '0712345678' })).id as string;
const line = (unitPrice: string, o: object = {}) => ({
  description: 'Work',
  quantity: '1',
  unitPrice,
  accountId: account('4000'),
  taxRateId: null,
  ...o,
});
async function doc(contactId: string, lines: object[], o: object = {}) {
  const id = (
    await boss.ok('POST', '/documents', { kind: 'invoice', contactId, issueDate: '2026-12-01', dueDate: '2027-12-31', lines, ...o })
  ).id;
  await boss.ok('POST', `/documents/${id}/post`);
  return id as string;
}
const quote = (c: string, lines: object[], depositPercent: number | null = 50, o: object = {}) =>
  doc(c, lines, { kind: 'quote', depositPercent, ...o });
const token = async (path: string) => (await boss.ok('POST', path)).path.split('#')[1] as string;
const read = (id: string) => boss.ok('GET', `/documents/${id}`);
const convert = async (id: string) => (await boss.ok('POST', `/documents/${id}/convert`, { date: now, dueDays: 14 })).id as string;
const accept = (t: string) => x.ok('POST', `/shared/${t}/answer`, { answer: 'accepted', name: 'Amina' });
/** Finds out how the newest prompt ended, as the background job does. */
const checkPrompts = async () => {
  await admin.query(`UPDATE mpesa_requests SET created_at = created_at - interval '1 minute' WHERE status = 'pending'`);
  await run.app.get(require('../dist/mpesa/mpesa.js').Mpesa).checkPending();
};

before(async () => {
  fake = await startStandIns();
  run = await startTestApp();
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  now = require('../dist/common/jobs.js').todayHere();
  await setup(boss, 'boss');
  await setup(other, 'other');
  await setup(buyer, 'buyer');
  await join(boss, buyer, 'buyer@test.local', { role: 'purchases' });
  await setup(clerk, 'clerk');
  await join(boss, clerk, 'clerk@test.local', { role: 'viewer' });
  acc = await boss.ok('GET', '/accounts');
  vat = (await boss.ok('GET', '/tax-rates')).find((r: any) => Number(r.rate) === 16).id;
  await boss.ok('PUT', '/mpesa/settings', {
    environment: 'production',
    password: 'a-long-password',
    kind: 'paybill',
    shortcode: '600100',
    accountId: account('1010'),
    consumerKey: 'key',
    consumerSecret: 'secret',
    passkey: 'pass',
  });
  await boss.ok('PUT', '/cards/settings', { password: 'a-long-password', secretKey: LIVE, isOn: true, feeAccountId: account('6080') });
});
after(async () => {
  await admin?.end();
  await run?.stop();
  fake?.close();
});

test('the account page shows one customer’s papers and nobody else’s', async () => {
  const c = await customer('Ziwa'),
    d = await customer('Secret Rival');
  const late = await doc(c, [line('1000')], { dueDate: '2026-12-05' }),
    next = await doc(c, [line('500.50')]),
    paid = await doc(c, [line('70')]),
    rival = await doc(d, [line('9999')]);
  await boss.ok('POST', '/documents', {
    kind: 'invoice',
    contactId: c,
    issueDate: '2026-12-01',
    dueDate: '2026-12-31',
    lines: [line('1')],
  });
  await boss.ok('POST', '/payments', {
    kind: 'received',
    contactId: c,
    date: '2026-12-02',
    accountId: account('1000'),
    method: 'bank',
    allocations: [{ documentId: paid, amount: '70' }],
  });
  const credit = await doc(c, [line('200')], { kind: 'credit_note', dueDate: '2026-12-01' });
  await quote(c, [line('5')]);
  assert.equal(await status(clerk, 'POST', `/contacts/${c}/link`), 403, 'seeing is not sharing');
  assert.equal(await status(buyer, 'POST', `/contacts/${c}/link`), 403);
  assert.equal(await status(other, 'POST', `/contacts/${c}/link`), 404);
  const t = await token(`/contacts/${c}/link`);
  assert.equal(await token(`/contacts/${c}/link`), t, 'the same link each time');
  const p = await x.ok('GET', `/account/${t}`);
  assert.equal(p.contact, 'Ziwa');
  assert.deepEqual(p.owed, [{ currency: 'KES', invoices: '1500.50', credits: '200.00', owed: '1300.50', late: '1000.00' }]);
  assert.deepEqual([p.open.map((o: any) => o.id).sort(), p.settled.map((o: any) => o.id)], [[late, next, credit].sort(), [paid]]);
  assert.equal(p.quotes.length, 1);
  assert.deepEqual([p.pay, p.card.amount], ['1300', '1300.50']);
  assert.ok(!/Secret|9999|org_id|created_by|entry_id/.test(JSON.stringify(p)));
  // A document opens on its own page, but only one of theirs.
  const one = (await x.ok('POST', `/account/${t}/open`, { documentId: late })).path.split('#')[1];
  assert.equal((await x.ok('GET', `/shared/${one}`)).total, '1000.00');
  assert.equal(await status(x, 'POST', `/account/${t}/open`, { documentId: rival }), 404);
  assert.equal(await status(x, 'GET', `/shared/${t}`), 404, 'one kind of link does not work as the other');
  assert.equal(await status(x, 'GET', `/account/${one}`), 404);
  const own = await token(`/documents/${next}/link`);
  assert.ok((await boss.ok('GET', `/contacts/${c}`)).link.seen_at, 'the business sees that it was opened');
  // Turning it off also closes what was opened from it, and leaves links the business sent by itself.
  await boss.ok('DELETE', `/contacts/${c}/link`);
  assert.deepEqual(
    [await status(x, 'GET', `/account/${t}`), await status(x, 'GET', `/shared/${one}`), await status(x, 'GET', `/shared/${own}`)],
    [404, 404, 200],
  );
  assert.notEqual(await token(`/contacts/${c}/link`), t);
});

test('paying everything settles the oldest invoices first, by M-Pesa and by card', async () => {
  const c = await customer('Bahari'),
    a = await doc(c, [line('1000')], { dueDate: '2026-12-20' }),
    b = await doc(c, [line('300')], { dueDate: '2026-12-10' }),
    t = await token(`/contacts/${c}/link`);
  await x.ok('POST', `/account/${t}/pay`, { phone: '0712345678', amount: '1' });
  assert.equal(calls.at(-1).Amount, 1300);
  assert.match(calls.at(-1).AccountReference, /^ACC-[0-9A-F]{8}$/);
  assert.equal(await status(x, 'POST', `/account/${t}/pay`, { phone: '0712345678' }), 409, 'one prompt at a time');
  prompts.set(lastPrompt(), '0');
  await checkPrompts();
  assert.deepEqual([(await read(a)).balance, (await read(b)).balance], ['0.00', '0.00']);
  assert.deepEqual([(await x.ok('GET', `/account/${t}`)).owed, (await read(a)).payments.length], [[], 1]);

  const e = await doc(c, [line('400')], { dueDate: '2026-12-11' }),
    f = await doc(c, [line('600')], { dueDate: '2026-12-12' });
  assert.match((await x.ok('POST', `/account/${t}/card`, { email: 'a@test.local' })).url, /paystack/);
  const sent = opened.at(-1);
  assert.equal(sent.callback_url, 'https://books.example.test/account');
  assert.ok(!JSON.stringify(sent).includes(t));
  // Meanwhile the older one is paid in cash, so the card payment is more than what is left.
  await boss.ok('POST', '/payments', {
    kind: 'received',
    contactId: c,
    date: now,
    accountId: account('1020'),
    method: 'cash',
    allocations: [{ documentId: e, amount: '400' }],
  });
  payCard(sent.reference);
  const stranger = await token(`/contacts/${await customer('Else')}/link`);
  assert.equal(await status(x, 'POST', `/account/${stranger}/card/check`, { reference: sent.reference }), 404);
  assert.equal((await x.ok('POST', `/account/${t}/card/check`, { reference: sent.reference })).status, 'paid');
  assert.equal((await read(f)).balance, '600.00');
  const [w] = (await boss.ok('GET', '/cards')).waiting;
  assert.deepEqual([w.invoice, w.contact, w.amount], ['Everything owed', 'Bahari', '1000.00']);
  assert.match(w.detail, /only 600\.00/);
  const page = await x.ok('GET', `/account/${t}`);
  assert.deepEqual([page.received, page.pay, page.card], ['1000.00', null, null], 'nobody is asked twice');
  // Another invoice comes, and now all of it fits.
  const g = await doc(c, [line('400')]);
  assert.equal(await status(boss, 'POST', `/cards/${w.id}/allocate`, { documentId: g, contactId: c }), 400);
  await boss.ok('POST', `/cards/${w.id}/allocate`, { contactId: c });
  assert.deepEqual([(await read(f)).balance, (await read(g)).balance], ['0.00', '0.00']);
});

test('a customer accepts a quote and pays the deposit, which is not income until the final invoice', async () => {
  const c = await customer('Jenga'),
    lines = [
      line('100000', { taxRateId: vat }),
      line('33.33', { quantity: '3', accountId: account('4100') }),
      line('19.99', { taxRateId: vat, discountPercent: '7.5' }),
    ],
    q = await quote(c, lines, 40),
    t = await token(`/documents/${q}/link`);
  const start = {
    income: await holds('4000'),
    service: await holds('4100'),
    held: await holds('customer_deposits'),
    vat: await holds('vat_output'),
  };
  let page = await x.ok('GET', `/shared/${t}`);
  assert.deepEqual(
    [page.deposit.percent, page.deposit.paid, page.pay, page.card],
    [40, false, null, null],
    'nothing to pay before accepting',
  );
  assert.equal(await status(x, 'POST', `/shared/${t}/pay`, { phone: '0712345678' }), 400);
  await accept(t);
  page = await x.ok('GET', `/shared/${t}`);
  assert.equal(page.card.amount, page.deposit.amount);
  assert.equal(await holds('customer_deposits'), start.held, 'nothing is in the books before the money comes');
  await x.ok('POST', `/shared/${t}/card`, { email: 'a@test.local' });
  payCard(opened.at(-1).reference);
  await x.ok('POST', `/shared/${t}/card/check`, { reference: opened.at(-1).reference });
  const d = await read(q),
    dep = await read(d.deposit.id);
  assert.deepEqual([dep.total, dep.balance, dep.deposit_for, dep.kind], [page.deposit.amount, '0.00', q, 'invoice']);
  assert.equal((await x.ok('GET', `/shared/${t}`)).deposit.paid, true);
  assert.equal((await x.ok('GET', `/shared/${t}`)).pay, null);
  assert.deepEqual([await holds('4000'), await holds('4100')], [start.income, start.service], 'not income yet');
  const near = (a: string, b: number, by: number, what: string) =>
    assert.ok(Math.abs(Number(a) - b) <= by + 1e-9, `${what}: ${a} and ${b}`);
  assert.equal(Number(await holds('customer_deposits')) - Number(start.held), Number(dep.subtotal));
  near(await holds('vat_output'), Number(start.vat) + Number(dep.tax_total), 0, 'VAT is due on the deposit');
  assert.equal(await status(boss, 'POST', `/documents/${q}/decline`), 409, 'a paid quote cannot be declined');
  assert.equal(
    await status(boss, 'POST', `/documents/${q}/deposit`, { date: now, dueDays: 0, percent: 10 }),
    409,
    'one deposit for each quote',
  );
  // An invoice typed for the quote by hand would forget the deposit.
  assert.match(
    await why(boss, 'POST', '/documents', { kind: 'invoice', sourceId: q, contactId: c, issueDate: now, dueDate: now, lines }),
    /deposit was invoiced/,
  );
  const f = await convert(q),
    draft = await read(f);
  assert.equal(
    (Number(draft.subtotal) + Number(dep.subtotal)).toFixed(2),
    Number(d.subtotal).toFixed(2),
    'the two add up to the quote exactly',
  );
  near(draft.total, Number(d.total) - Number(dep.total), 0.03, 'VAT is rounded on each invoice');
  assert.match(draft.notes, new RegExp(dep.number));
  assert.equal(draft.deposit_off.number, dep.number);
  assert.equal(await status(boss, 'POST', `/documents/${dep.id}/void`, { date: now }), 409);
  await boss.ok('POST', `/documents/${f}/post`);
  assert.equal(await holds('customer_deposits'), start.held, 'nothing waits any more');
  near(
    String(Number(await holds('4000')) + Number(await holds('4100')) - Number(start.income) - Number(start.service)),
    Number(d.subtotal),
    0.001,
    'income is the whole quote',
  );
  // Undone and done again, the figures come back the same.
  await boss.ok('POST', `/documents/${f}/void`, { date: now });
  assert.equal(Number(await holds('customer_deposits')) - Number(start.held), Number(dep.subtotal));
  const again = await convert(q);
  assert.equal((await read(q)).invoice_id, again);
  await boss.ok('POST', `/documents/${again}/post`);
  assert.equal(await holds('customer_deposits'), start.held);
  assert.equal(await status(boss, 'POST', `/documents/${q}/convert`, { date: now, dueDays: 1 }), 409, 'only one at a time');
});

test('money that arrives for a deposit is never lost, and never counted twice', async () => {
  const c = await customer('Mbao'),
    q = await quote(c, [line('2000')]),
    t = await token(`/documents/${q}/link`);
  await accept(t);
  await x.ok('POST', `/shared/${t}/pay`, { phone: '0712345678' });
  assert.equal(calls.at(-1).Amount, 1000);
  prompts.set(lastPrompt(), '0');
  // The business invoices the whole quote while the customer types the PIN.
  const whole = await convert(q);
  await boss.ok('POST', `/documents/${whole}/post`);
  assert.equal((await read(whole)).total, '2000.00');
  await checkPrompts();
  const w = (await boss.ok('GET', '/mpesa/receipts')).waiting.find((r: any) => r.contact === 'Mbao');
  assert.match(w.note, /already has an invoice/);
  await boss.ok('POST', `/mpesa/receipts/${w.id}/allocate`, { documentId: whole });
  assert.equal((await read(whole)).balance, '1000.00');

  // Three checks at once make one deposit invoice.
  const q2 = await quote(c, [line('800')], 25),
    t2 = await token(`/documents/${q2}/link`);
  await accept(t2);
  await x.ok('POST', `/shared/${t2}/card`, { email: 'a@test.local' });
  const ref = opened.at(-1).reference;
  payCard(ref);
  await Promise.all([1, 2, 3].map(() => x.ok('POST', `/shared/${t2}/card/check`, { reference: ref })));
  const n = await admin.query(`SELECT count(*)::int AS n, sum(total) AS v FROM documents WHERE deposit_for = $1`, [q2]);
  assert.deepEqual(n.rows[0], { n: 1, v: '200.00' });
});

test('a deposit made by hand is paid like any invoice, and given back when the job falls through', async () => {
  const c = await customer('Sherehe'),
    held = await holds('customer_deposits'),
    income = await holds('4000');
  const q = await quote(c, [line('1000', { taxRateId: vat })], null);
  assert.equal(await status(boss, 'POST', `/documents/${q}/deposit`, { date: now, dueDays: 7, percent: 95 }), 400);
  assert.equal(await status(clerk, 'POST', `/documents/${q}/deposit`, { date: now, dueDays: 7, percent: 30 }), 403);
  const dep = await boss.ok('POST', `/documents/${q}/deposit`, { date: now, dueDays: 7, percent: 30 });
  assert.deepEqual([(await read(dep.id)).balance, (await read(q)).status], ['348.00', 'accepted']);
  const t = await token(`/documents/${q}/link`);
  assert.equal((await x.ok('GET', `/shared/${t}`)).pay, '348', 'the quote page asks for the same money');
  await x.ok('POST', `/shared/${t}/pay`, { phone: '0712345678' });
  prompts.set(lastPrompt(), '0');
  await checkPrompts();
  assert.equal((await read(dep.id)).balance, '0.00');
  assert.equal(Number(await holds('customer_deposits')) - Number(held), 300);
  // Too much cannot be credited, and all of it can.
  const credit = (price: string) => ({
    kind: 'credit_note',
    sourceId: dep.id,
    contactId: c,
    issueDate: now,
    dueDate: now,
    lines: [line(price, { taxRateId: vat })],
  });
  const much = (await boss.ok('POST', '/documents', credit('301'))).id;
  assert.match(await why(boss, 'POST', `/documents/${much}/post`), /no more than that/);
  const back = (await boss.ok('POST', '/documents', credit('300'))).id;
  const draft = await convert(q);
  assert.match(await why(boss, 'POST', `/documents/${back}/post`), /Delete that draft first/);
  await boss.ok('DELETE', `/documents/${draft}`);
  await boss.ok('POST', `/documents/${back}/post`);
  assert.deepEqual([await holds('customer_deposits'), await holds('4000')], [held, income], 'given back from deposits, not from income');
  // The quote can still be invoiced, in full this time, and then the credit note has to stay.
  const full = await convert(q);
  assert.equal((await read(full)).total, '1160.00');
  assert.match(await why(boss, 'POST', `/documents/${back}/void`, { date: now }), /invoiced in full/);
});

test('reports agree with a deposit, a final invoice and a credit after it', async () => {
  const c = await customer('Final');
  const q = await quote(c, [line('1000', { taxRateId: vat }), line('501', { accountId: account('4100') })]),
    before = await holds('4000'),
    held = await holds('customer_deposits');
  const dep = await boss.ok('POST', `/documents/${q}/deposit`, { date: now, dueDays: 0, percent: 50 });
  const f = await convert(q);
  await boss.ok('POST', `/documents/${f}/post`);
  assert.equal(Number(await holds('4000')) - Number(before), 1000);
  const back = await doc(c, [line('500', { taxRateId: vat })], { kind: 'credit_note', sourceId: dep.id, issueDate: now, dueDate: now });
  assert.deepEqual([Number(await holds('4000')) - Number(before), await holds('customer_deposits')], [500, held], 'by then it is income');
  assert.match(await why(boss, 'POST', `/documents/${f}/void`, { date: now }), /Void it first/);
  await boss.ok('POST', `/documents/${back}/void`, { date: now });
  await boss.ok('POST', `/documents/${f}/void`, { date: now });
  const year = `from=2026-01-01&to=${now}`,
    lines = (await boss.ok('GET', `/tax-lines/vat?${year}`)).sales.reduce((a: number, l: any) => a + Number(l.tax), 0);
  assert.equal(lines.toFixed(2), Number(await holds('vat_output')).toFixed(2), 'the VAT return matches the books');
  const debts = await boss.ok('GET', `/reports/balance-sheet?asOf=${now}`);
  assert.ok(JSON.stringify(debts).includes('Customer Deposits'));
  // The limits hold in the database too, whatever the code does.
  await assert.rejects(admin.query(`UPDATE documents SET deposit_percent = 95 WHERE id = $1`, [f]));
});
