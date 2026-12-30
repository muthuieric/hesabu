// Payroll loans and overtime, reminders, the till, plans and access keys.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';

const s = new Session(),
  clerk = new Session();
let run: any,
  sms: any,
  base = '',
  vat = '',
  widget = '';
const acc: Record<string, string> = {},
  texts: any[] = [];
const bal = async (who = s) => Object.fromEntries((await who.ok('GET', '/accounts')).map((a: any) => [a.code, a.balance]));
const admin = async (sql: string, args: unknown[] = []) => {
  const { Client } = require('pg'),
    c = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
};

before(async () => {
  sms = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const p = new URLSearchParams(raw);
      texts.push({ to: p.get('to'), message: p.get('message'), from: p.get('from'), key: q.headers.apikey });
      const bad = p.get('to') === '+254700000000';
      r.setHeader('content-type', 'application/json');
      r.end(
        JSON.stringify({
          SMSMessageData: {
            Message: 'Sent',
            Recipients: [{ statusCode: bad ? 403 : 101, status: bad ? 'InvalidPhoneNumber' : 'Success', number: p.get('to') }],
          },
        }),
      );
    });
  });
  await new Promise<void>((ok) => sms.listen(0, ok));
  process.env.SMS_BASE_URL = `http://127.0.0.1:${sms.address().port}`;
  process.env.APP_SECRET ??= 'x'.repeat(40);
  run = await startTestApp();
  base = run.base;
  await setup(s, 'phase10');
  await setup(clerk, 'clerk10');
  await join(s, clerk, 'clerk10@test.local', { role: 'sales' });
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  vat = (await s.ok('GET', '/tax-rates')).find((r: any) => Number(r.rate) === 16).id;
  widget = (
    await s.ok('POST', '/items', {
      sku: 'W',
      name: 'Soap',
      kind: 'stock',
      salePrice: '86.2069',
      purchasePrice: '50',
      incomeAccountId: acc['4000'],
      expenseAccountId: acc['5000'],
      taxRateId: vat,
      reorderLevel: '0',
      isActive: true,
      barcode: '6161',
    })
  ).id;
  await s.ok('POST', `/items/${widget}/adjust`, {
    date: '2026-01-01',
    quantity: '20',
    unitCost: '50',
    accountId: acc['3900'],
    note: 'Opening',
  });
});
after(async () => {
  await run?.stop();
  sms?.close();
});

test('payroll: overtime, advance, HELB, SACCO and the disability exemption', async () => {
  const person = async (staffNo: string, basic: string, o: object = {}) =>
    (
      await s.ok('POST', '/payroll/employees', {
        staffNo,
        name: `Person ${staffNo}`,
        idNumber: `1${staffNo}`,
        startDate: '2026-01-01',
        endDate: null,
        basic,
        personalRelief: true,
        paysNssf: true,
        insurancePremium: '0',
        payMethod: 'bank',
        items: [],
        ...o,
      })
    ).id;
  const a = await person('1', '45000'),
    b = await person('2', '200000', { taxExempt: '150000', exemptCertificate: 'PWD/1', exemptUntil: '2026-06-30' });
  const loan = (o: object) => s.call('POST', '/payroll/loans', { employeeId: a, starts: '2026-06', ...o });
  assert.equal(
    (await loan({ kind: 'advance', name: 'Advance', total: '5000', monthly: '3000', date: '2026-06-02', paidFromId: acc['1000'] })).status,
    201,
  );
  assert.equal((await loan({ kind: 'helb', name: 'HELB', reference: 'H/9', monthly: '2000' })).status, 201);
  assert.equal((await loan({ kind: 'loan', name: 'Loan', monthly: '1' })).status, 400, 'a loan needs an amount and a source');
  assert.equal((await bal())['1270'], '5000.00');
  const start = async (period: string) => (await s.ok('POST', '/payroll/runs', { period, wageAccountId: acc['6010'] })).id;
  const june = await start('2026-06');
  let r = await s.ok('GET', `/payroll/runs/${june}`);
  const one = r.slips.find((x: any) => x.employee_id === a),
    two = r.slips.find((x: any) => x.employee_id === b);
  assert.equal(one.deductions, '5000.00');
  // 200,000 less NSSF 6,480, SHIF 5,500 and levy 3,000 is 185,020. The first 150,000 is free of tax.
  assert.deepEqual([two.exempt, two.taxable], ['150000.00', '35020.00']);
  // 45,000 / 225 = 200 an hour. Ten hours at one and a half times, four at twice.
  const items = [
    ...one.items,
    { kind: 'earning', name: 'Overtime', amount: '999999', hours: '10', times: '1.5' },
    { kind: 'earning', name: 'Sunday', hours: '4', times: '2' },
  ];
  await s.ok('PUT', `/payroll/runs/${june}/payslips/${one.id}`, { basic: '45000', items });
  r = await s.ok('GET', `/payroll/runs/${june}`);
  assert.equal(r.slips.find((x: any) => x.id === one.id).gross, '49600.00', 'the amount typed by the browser is ignored');
  assert.equal(
    (await s.call('PUT', `/payroll/runs/${june}/payslips/${two.id}`, { basic: '200000', items: one.items })).status,
    400,
    "nobody pays someone else's loan",
  );
  await s.ok('POST', `/payroll/runs/${june}/post`);
  assert.deepEqual([(await bal())['1270'], (await bal())['2260']], ['2000.00', '2000.00']);
  const left = async () => (await s.ok('GET', '/payroll/loans')).find((l: any) => l.kind === 'advance').balance;
  assert.equal(await left(), '2000.00');
  await admin(`UPDATE organizations SET created_at = '2026-01-01' WHERE id = $1`, [s.org]);
  const duty = (await s.ok('GET', '/taxes/calendar?today=2026-07-01')).find((d: any) => d.tax === 'helb');
  assert.deepEqual([duty.due, duty.amount], ['2026-07-15', '2000.00']);
  const f = await fetch(`${base}/api/payroll/runs/${june}/files/helb`, { headers: { cookie: s.cookie, 'x-org-id': s.org } });
  assert.match(await f.text(), /"11","Person 1","1","H\/9","2000.00"/);
  const july = await start('2026-07');
  r = await s.ok('GET', `/payroll/runs/${july}`);
  assert.equal(r.slips.find((x: any) => x.employee_id === a).deductions, '4000.00', 'only the 2,000 left of the advance');
  assert.equal(r.slips.find((x: any) => x.employee_id === b).exempt, '0.00', 'the certificate has expired');
  // Paid back in cash meanwhile: posting must not take it twice.
  const id = (await s.ok('GET', '/payroll/loans')).find((l: any) => l.kind === 'advance').id;
  await s.ok('POST', `/payroll/loans/${id}/repay`, { date: '2026-07-10', amount: '1500', accountId: acc['1000'] });
  assert.equal((await s.call('POST', `/payroll/runs/${july}/post`)).status, 409);
  await s.ok('POST', `/payroll/runs/${july}/refresh`);
  await s.ok('POST', `/payroll/runs/${july}/post`);
  assert.deepEqual([await left(), (await bal())['1270']], ['0.00', '0.00']);
  await s.ok('POST', `/payroll/runs/${july}/void`, { date: '2026-07-31' });
  assert.deepEqual([await left(), (await bal())['1270']], ['500.00', '500.00'], 'a void puts it back');
  const p9 = await s.ok('GET', '/payroll/p9?year=2026');
  assert.equal(p9.find((x: any) => x.staff_no === '2').chargeable, '35020.00');
  assert.equal((await clerk.call('GET', '/payroll/loans')).status, 403);
});

test('reminders: once a step, never at the wrong time, and never to people who said no', async () => {
  const person = async (name: string, o: object) => (await s.ok('POST', '/contacts', { kind: 'customer', name, ...o })).id,
    invoice = async (contactId: string, dueDate: string) => {
      const d = await s.ok('POST', '/documents', {
        kind: 'invoice',
        contactId,
        issueDate: '2026-05-01',
        dueDate,
        lines: [{ description: 'x', quantity: '1', unitPrice: '1000', accountId: acc['4100'], taxRateId: null }],
      });
      await s.ok('POST', `/documents/${d.id}/post`);
      return d.id;
    };
  const wanjiku = await person('Wanjiku', { phone: '0712 345 678' }),
    quiet = await person('Quiet', { phone: '0722 000 000', noReminders: true }),
    wrong = await person('Wrong', { phone: '0700 000 000' });
  const id = await invoice(wanjiku, '2026-05-20');
  await invoice(quiet, '2026-05-20');
  await invoice(wrong, '2026-05-20');
  await invoice(wanjiku, '2026-01-10' < '2026-05-01' ? '2026-05-01' : '');
  const { Reminders } = await import('../dist/reminders/reminders.js' as string),
    job = run.app.get(Reminders);
  const set = { isActive: true, days: [1, -3, 7], byEmail: false, bySms: true };
  assert.equal((await s.call('PUT', '/reminders/settings', set)).status, 400, 'SMS is not connected');
  assert.equal((await clerk.call('PUT', '/reminders/settings', set)).status, 403);
  await s.ok('PUT', '/reminders/sms', { username: 'duka', apiKey: 'k'.repeat(30), sender: 'DUKA' });
  await s.ok('PUT', '/reminders/settings', set);
  assert.ok(!JSON.stringify(await s.ok('GET', '/reminders/settings')).includes('kkkk'), 'the key never comes back');
  assert.ok(!JSON.stringify(await admin('SELECT * FROM sms_settings')).includes('kkkk'), 'and is not readable in the database');
  await job.runAll('2026-05-16');
  assert.equal(texts.length, 0);
  await job.runAll('2026-05-17');
  await job.runAll('2026-05-17');
  assert.deepEqual(
    texts.map((t) => t.to).sort(),
    ['+254700000000', '+254700000000', '+254712345678'],
    'once to Wanjiku, and a failed one is tried again',
  );
  const first = texts.find((t) => t.to === '+254712345678');
  assert.match(first.message, /INV-\d+ from phase10 Ltd for KES 1,000.00 is due on 20 May 2026/);
  assert.equal(first.from, 'DUKA');
  await job.runAll('2026-05-17');
  await job.runAll('2026-05-17');
  assert.equal(texts.length, 4, 'three tries, then it stops');
  await job.runAll('2026-05-21');
  assert.match(texts.at(-1).message + texts.at(-2).message, /was due on/);
  const n = texts.length;
  await job.runAll('2026-06-15');
  assert.equal(texts.length, n, 'long missed steps are skipped');
  await s.ok('POST', '/payments', {
    kind: 'received',
    contactId: wanjiku,
    date: '2026-05-22',
    accountId: acc['1000'],
    method: 'mpesa',
    allocations: [{ documentId: id, amount: '1000' }],
  });
  assert.equal((await s.call('POST', `/reminders/${id}`, { channel: 'sms', message: 'x' })).status, 400, 'a paid invoice needs none');
});

test('the till: exact change, one sale however often it is sent, and an honest count', async () => {
  const till = (await s.ok('POST', '/till', { name: 'Counter 1', cashAccountId: acc['1020'], mpesaAccountId: acc['1010'] })).id;
  assert.equal((await clerk.call('POST', '/till', { name: 'Mine', cashAccountId: acc['1020'] })).status, 403);
  const shift = (await clerk.ok('POST', '/till/shifts', { tillId: till, float: '1000' })).id;
  assert.equal((await clerk.call('POST', '/till/shifts', { tillId: till, float: '1' })).status, 409, 'already open');
  const list = await clerk.ok('GET', `/till/items?tillId=${till}`);
  assert.deepEqual(
    Object.keys(list[0]).sort(),
    ['barcode', 'id', 'kind', 'name', 'quantity', 'sale_price', 'sku', 'tax_rate'],
    'no costs on the till',
  );
  const sale = (o: object = {}) => ({
    id: randomUUID(),
    shiftId: shift,
    method: 'cash',
    tendered: '500',
    total: '300.00',
    lines: [{ itemId: widget, quantity: '3', unitPrice: '86.2069' }],
    ...o,
  });
  const first = sale();
  const same = await Promise.all([1, 2, 3].map(() => clerk.call('POST', '/till/sales', first)));
  assert.ok(
    same.every((r) => r.status === 201),
    JSON.stringify(same.map((r) => r.body)),
  );
  assert.equal(new Set(same.map((r) => r.body.id)).size, 1);
  assert.equal(same.filter((r) => !r.body.again).length, 1);
  const i = (await s.ok('GET', '/items')).find((x: any) => x.id === widget);
  assert.equal(Number(i.quantity), 17);
  assert.equal((await clerk.call('POST', '/till/sales', sale({ total: '299.00' }))).status, 409, 'the total must agree');
  assert.equal((await clerk.call('POST', '/till/sales', sale({ tendered: '100' }))).status, 400);
  assert.equal((await clerk.call('POST', '/till/sales', sale({ method: 'card' }))).status, 400, 'no card machine here');
  assert.equal(
    (await clerk.call('POST', '/till/sales', sale({ lines: [{ itemId: widget, quantity: '100', unitPrice: '1' }], total: '116.00' })))
      .status,
    409,
    'not enough stock',
  );
  await clerk.ok('POST', '/till/sales', sale({ method: 'mpesa', reference: 'SFX1', tendered: null }));
  const done = await clerk.ok('POST', `/till/shifts/${shift}/close`, { counted: '1080', paidOut: '200' });
  assert.deepEqual([done.expected, done.difference, done.mpesa, done.sales], ['1100.00', '-20.00', '300.00', 2]);
  const b = await bal();
  assert.deepEqual([b['1020'], b['1010'], b['6085']], ['280.00', '300.00', '20.00']);
  assert.equal((await clerk.call('POST', '/till/sales', sale())).status, 409, 'closed');
  const tb = await s.ok('GET', '/reports/trial-balance?asOf=2027-12-31');
  assert.equal(tb.debit, tb.credit);
});

test('access keys: only what the key allows, never an owner, and gone when removed', async () => {
  const k = await s.ok('POST', '/keys', { password: 'a-long-password', name: 'Shop website', can: { sales: 'edit', stock: 'view' } });
  assert.match(k.key, /^hk_[\w-]{43}$/);
  assert.ok(!JSON.stringify(await admin('SELECT * FROM api_keys')).includes(k.key.slice(8, 30)));
  assert.ok(!JSON.stringify(await s.ok('GET', '/keys')).includes(k.key));
  const use = (method: string, path: string, body?: object, key = k.key, more = {}) =>
    fetch(`${base}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...more },
      body: body && JSON.stringify(body),
    });
  assert.equal((await use('GET', '/documents?kind=invoice')).status, 200);
  assert.equal((await use('POST', '/contacts', { kind: 'customer', name: 'From the website' })).status, 201);
  assert.equal((await use('GET', '/items')).status, 200);
  for (const [m, p] of [
    ['GET', '/payroll/employees'],
    ['GET', '/journal'],
    ['POST', '/items'],
    ['GET', '/keys'],
    ['POST', '/export'],
    ['PATCH', '/orgs/current'],
    ['GET', '/auth/me'],
    ['POST', '/orgs'],
    ['GET', '/operator/billing'],
    ['PUT', '/approvals/limit'],
  ])
    assert.ok([401, 403].includes((await use(m, p, m === 'GET' ? undefined : {})).status), `${m} ${p}`);
  assert.equal((await use('GET', '/items', undefined, `hk_${'a'.repeat(43)}`)).status, 401);
  // The business comes from the key, whatever the header says.
  const other = new Session();
  await setup(other, 'otherbiz');
  const names = await (await use('GET', '/contacts?kind=customer', undefined, k.key, { 'x-org-id': other.org })).json();
  assert.ok(names.some((c: any) => c.name === 'From the website'));
  await s.ok('DELETE', `/keys/${k.id}`);
  assert.equal((await use('GET', '/items')).status, 401);
  assert.equal((await clerk.call('GET', '/keys')).status, 403);
});

test('plans: a trial, paying by M-Pesa, and read-only when it runs out', async () => {
  const op = new Session();
  await setup(op, 'operator');
  await admin(`UPDATE users SET is_operator = (email = 'operator@test.local')`);
  assert.equal((await s.call('GET', '/operator/billing')).status, 403);
  assert.equal((await s.ok('GET', '/billing')).state, 'free', 'off by default');
  assert.equal(
    (await op.call('PUT', '/operator/billing/settings', { password: 'a-long-password', isOn: true, trialDays: 14, graceDays: 5 })).status,
    400,
    'a plan is needed first',
  );
  const plan = (await op.ok('POST', '/operator/billing/plans', { name: 'Monthly', price: '1500', months: 1 })).id;
  await op.ok('PUT', '/operator/billing/settings', {
    password: 'a-long-password',
    isOn: true,
    trialDays: 14,
    graceDays: 5,
    howToPay: 'Paybill 123',
    billingOrgId: op.org,
  });
  assert.equal((await s.ok('GET', '/billing')).state, 'free', 'businesses from before are not cut off');
  const c = new Session();
  await setup(c, 'newbiz');
  let b = await c.ok('GET', '/billing');
  assert.deepEqual([b.state, b.daysLeft >= 13 && b.daysLeft <= 14, b.howToPay], ['trial', true, 'Paybill 123']);
  const seen = await op.ok('GET', '/operator/billing');
  assert.ok(seen.businesses.some((x: any) => x.name === 'newbiz Ltd' && x.code === b.code));
  assert.ok(!JSON.stringify(seen).includes('Wanjiku'), 'the operator sees no customers of anyone');
  await admin(`UPDATE subscriptions SET ends_on = current_date - 5 WHERE org_id = $1`, [c.org]);
  assert.equal((await c.call('POST', '/contacts', { kind: 'customer', name: 'x' })).status, 201, 'days of grace');
  await admin(`UPDATE subscriptions SET ends_on = current_date - 6 WHERE org_id = $1`, [c.org]);
  assert.equal((await c.call('POST', '/contacts', { kind: 'customer', name: 'y' })).status, 402);
  assert.equal((await c.call('GET', '/contacts?kind=customer')).status, 200, 'reading still works');
  assert.notEqual(
    (await c.call('POST', '/export', { password: 'a-long-password' }).catch(() => ({ status: 200 }))).status,
    402,
    'so does taking your data',
  );
  // Nobody can extend themselves.
  assert.equal(
    (await c.call('POST', `/operator/billing/businesses/${c.org}/paid`, { planId: plan, amount: '0', paidOn: '2026-01-01' })).status,
    403,
  );
  const db = run.appDb;
  await db.query('BEGIN');
  await db.query(`SELECT set_config('app.org_id', $1, true), set_config('app.role', 'owner', true)`, [c.org]);
  assert.equal((await db.query(`UPDATE subscriptions SET ends_on = '2099-01-01'`)).rowCount, 0);
  await db.query('ROLLBACK');
  const receipt = async (org: string, ref: string, amount: number, code: string) =>
    (await admin('SELECT subscription_receipt($1,$2,$3,$4,current_date) AS ok', [org, ref, amount, code]))[0].ok;
  assert.equal(await receipt(c.org, b.code, 1500, 'A1'), false, 'money sent to anyone else does nothing');
  assert.equal(await receipt(op.org, b.code, 1499, 'A2'), false, 'too little');
  assert.equal(await receipt(op.org, ` ${b.code.toLowerCase()} `, 1500, 'A3'), true);
  assert.equal(await receipt(op.org, b.code, 1500, 'A3'), false, 'the same payment counts once');
  b = await c.ok('GET', '/billing');
  assert.equal(b.state, 'paid');
  assert.ok(b.daysLeft >= 28, `${b.daysLeft}`);
  assert.equal((await c.call('POST', '/contacts', { kind: 'customer', name: 'y' })).status, 201);
  await op.ok('POST', `/operator/billing/businesses/${s.org}/paid`, {
    planId: plan,
    amount: '1500',
    reference: 'CASH-1',
    paidOn: '2026-12-01',
  });
  await op.ok('PUT', `/operator/billing/businesses/${s.org}`, { mode: 'free' });
  assert.equal((await s.ok('GET', '/billing')).state, 'free');
});
