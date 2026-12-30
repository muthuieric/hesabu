// Bills and expenses that repeat, and what sells and who buys.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';

const boss = new Session(),
  buyer = new Session(),
  seller = new Session(),
  other = new Session();
let run: any,
  job: any,
  acc: any[] = [],
  vat = '',
  landlord = '',
  shop = '';
const account = (code: string) => acc.find((a) => a.code === code).id;
const spend = () => acc.find((a) => a.type === 'expense' && !a.system_key && a.is_active && a.subtype !== 'cost-of-sales').id;
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const line = (unitPrice: string, o: object = {}) => ({
  description: 'Work',
  quantity: '1',
  unitPrice,
  accountId: account('4000'),
  taxRateId: null,
  ...o,
});
const rent = (o: object = {}) => ({
  kind: 'expense',
  name: 'Internet',
  frequency: 'monthly',
  startDate: '2026-01-31',
  endDate: null,
  reference: 'STO-1',
  payee: 'Fibre Ltd',
  description: 'Office internet',
  paidFromId: account('1000'),
  accountId: spend(),
  taxRateId: vat,
  total: '5800',
  ...o,
});
const bill = (o: object = {}) => ({
  kind: 'bill',
  name: 'Rent',
  contactId: landlord,
  frequency: 'monthly',
  startDate: '2026-01-05',
  endDate: null,
  dueDays: 10,
  autoPost: true,
  reference: null,
  notes: null,
  lines: [line('30000', { description: 'Rent', accountId: spend() })],
  ...o,
});
async function doc(contactId: string, date: string, lines: object[], o: object = {}) {
  const id = (await boss.ok('POST', '/documents', { kind: 'invoice', contactId, issueDate: date, dueDate: '2027-12-31', lines, ...o })).id;
  await boss.ok('POST', `/documents/${id}/post`);
  return id as string;
}
const expenses = async () => (await boss.ok('GET', '/expenses?size=100')).rows;
const report = (by: string, from: string, to: string, more = '') => boss.ok('GET', `/reports/sales?by=${by}&from=${from}&to=${to}${more}`);
/** The sales of both reports, and the income they leave out, always come to the income in Profit and loss. */
async function ties(from: string, to: string, other = '0.00', more = '') {
  const p = await report('product', from, to, more),
    c = await report('customer', from, to, more),
    pnl = await boss.ok('GET', `/reports/profit-and-loss?from=${from}&to=${to}${more}`);
  assert.equal(p.total, c.total);
  assert.deepEqual([p.other, c.other], [other, other]);
  const income = Number(pnl.income.total) + Number(pnl.otherIncome.total);
  assert.equal((Number(p.total) + Number(p.other)).toFixed(2), income.toFixed(2));
  for (const r of [p, c]) assert.equal(r.rows.reduce((a: number, x: any) => a + Number(x.sales), 0).toFixed(2), r.total);
  return { p, c };
}

before(async () => {
  run = await startTestApp();
  job = run.app.get(require('../dist/recurring/recurring.js').Recurring);
  for (const [s, n] of [
    [boss, 'boss'],
    [buyer, 'buyer'],
    [seller, 'seller'],
    [other, 'other'],
  ] as const)
    await setup(s, n);
  await join(boss, buyer, 'buyer@test.local', { role: 'purchases' });
  await join(boss, seller, 'seller@test.local', { role: 'sales' });
  acc = await boss.ok('GET', '/accounts');
  vat = (await boss.ok('GET', '/tax-rates')).find((r: any) => Number(r.rate) === 16).id;
  landlord = (await boss.ok('POST', '/contacts', { kind: 'supplier', name: 'Landlord' })).id;
  shop = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Shop' })).id;
});
after(() => run?.stop());

test('an expense that repeats is recorded on each date, once', async () => {
  const { id } = await buyer.ok('POST', '/recurring', rent({ endDate: '2026-04-30' }));
  assert.equal((await expenses()).length, 0, 'trying it leaves nothing behind');
  assert.equal(await job.runDue('2026-01-30'), 0);
  assert.equal(await job.runDue('2026-03-31'), 3);
  assert.equal(await job.runDue('2026-03-31'), 0);
  const made = await expenses();
  assert.deepEqual(made.map((e: any) => e.expense_date).sort(), ['2026-01-31', '2026-02-28', '2026-03-31']);
  assert.deepEqual([made[0].payee, made[0].net, made[0].tax, made[0].total], ['Fibre Ltd', '5000.00', '800.00', '5800.00']);
  const [r] = await buyer.ok('GET', '/recurring');
  assert.deepEqual([r.contact, r.total, r.runs, r.next_date], ['Fibre Ltd', '5800.00', 3, '2026-04-30']);
  await buyer.ok('PUT', `/recurring/${id}`, rent({ endDate: '2026-04-30', total: '6000' }));
  assert.equal(await job.runDue('2027-01-01'), 1);
  assert.equal((await buyer.ok('GET', '/recurring'))[0].is_active, false);
  assert.equal((await expenses()).filter((e: any) => e.total === '6000.00').length, 1);
});

test('a bill that repeats is posted or kept as a draft', async () => {
  const a = await buyer.ok('POST', '/recurring', bill()),
    b = await buyer.ok('POST', '/recurring', bill({ name: 'Cleaning', autoPost: false }));
  assert.equal(await job.runDue('2026-02-10'), 4);
  const bills = (await boss.ok('GET', '/documents?kind=bill')).rows;
  assert.deepEqual(bills.map((d: any) => [d.status, d.issue_date, d.due_date]).sort(), [
    ['draft', '2026-01-05', '2026-01-15'],
    ['draft', '2026-02-05', '2026-02-15'],
    ['posted', '2026-01-05', '2026-01-15'],
    ['posted', '2026-02-05', '2026-02-15'],
  ]);
  assert.equal(await status(buyer, 'PUT', `/recurring/${a.id}`, rent({ startDate: '2026-01-05' })), 400, 'a bill stays a bill');
  await buyer.ok('POST', `/recurring/${a.id}/stop`);
  await buyer.ok('DELETE', `/recurring/${b.id}`);
});

test('only the right people see and change what repeats', async () => {
  const sale = {
    ...bill({ kind: 'invoice', name: 'Retainer', contactId: shop, startDate: '2027-06-01' }),
    autoEmail: false,
    lines: [line('10')],
  };
  const { id } = await seller.ok('POST', '/recurring', sale);
  assert.equal(await status(seller, 'POST', '/recurring', rent()), 403);
  assert.equal(await status(seller, 'POST', '/recurring', bill()), 403);
  assert.equal(await status(buyer, 'POST', '/recurring', sale), 403);
  assert.equal(await status(buyer, 'DELETE', `/recurring/${id}`), 403);
  assert.equal(await status(other, 'DELETE', `/recurring/${id}`), 404);
  assert.deepEqual(
    (await seller.ok('GET', '/recurring')).map((r: any) => r.kind),
    ['invoice'],
  );
  assert.ok((await buyer.ok('GET', '/recurring')).every((r: any) => r.kind !== 'invoice'));
  assert.equal((await boss.ok('GET', '/recurring')).length, 3);
  assert.equal(await status(buyer, 'POST', '/recurring', bill({ contactId: shop })), 400, 'a bill needs a supplier');
  assert.equal(await status(buyer, 'POST', '/recurring', rent({ paidFromId: spend() })), 400);
  assert.equal(await status(buyer, 'POST', '/recurring', rent({ total: '0' })), 400);
  assert.equal(await status(buyer, 'POST', '/recurring', rent({ endDate: '2025-01-01' })), 400);
  assert.equal(await status(buyer, 'POST', '/recurring', bill({ kind: 'journal' })), 400);
  await seller.ok('DELETE', `/recurring/${id}`);
});

test('an expense above the limit waits for a second person, whoever set it up first', async () => {
  await boss.ok('PUT', '/approvals/limit', { limit: '10000' });
  const before = (await expenses()).length,
    big = await buyer.ok('POST', '/recurring', rent({ name: 'Big', total: '20000', startDate: '2026-05-01', endDate: '2026-05-31' }));
  assert.equal(await job.runDue('2026-05-01'), 1);
  assert.equal((await expenses()).length, before);
  const [w] = (await boss.ok('GET', '/approvals')).rows;
  assert.deepEqual([w.kind, w.amount], ['expense', '20000.00']);
  await boss.ok('POST', `/approvals/${w.id}/approve`, { note: null });
  assert.equal((await expenses()).filter((e: any) => e.total === '20000.00' && e.expense_date === '2026-05-01').length, 1);
  // The owner's own goes straight in, until someone else changes it.
  const mine = rent({ name: 'Mine', total: '30000', startDate: '2026-06-01' }),
    { id } = await boss.ok('POST', '/recurring', mine);
  assert.equal(await job.runDue('2026-06-01'), 1);
  assert.equal((await expenses()).filter((e: any) => e.total === '30000.00').length, 1);
  await buyer.ok('PUT', `/recurring/${id}`, { ...mine, total: '90000' });
  assert.equal(await job.runDue('2026-07-01'), 1);
  assert.equal((await expenses()).filter((e: any) => e.total === '90000.00').length, 0);
  assert.equal((await boss.ok('GET', '/approvals')).rows[0].amount, '90000.00');
  await boss.ok('DELETE', `/recurring/${id}`);
  await buyer.ok('DELETE', `/recurring/${big.id}`);
  await boss.ok('PUT', '/approvals/limit', { limit: null });
});

test('one that cannot be recorded says why, and shows on Home', async () => {
  await boss.ok('POST', '/recurring', rent({ name: 'Late', startDate: '2026-08-01' }));
  await boss.ok('PATCH', '/orgs/current', { name: 'boss Ltd', lockDate: '2026-08-31' });
  assert.equal(await job.runDue('2026-08-01'), 0);
  const r = (await boss.ok('GET', '/recurring')).find((x: any) => x.name === 'Late');
  assert.match(r.last_error, /closed/);
  const home = async (s: Session) => (await s.ok('GET', '/reports/dashboard?today=2026-08-01')).todo;
  assert.deepEqual([(await home(boss)).recurring_costs, (await home(boss)).recurring], [1, 0]);
  assert.equal((await home(seller)).recurring_costs, null);
  await boss.ok('DELETE', `/recurring/${r.id}`);
  await boss.ok('PATCH', '/orgs/current', { name: 'boss Ltd', lockDate: null });
});

test('sales by product and by customer agree with the profit and loss', async () => {
  const goods = (
    await boss.ok('POST', '/items', {
      kind: 'stock',
      name: 'Chair',
      sku: 'CH-1',
      salePrice: '100',
      purchasePrice: '60',
      incomeAccountId: account('4000'),
      expenseAccountId: account('5000'),
      taxRateId: vat,
      reorderLevel: '0',
      isActive: true,
    })
  ).id;
  const two = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Hotel' })).id,
    chair = (quantity: string, unitPrice = '100', o: object = {}) => line(unitPrice, { quantity, itemId: goods, taxRateId: vat, ...o });
  await doc(landlord, '2026-09-01', [{ ...chair('100', '60'), accountId: account('5000') }], { kind: 'bill' });
  const first = await doc(shop, '2026-09-10', [chair('10', '100', { discountPercent: '10' }), line('500')]);
  await doc(two, '2026-09-11', [chair('3')]);
  await doc(shop, '2026-09-12', [chair('2', '90')], { kind: 'credit_note', sourceId: first });
  const gone = await doc(two, '2026-09-13', [chair('5')]);
  await boss.ok('POST', `/documents/${gone}/void`, { date: '2026-10-02' });
  await doc(two, '2026-09-14', [line('10', { quantity: '3' })], { currency: 'USD', fxRate: '129.5' });

  const { p, c } = await ties('2026-09-01', '2026-09-30');
  const row = (r: any, name: string) => r.rows.find((x: any) => x.name === name);
  assert.deepEqual(
    [row(p, 'Chair').quantity, row(p, 'Chair').sales, row(p, 'Chair').cost, row(p, 'Chair').profit],
    ['16', '1520.00', '960.00', '560.00'],
  );
  const rest = p.rows.find((x: any) => !x.id);
  assert.deepEqual([rest.sales, rest.cost], ['4385.00', null], 'lines without a product stay together');
  assert.deepEqual([row(c, 'Shop').sales, row(c, 'Shop').invoices], ['1220.00', 1]);
  assert.deepEqual([row(c, 'Hotel').sales, row(c, 'Hotel').invoices], ['4685.00', 3]);
  assert.equal(p.rows[0].name, rest.name, 'the best comes first');
  // The void counts on the day it was made, so September does not change.
  const oct = await ties('2026-10-01', '2026-10-31');
  assert.deepEqual([oct.p.total, row(oct.p, 'Chair').quantity, row(oct.p, 'Chair').cost], ['-500.00', '-5', '-300.00']);
  assert.equal(oct.p.rows[0].share, null);
  await ties('2026-09-01', '2026-10-31');

  // A deposit is a sale once the final invoice is posted, and belongs to what was sold.
  const table = async () => row(await report('product', '2026-11-01', '2026-11-30'), 'Chair')?.sales;
  const quote = await doc(shop, '2026-11-01', [chair('7', '33.33'), line('1000.01'), chair('1', '0.05')], { kind: 'quote' });
  await boss.ok('POST', `/documents/${quote}/deposit`, { date: '2026-11-02', dueDays: 0, percent: 33 });
  assert.deepEqual([(await ties('2026-11-01', '2026-11-30')).p.rows, await table()], [[], undefined]);
  const final = (await boss.ok('POST', `/documents/${quote}/convert`, { date: '2026-11-20', dueDays: 0 })).id;
  await boss.ok('POST', `/documents/${final}/post`);
  const nov = await ties('2026-11-01', '2026-11-30');
  assert.equal(nov.p.total, '1233.37');
  assert.ok(Math.abs(Number(await table()) - 233.36) < 0.03, String(await table()));
  assert.equal(row(nov.c, 'Shop').invoices, 1, 'the job is one sale');
  await boss.ok('POST', `/documents/${final}/void`, { date: '2026-11-25' });
  assert.equal((await ties('2026-11-01', '2026-11-30')).p.total, '0.00');

  // Income entered by hand is shown apart, and not hidden.
  await boss.ok('POST', '/journal', {
    date: '2026-12-01',
    memo: 'Interest',
    lines: [
      { accountId: account('1000'), debit: '70', credit: '0' },
      { accountId: account('4000'), debit: '0', credit: '70' },
    ],
  });
  await ties('2026-12-01', '2026-12-31', '70.00');
  assert.equal(await status(seller, 'GET', '/reports/sales?by=product&from=2026-09-01&to=2026-09-30'), 403);
  assert.equal((await other.ok('GET', '/reports/sales?by=customer&from=2026-01-01&to=2026-12-31')).rows.length, 0);
});

test('sales for one branch', async () => {
  const place = (await boss.ok('POST', '/locations', { name: 'Thika' })).id;
  await doc(shop, '2027-01-10', [line('100')], { locationId: place });
  await doc(shop, '2027-01-10', [line('40')]);
  assert.equal((await ties('2027-01-01', '2027-01-31', '0.00', `&locationId=${place}`)).p.total, '100.00');
  assert.equal((await ties('2027-01-01', '2027-01-31', '0.00', '&locationId=main')).p.total, '40.00');
  assert.equal((await ties('2027-01-01', '2027-01-31')).p.total, '140.00');
});
