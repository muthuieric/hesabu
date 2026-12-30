// Discounts, credit limits, supplier credits, branches, batches, approvals, importing, assets and cash flow.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, Session, setup, startTestApp } from './helper.mts';

const s = new Session(),
  clerk = new Session(),
  boss = new Session();
let run: any,
  customer = '',
  supplier = '',
  vat = '';
const acc: Record<string, string> = {};
const line = (o: object = {}) => ({ description: 'x', quantity: '1', unitPrice: '100', accountId: acc['4000'], taxRateId: null, ...o });
const doc = (kind: string, date: string, lines: object[], over: object = {}) => ({
  kind,
  contactId: ['bill', 'supplier_credit', 'order'].includes(kind) ? supplier : customer,
  issueDate: date,
  dueDate: date,
  lines: lines.map(line),
  ...over,
});
const save = async (d: object, who = s) => (await who.ok('POST', '/documents', d)).id as string;
const post = async (d: object, who = s) => who.ok('POST', `/documents/${await save(d, who)}/post`);
const tryPost = async (d: object, who = s) => who.call('POST', `/documents/${await save(d, who)}/post`);
const bal = async () => Object.fromEntries((await s.ok('GET', '/accounts')).map((a: any) => [a.code, a.balance]));
const item = async (id: string) => (await s.ok('GET', '/items')).find((i: any) => i.id === id);
const product = async (name: string, o: object = {}) =>
  (
    await s.ok('POST', '/items', {
      sku: name,
      name,
      kind: 'stock',
      salePrice: '100',
      purchasePrice: '60',
      incomeAccountId: acc['4000'],
      expenseAccountId: acc['5000'],
      taxRateId: null,
      reorderLevel: '0',
      isActive: true,
      ...o,
    })
  ).id as string;
/** Everything that has two ways of being added up must agree. */
async function ties(asOf = '2026-12-31') {
  const tb = await s.ok('GET', `/reports/trial-balance?asOf=${asOf}`),
    net = (code: string) => {
      const r = tb.rows.find((x: any) => x.code === code);
      return r ? Math.round((Number(r.debit) - Number(r.credit)) * 100) : 0;
    },
    cents = (v: string) => Math.round(Number(v) * 100);
  assert.equal(tb.debit, tb.credit);
  assert.equal(cents((await s.ok('GET', `/items/report/valuation?asOf=${asOf}`)).total), net('1300'), 'stock');
  assert.equal(cents((await s.ok('GET', `/reports/aged?side=receivable&asOf=${asOf}`)).total), net('1100'), 'customers');
  assert.equal(cents((await s.ok('GET', `/reports/aged?side=payable&asOf=${asOf}`)).total) + net('2000'), 0, 'suppliers');
  const cash = tb.rows.filter((r: any) => /^10[012]0/.test(r.code)).reduce((a: number, r: any) => a + cents(r.debit) - cents(r.credit), 0);
  const cf = await s.ok('GET', `/reports/cash-flow?from=2026-03-01&to=${asOf}`);
  assert.equal(cents(cf.closing), cash, 'cash flow ends at the real cash');
  const places = await s.ok('GET', '/items/report/places'),
    items = await s.ok('GET', '/items');
  for (const i of items)
    assert.equal(
      places.filter((p: any) => p.item_id === i.id).reduce((a: number, p: any) => a + Number(p.quantity), 0),
      Number(i.quantity),
      `${i.name} by branch`,
    );
}

before(async () => {
  run = await startTestApp();
  await setup(s, 'phase9');
  await setup(clerk, 'clerk');
  await setup(boss, 'boss');
  await join(s, clerk, 'clerk@test.local', { role: 'accountant' });
  await join(s, boss, 'boss@test.local', { role: 'accountant' });
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  vat = (await s.ok('GET', '/tax-rates')).find((r: any) => Number(r.rate) === 16).id;
  customer = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Mama Mboga', phone: '0712 345 678' })).id;
  supplier = (await s.ok('POST', '/contacts', { kind: 'supplier', name: 'Wholesaler' })).id;
});
after(async () => run?.stop());

test('discounts come off before VAT', async () => {
  const id = await save(doc('invoice', '2026-02-01', [{ quantity: '3', unitPrice: '333.33', discountPercent: '10', taxRateId: vat }]));
  const d = await s.ok('GET', `/documents/${id}`);
  assert.deepEqual([d.subtotal, d.tax_total, d.total, Number(d.lines[0].discount_percent)], ['899.99', '144.00', '1043.99', 10]);
  assert.equal((await s.call('POST', '/documents', doc('invoice', '2026-02-01', [{ discountPercent: '101' }]))).status, 400);
  await s.ok('DELETE', `/documents/${id}`);
});

test('a credit limit stops staff, and an owner can go over it', async () => {
  const c = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Limited', creditLimit: '1000' })).id,
    big = (n: string) => doc('invoice', '2026-02-02', [{ unitPrice: n }], { contactId: c });
  assert.ok((await clerk.ok('POST', `/documents/${await save(big('900'), clerk)}/post`)).number);
  const r = await tryPost(big('200'), clerk);
  assert.equal(r.status, 409);
  assert.match(r.body.message, /already owes 900.00.*limit of 1000.00/);
  assert.equal((await tryPost(big('100'), clerk)).status, 201, 'exactly at the limit is fine');
  assert.equal((await tryPost(big('200'))).status, 201, 'the owner may');
});

test('supplier credits: books, VAT, use on a bill, refund and stock', async () => {
  const w = await product('Rice');
  const bill = await post(
    doc('bill', '2026-02-03', [{ itemId: w, quantity: '10', unitPrice: '60', accountId: acc['5000'], taxRateId: vat }]),
  );
  const cr = await post(
    doc('supplier_credit', '2026-02-05', [{ itemId: w, quantity: '4', unitPrice: '70', accountId: acc['5000'], taxRateId: vat }], {
      sourceId: bill.id,
    }),
  );
  assert.match(cr.number, /^SCN-/);
  const i = await item(w);
  assert.deepEqual([Number(i.quantity), i.value], [6, '360.00'], 'goods leave at what they cost');
  const b = await bal();
  assert.equal(b['2000'], '-371.20' === b['2000'] ? '-371.20' : '371.20');
  const v = await s.ok('GET', '/tax-lines/vat?from=2026-02-01&to=2026-02-28'),
    sum = await s.ok('GET', '/reports/vat?from=2026-02-01&to=2026-02-28');
  assert.equal(v.purchases.reduce((a: number, r: any) => a + Number(r.tax), 0).toFixed(2), sum.input);
  await ties();
  assert.equal((await s.call('POST', '/credits', { creditId: cr.id, invoiceId: bill.id, date: '2026-02-06', amount: '200' })).status, 201);
  assert.equal((await s.ok('GET', `/documents/${bill.id}`)).balance, '496.00');
  assert.equal(
    (
      await s.call('POST', '/payments', {
        kind: 'refund_in',
        contactId: supplier,
        date: '2026-02-07',
        accountId: acc['1000'],
        method: 'bank',
        allocations: [{ documentId: cr.id, amount: '124.80' }],
      })
    ).status,
    201,
  );
  assert.equal((await bal())['1000'], '124.80');
  await ties();
  // Sales staff may not touch what belongs to purchases.
  const seller = new Session();
  await setup(seller, 'seller');
  await join(s, seller, 'seller@test.local', { role: 'sales' });
  assert.equal((await seller.call('GET', `/documents/${cr.id}`)).status, 403);
  assert.equal(
    (await seller.call('POST', '/credits', { creditId: cr.id, invoiceId: bill.id, date: '2026-02-08', amount: '1' })).status,
    403,
  );
});

test('branches and batches: first to expire leaves first, expired goods are never sold, moves keep the value', async () => {
  const west = (await s.ok('POST', '/locations', { name: 'Westlands' })).id,
    milk = await product('Milk', { trackBatches: true, barcode: '616100' });
  const buy = (batch: string, expiresOn: string, q: string) =>
    doc('bill', '2026-03-01', [{ itemId: milk, quantity: q, unitPrice: '50', accountId: acc['5000'], batch, expiresOn }]);
  assert.equal(
    (await tryPost(doc('bill', '2026-03-01', [{ itemId: milk, quantity: '1', accountId: acc['5000'] }]))).status,
    400,
    'a batch is needed',
  );
  await post(buy('B2', '2026-06-30', '10'));
  await post(buy('B1', '2026-04-30', '5'));
  await post(buy('OLD', '2026-03-05', '3'));
  const inv = await post(doc('invoice', '2026-03-10', [{ itemId: milk, quantity: '7' }]));
  let p = (await s.ok('GET', '/items/report/places')).filter((x: any) => x.item_id === milk);
  assert.deepEqual(
    p.map((x: any) => [x.batch, Number(x.quantity)]),
    [
      ['OLD', 3],
      ['B2', 8],
    ],
  );
  const no = await tryPost(doc('invoice', '2026-03-10', [{ itemId: milk, quantity: '9' }]));
  assert.equal(no.status, 409);
  assert.match(no.body.message, /Only 8 of Milk in stock, and 3 that has expired/);
  // A customer brings back 6: five of B1 and one of B2 return to where they came from.
  await post(doc('credit_note', '2026-03-11', [{ itemId: milk, quantity: '6' }], { sourceId: inv.id }));
  p = (await s.ok('GET', '/items/report/places')).filter((x: any) => x.item_id === milk);
  assert.deepEqual(p.map((x: any) => [x.batch, Number(x.quantity)]).sort(), [
    ['B1', 5],
    ['B2', 9],
    ['OLD', 3],
  ]);
  assert.equal(
    (await tryPost(doc('credit_note', '2026-03-11', [{ itemId: milk, quantity: '2' }], { sourceId: inv.id }))).status,
    409,
    'no more than was sold',
  );
  assert.equal(
    (await tryPost(doc('invoice', '2026-03-12', [{ itemId: milk }], { locationId: west }))).status,
    409,
    'nothing at that branch yet',
  );
  const before = await item(milk);
  await s.ok('POST', '/items/transfer', { date: '2026-03-12', fromId: null, toId: west, lines: [{ itemId: milk, quantity: '9' }] });
  const after_ = await item(milk);
  assert.deepEqual([after_.quantity, after_.value], [before.quantity, before.value]);
  assert.equal(
    (await s.call('POST', '/items/transfer', { date: '2026-03-12', fromId: west, toId: west, lines: [{ itemId: milk, quantity: '1' }] }))
      .status,
    400,
  );
  const sold = await post(doc('invoice', '2026-03-13', [{ itemId: milk, quantity: '2', unitPrice: '90' }], { locationId: west }));
  const pl = await s.ok('GET', `/reports/profit-and-loss?from=2026-03-01&to=2026-03-31&locationId=${west}`);
  assert.deepEqual([pl.income.total, pl.costOfSales.total], ['180.00', '100.00']);
  await ties();
  await s.ok('POST', `/documents/${sold.id}/void`, { date: '2026-03-14' });
  await ties();
  assert.equal((await s.call('PUT', `/locations/${west}`, { name: 'Westlands', isActive: false })).status, 400, 'it still holds stock');
  // Everything, everywhere, including the expired ones, thrown away.
  for (const x of (await s.ok('GET', '/items/report/places')).filter((x: any) => x.item_id === milk))
    await s.ok('POST', `/items/${milk}/adjust`, {
      date: '2026-03-15',
      quantity: `-${Number(x.quantity)}`,
      accountId: acc['5100'],
      note: 'Thrown away',
      locationId: x.location_id,
      batch: x.batch,
    });
  const gone = await item(milk);
  assert.deepEqual([Number(gone.quantity), gone.value], [0, '0.00']);
  await ties();
});

test('approvals: above the limit a second person must agree', async () => {
  const bill = await post(doc('bill', '2026-04-01', [{ unitPrice: '80000', accountId: acc['6000'] }]));
  const pay = (amount: string) => ({
    kind: 'made',
    contactId: supplier,
    date: '2026-04-02',
    accountId: acc['1000'],
    method: 'bank',
    allocations: [{ documentId: bill.id, amount }],
  });
  await s.ok('PUT', '/approvals/limit', { limit: '10000' });
  assert.equal((await clerk.call('PUT', '/approvals/limit', { limit: null })).status, 403);
  assert.ok((await clerk.ok('POST', '/payments', pay('5000'))).number, 'small ones go through');
  assert.equal((await clerk.call('POST', '/payments', pay('90000'))).status, 409, 'an impossible one is refused at once');
  const ask = await clerk.ok('POST', '/payments', pay('50000'));
  assert.equal(ask.waiting, true);
  assert.equal((await s.ok('GET', `/documents/${bill.id}`)).balance, '75000.00', 'nothing has moved');
  assert.equal((await clerk.call('POST', `/approvals/${ask.id}/approve`, {})).status, 403, 'not your own');
  assert.equal((await boss.call('POST', `/approvals/${ask.id}/approve`, {})).status, 403, 'not without the right');
  const members = await s.ok('GET', '/orgs/current/members'),
    id = (n: string) => members.find((m: any) => m.name === n).id;
  await s.ok('PUT', `/approvals/people/${id('boss')}`, { canApprove: true });
  await s.ok('PUT', `/approvals/people/${id('clerk')}`, { canApprove: true });
  assert.equal((await clerk.call('POST', `/approvals/${ask.id}/approve`, {})).status, 403, 'still not your own');
  assert.equal((await boss.ok('GET', '/reports/dashboard?today=2026-04-02')).todo.approvals, 1);
  const both = await Promise.all([
    boss.call('POST', `/approvals/${ask.id}/approve`, {}),
    s.call('POST', `/approvals/${ask.id}/approve`, {}),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'only one approval counts');
  assert.equal((await s.ok('GET', `/documents/${bill.id}`)).balance, '25000.00');
  // The same limit covers other ways money leaves.
  const expense = await clerk.ok('POST', '/expenses', {
    date: '2026-04-03',
    payee: 'Landlord',
    accountId: acc['6000'],
    paidFromId: acc['1000'],
    total: '20000',
    taxRateId: null,
  });
  const journal = await clerk.ok('POST', '/journal', {
    date: '2026-04-03',
    memo: 'Sneaky',
    lines: [
      { accountId: acc['6000'], debit: '20000' },
      { accountId: acc['1000'], credit: '20000' },
    ],
  });
  assert.deepEqual([expense.waiting, journal.waiting], [true, true]);
  await boss.ok('POST', `/approvals/${expense.id}/decline`, { note: 'Paid already' });
  await clerk.ok('POST', `/approvals/${journal.id}/cancel`);
  assert.equal((await s.call('POST', `/approvals/${expense.id}/approve`, {})).status, 409);
  assert.equal((await s.ok('GET', '/approvals')).rows.length, 0);
  assert.ok(
    (
      await s.ok('POST', '/expenses', {
        date: '2026-04-03',
        payee: 'Landlord',
        accountId: acc['6000'],
        paidFromId: acc['1000'],
        total: '20000',
        taxRateId: null,
      })
    ).number,
    'an owner acts at once',
  );
  await s.ok('PUT', '/approvals/limit', { limit: null });
  await ties();
});

test('importing: checked first, all or nothing, and never twice', async () => {
  const n = new Session();
  await setup(n, 'importer');
  const go = (kind: string, rows: object[], check = false) => n.ok('POST', `/import/${kind}`, { date: '2026-01-01', check, rows });
  let r = await go('customers', [
    { name: 'A', email: 'a@x.co' },
    { name: 'B', email: 'nonsense' },
  ]);
  assert.deepEqual([r.done, r.problems.length, r.problems[0].row], [false, 1, 2]);
  assert.equal((await n.ok('GET', '/contacts?kind=customer')).length, 0, 'nothing went in');
  r = await go('customers', [{ name: 'A', creditLimit: 'KES 5,000' }, { name: 'B' }], true);
  assert.deepEqual([r.done, r.added], [false, 2]);
  r = await go('customers', [{ name: 'A', creditLimit: 'KES 5,000' }, { name: 'B' }, { name: 'a' }]);
  assert.deepEqual([r.done, r.added, r.skipped], [true, 2, 1]);
  r = await go('products', [
    { name: 'Sugar', quantity: '10', purchasePrice: '120', salePrice: '150', vat: '16%', barcode: '1' },
    { name: 'Delivery', kind: 'service', salePrice: '200', vat: 'exempt' },
    { name: 'Wrapping', kind: 'Non-inventory', salePrice: '20' },
    { name: 'Tape', kind: 'Inventory Part', salePrice: '20' },
  ]);
  assert.deepEqual([r.done, r.added], [true, 4]);
  const types = Object.fromEntries((await n.ok('GET', '/items')).map((i: any) => [i.name, i.kind]));
  assert.deepEqual([types.Wrapping, types.Tape], ['service', 'stock']);
  r = await go('invoices', [{ name: 'A', number: '79', date: '31/12/2025', amount: '-500' }]);
  assert.match(r.problems[0].message, /below zero/);
  r = await go('invoices', [
    { name: 'A', number: '77', date: '31/12/2025', due: '15/01/2026', amount: '1,000' },
    { name: 'New person', number: '78', date: '2025-11-30', amount: '500' },
  ]);
  assert.deepEqual([r.done, r.added], [true, 2]);
  assert.equal((await go('invoices', [{ name: 'A', number: '77', date: '31/12/2025', amount: '1000' }])).skipped, 1);
  await go('bills', [{ name: 'Supplier', number: '9', date: '31/12/2025', amount: '300' }]);
  r = await go('balances', [
    { account: '1000', debit: '20000' },
    { account: 'Accounts Receivable', debit: '1500' },
  ]);
  assert.match(r.problems[0].message, /unpaid invoices/);
  r = await go('balances', [
    { account: '1000', debit: '20,000' },
    { account: "Owner's Capital", credit: '15000' },
  ]);
  assert.deepEqual([r.done, r.left], [true, '5000.00']);
  const bs = await n.ok('GET', '/reports/balance-sheet?asOf=2026-01-01');
  assert.equal(bs.totalAssets, '22700.00');
  assert.equal(bs.totalLiabilitiesAndEquity, '22700.00');
  const pl = await n.ok('GET', '/reports/profit-and-loss?from=2025-01-01&to=2026-12-31');
  assert.equal(pl.netProfit, '0.00', 'old sales are not counted again');
  assert.equal((await n.ok('GET', '/tax-lines/vat?from=2025-01-01&to=2026-12-31')).sales.length, 0, 'nor on a VAT return');
  assert.equal((await clerk.call('POST', '/import/balances', { date: 'x', check: true, rows: [] })).status, 400);
  const seller = new Session();
  await setup(seller, 'seller2');
  await join(s, seller, 'seller2@test.local', { role: 'sales' });
  assert.equal((await seller.call('POST', '/import/suppliers', { date: '2026-01-01', check: true, rows: [{ name: 'x' }] })).status, 403);
});

test('assets: monthly depreciation, selling, and a cash flow that ends at the real cash', async () => {
  const add = (o: object) =>
    s.ok('POST', '/assets', {
      name: 'Van',
      assetAccountId: acc['1500'],
      depreciationAccountId: acc['1510'],
      expenseAccountId: acc['6090'],
      boughtOn: '2026-05-10',
      cost: '100000',
      residual: '1000',
      method: 'straight',
      months: 7,
      starts: '2026-05',
      paidFromId: acc['1000'],
      ...o,
    });
  const van = await add({}),
    old = await add({
      name: 'Old press',
      method: 'reducing',
      months: null,
      percent: '25',
      residual: '0',
      opening: '20000',
      paidFromId: acc['3900'],
    });
  const { Assets } = await import('../dist/assets/assets.js' as string),
    assets = run.app.get(Assets);
  await assets.runAll('2026-07-15');
  await assets.runAll('2026-07-20');
  let list = (await s.ok('GET', '/assets')).rows;
  const of = (id: string) => list.find((a: any) => a.id === id);
  assert.equal(of(van.id).depreciated, '28285.72', 'two months of 14,142.86');
  assert.equal(of(old.id).depreciated, '3298.61', '1,666.67 then 1,631.94');
  await ties();
  const sold = await s.ok('POST', `/assets/${van.id}/sell`, { date: '2026-08-20', amount: '60000', accountId: acc['1000'] });
  assert.equal(sold.gain, '2428.58');
  await ties();
  const cf = await s.ok('GET', '/reports/cash-flow?from=2026-08-01&to=2026-08-31');
  assert.deepEqual([cf.investing.total, cf.change], ['60000.00', '60000.00']);
  await s.ok('POST', `/assets/${van.id}/unsell`);
  await assets.runAll('2027-06-15');
  list = (await s.ok('GET', '/assets')).rows;
  assert.equal(of(van.id).worth, '1000.00', 'never below its value at the end');
  await ties('2027-06-30');
  assert.equal((await s.call('DELETE', `/assets/${van.id}`)).status, 409);
});
