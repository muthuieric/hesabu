import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Session, setup, startTestApp, join } from './helper.mts';

const eric = new Session(),
  other = new Session();
const acc: Record<string, string> = {},
  rate: Record<string, string> = {};
let customer = '',
  supplier = '';

const invoice = (over: object = {}, lines?: object[]) => ({
  kind: 'invoice',
  contactId: customer,
  issueDate: '2026-03-10',
  dueDate: '2026-04-09',
  lines: lines ?? [{ description: 'Website', quantity: '1', unitPrice: '100000', accountId: acc['4100'], taxRateId: rate['VAT 16%'] }],
  ...over,
});
const post = async (doc: object) => eric.ok('POST', `/documents/${(await eric.ok('POST', '/documents', doc)).id}/post`);
const balance = async (code: string) => (await eric.ok('GET', '/accounts')).find((a: any) => a.code === code).balance;
async function booksBalance() {
  const tb = await eric.ok('GET', '/reports/trial-balance?asOf=2030-12-31');
  assert.equal(tb.debit, tb.credit);
  const bs = await eric.ok('GET', '/reports/balance-sheet?asOf=2030-12-31');
  assert.equal(bs.totalAssets, bs.totalLiabilitiesAndEquity);
}

let run: any, appDb: any;
before(async () => {
  run = await startTestApp();
  appDb = run.appDb;
  await setup(eric, 'eric');
  await setup(other, 'other');
  for (const a of await eric.ok('GET', '/accounts')) acc[a.code] = a.id;
  for (const r of await eric.ok('GET', '/tax-rates')) rate[r.name] = r.id;
  customer = (await eric.ok('POST', '/contacts', { kind: 'customer', name: 'Acacia' })).id;
  supplier = (await eric.ok('POST', '/contacts', { kind: 'supplier', name: 'Jirani' })).id;
});
after(() => run?.stop());

test('an invoice posts to receivables, income and VAT', async () => {
  assert.equal((await post(invoice())).number, 'INV-00001');
  assert.equal(await balance('1100'), '116000.00');
  assert.equal(await balance('4100'), '100000.00');
  assert.equal(await balance('2100'), '16000.00');
  await booksBalance();
});

test('drafts do not touch the ledger, and can be edited and deleted', async () => {
  const before = await balance('1100');
  const { id } = await eric.ok('POST', '/documents', invoice());
  await eric.ok('PUT', `/documents/${id}`, invoice({ reference: 'PO-9' }));
  assert.equal((await eric.ok('GET', `/documents/${id}`)).reference, 'PO-9');
  assert.equal(await balance('1100'), before);
  await eric.ok('DELETE', `/documents/${id}`);
  assert.equal((await eric.call('GET', `/documents/${id}`)).status, 404);
});

test('money rounds exactly, half up, per line', async () => {
  const { id } = await eric.ok(
    'POST',
    '/documents',
    invoice({}, [
      { description: 'a', quantity: '3', unitPrice: '0.335', accountId: acc['4000'], taxRateId: rate['VAT 16%'] }, // 1.005 -> 1.01, tax 0.1616 -> 0.16
      { description: 'b', quantity: '1', unitPrice: '0.1', accountId: acc['4000'], taxRateId: null },
      { description: 'c', quantity: '1', unitPrice: '0.2', accountId: acc['4000'], taxRateId: null },
    ]),
  );
  const d = await eric.ok('GET', `/documents/${id}`);
  assert.deepEqual([d.subtotal, d.tax_total, d.total], ['1.31', '0.16', '1.47']);
  await eric.ok('DELETE', `/documents/${id}`);
});

test('payments: part payment, no overpaying, void restores the balance', async () => {
  const { id } = await post(invoice());
  const pay = (amount: string) => ({
    kind: 'received',
    contactId: customer,
    date: '2026-03-20',
    accountId: acc['1010'],
    method: 'mpesa',
    reference: 'TEST1',
    allocations: [{ documentId: id, amount }],
  });
  const p = await eric.ok('POST', '/payments', pay('50000'));
  assert.equal(await balance('1010'), '50000.00');
  assert.equal((await eric.ok('GET', `/documents/${id}`)).balance, '66000.00');
  assert.equal((await eric.call('POST', '/payments', pay('66000.01'))).status, 409);
  assert.equal((await eric.call('POST', `/documents/${id}/void`, { date: '2026-03-21' })).status, 409);
  await eric.ok('POST', `/payments/${p.id}/void`, { date: '2026-03-21' });
  assert.equal(await balance('1010'), '0.00');
  assert.equal((await eric.ok('GET', `/documents/${id}`)).balance, '116000.00');
  assert.equal((await eric.call('POST', `/payments/${p.id}/void`, { date: '2026-03-21' })).status, 409);
  await booksBalance();
});

test('two payments at the same moment cannot overpay', async () => {
  const { id } = await post(invoice());
  const body = {
    kind: 'received',
    contactId: customer,
    date: '2026-03-20',
    accountId: acc['1000'],
    method: 'bank',
    allocations: [{ documentId: id, amount: '116000' }],
  };
  const rs = await Promise.all(Array.from({ length: 6 }, () => eric.call('POST', '/payments', body)));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  assert.equal(await balance('1000'), '116000.00');
});

test('posting the same draft twice at once posts it once', async () => {
  const { id } = await eric.ok('POST', '/documents', invoice());
  const rs = await Promise.all([1, 2, 3].map(() => eric.call('POST', `/documents/${id}/post`)));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
});

test('bills and expenses post to payables, bank and VAT on purchases', async () => {
  const b = await post({
    kind: 'bill',
    contactId: supplier,
    issueDate: '2026-03-05',
    dueDate: '2026-04-05',
    lines: [{ description: 'Rent', quantity: '1', unitPrice: '40000', accountId: acc['6000'], taxRateId: rate['VAT 16%'] }],
  });
  assert.equal(await balance('2000'), '46400.00');
  await eric.ok('POST', '/payments', {
    kind: 'made',
    contactId: supplier,
    date: '2026-03-25',
    accountId: acc['1000'],
    method: 'bank',
    allocations: [{ documentId: b.id, amount: '46400' }],
  });
  assert.equal(await balance('2000'), '0.00');
  await eric.ok('POST', '/expenses', {
    date: '2026-03-12',
    payee: 'Shop',
    paidFromId: acc['1000'],
    accountId: acc['6050'],
    taxRateId: rate['VAT 16%'],
    total: '1000',
  });
  assert.equal(await balance('6050'), '862.07');
  assert.equal(await balance('1200'), '6537.93');
  await booksBalance();
});

test('voiding an invoice cancels it with a reversal and keeps the history', async () => {
  const before = await balance('4100');
  const { id } = await post(invoice());
  await eric.ok('POST', `/documents/${id}/void`, { date: '2026-04-01' });
  assert.equal(await balance('4100'), before);
  assert.equal((await eric.ok('GET', `/documents/${id}`)).status, 'void');
  const march = await eric.ok('GET', '/reports/vat?from=2026-03-01&to=2026-03-31');
  const april = await eric.ok('GET', '/reports/vat?from=2026-04-01&to=2026-04-30');
  assert.equal(april.output, '-16000.00');
  assert.ok(Number(march.output) > 0);
});

test('manual journals must balance and cannot touch receivables', async () => {
  const j = (lines: object[]) => eric.call('POST', '/journal', { date: '2026-03-01', memo: 'Capital', lines });
  assert.equal(
    (
      await j([
        { accountId: acc['1000'], debit: '500' },
        { accountId: acc['3000'], credit: '499.99' },
      ])
    ).status,
    400,
  );
  assert.equal(
    (
      await j([
        { accountId: acc['1100'], debit: '500' },
        { accountId: acc['3000'], credit: '500' },
      ])
    ).status,
    400,
  );
  const good = await j([
    { accountId: acc['1000'], debit: '500' },
    { accountId: acc['3000'], credit: '500' },
  ]);
  assert.equal(good.status, 201);
  await eric.ok('POST', `/journal/${good.body.id}/reverse`, { date: '2026-03-02' });
  assert.equal((await eric.call('POST', `/journal/${good.body.id}/reverse`, { date: '2026-03-02' })).status, 409);
  await booksBalance();
});

test('profit moves to earlier years in the balance sheet', async () => {
  const y1 = await eric.ok('GET', '/reports/balance-sheet?asOf=2026-12-31');
  const y2 = await eric.ok('GET', '/reports/balance-sheet?asOf=2027-01-01');
  assert.equal(y1.equity.thisYearEarnings, y2.equity.earlierEarnings);
  assert.equal(y2.equity.thisYearEarnings, '0.00');
  assert.equal(y1.equity.total, y2.equity.total);
});

test("one business cannot see or use another one's data", async () => {
  assert.equal((await other.call('GET', '/accounts', undefined, eric.org)).status, 403);
  assert.equal((await other.ok('GET', '/documents?kind=invoice')).total, 0);
  const id = (await eric.ok('GET', '/documents?kind=invoice')).rows[0].id;
  assert.equal((await other.call('GET', `/documents/${id}`)).status, 404);
  const mine = (await other.ok('GET', '/accounts')).find((a: any) => a.code === '1000').id;
  const r = await other.call('POST', '/journal', {
    date: '2026-03-01',
    memo: 'x',
    lines: [
      { accountId: mine, debit: '5' },
      { accountId: acc['3000'], credit: '5' },
    ],
  });
  assert.equal(r.status, 400);
});

test('viewers cannot change anything, and strangers get nothing', async () => {
  {
    const own = other.org;
    await join(eric, other, 'other@test.local', { role: 'viewer' });
    other.org = own;
  }
  assert.equal((await other.call('GET', '/accounts', undefined, eric.org)).status, 200);
  assert.equal((await other.call('POST', '/documents', invoice(), eric.org)).status, 403);
  await eric.ok('POST', '/orgs/current/members', { email: 'other@test.local', role: 'accountant' });
  assert.equal((await other.call('PATCH', '/orgs/current', { name: 'Hijack', lockDate: null }, eric.org)).status, 403);
  const id = (await eric.ok('GET', '/orgs/current/members')).find((m: any) => m.email === 'other@test.local').id;
  await eric.ok('DELETE', `/orgs/current/members/${id}`);
  assert.equal((await other.call('GET', '/accounts', undefined, eric.org)).status, 403);
  assert.equal((await new Session().call('GET', '/accounts', undefined, eric.org)).status, 401);
});

test('the database itself refuses bad entries, even with the application bypassed', async () => {
  const me = (await eric.ok('GET', '/auth/me')).user.id;
  const attempt = async (sql: (q: (s: string, a?: any[]) => Promise<any>) => Promise<unknown>) => {
    await appDb.query('BEGIN');
    try {
      await appDb.query(`SELECT set_config('app.org_id', $1, true)`, [eric.org]);
      await sql((s, a) => appDb.query(s, a));
      await appDb.query('COMMIT');
      return 'allowed';
    } catch (e: any) {
      await appDb.query('ROLLBACK');
      return e.code;
    }
  };
  const entry = `INSERT INTO journal_entries (org_id, entry_no, entry_date, memo, source_type, created_by) VALUES ($1, $2, '2026-01-01', 'hack', 'manual', $3) RETURNING id`;
  const line = 'INSERT INTO journal_lines (org_id, entry_id, line_no, account_id, debit, credit) VALUES ($1,$2,$3,$4,$5,$6)';
  assert.equal(
    await attempt(async (q) => {
      const id = (await q(entry, [eric.org, 90001, me])).rows[0].id;
      await q(line, [eric.org, id, 1, acc['1000'], 100, 0]);
      await q(line, [eric.org, id, 2, acc['3000'], 0, 99]);
    }),
    'HB003',
  );
  assert.equal(await attempt((q) => q(entry, [eric.org, 90002, me])), 'HB003');
  const old = (await eric.ok('GET', '/journal')).rows[0].id;
  assert.equal(await attempt((q) => q(line, [eric.org, old, 50, acc['1000'], 5, 0])), 'HB002');
  assert.equal(await attempt((q) => q('UPDATE journal_lines SET debit = 1')), '42501');
  assert.equal(await attempt((q) => q('DELETE FROM journal_entries')), '42501');
  assert.equal(await attempt((q) => q(`UPDATE documents SET total = total + 1, subtotal = subtotal + 1 WHERE status = 'posted'`)), 'HB002');
  assert.equal(await attempt((q) => q(entry, [other.org, 1, me])), '42501');
  // With no business set, nothing is visible at all.
  assert.equal((await appDb.query('SELECT count(*)::int AS n FROM journal_lines')).rows[0].n, 0);
});

test('closed periods stay closed', async () => {
  await eric.ok('PATCH', '/orgs/current', { name: 'eric Ltd', lockDate: '2026-03-31' });
  const r = await eric.call('POST', '/expenses', {
    date: '2026-03-31',
    payee: 'Late',
    paidFromId: acc['1000'],
    accountId: acc['6050'],
    taxRateId: null,
    total: '10',
  });
  assert.equal(r.status, 409);
  await eric.ok('POST', '/expenses', {
    date: '2026-04-01',
    payee: 'On time',
    paidFromId: acc['1000'],
    accountId: acc['6050'],
    taxRateId: null,
    total: '10',
  });
});

test('bad input is rejected clearly, and wrong passwords fail', async () => {
  assert.equal((await eric.call('POST', '/documents', invoice({ issueDate: '2026-02-30' }))).status, 400);
  assert.equal((await eric.call('POST', '/documents', invoice({ dueDate: '2026-01-01' }))).status, 400);
  assert.equal((await eric.call('POST', '/documents', invoice({ contactId: supplier }))).status, 400);
  assert.equal((await eric.call('GET', '/reports/trial-balance?asOf=nope')).status, 400);
  assert.equal((await new Session().call('POST', '/auth/login', { email: 'eric@test.local', password: 'wrong' })).status, 401);
  await eric.ok('POST', '/auth/logout');
  assert.equal((await eric.call('GET', '/accounts')).status, 401);
});
