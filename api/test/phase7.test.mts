import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { require, Session, setup, startTestApp } from './helper.mts';
const { duties, workingDays, payBy } = require('../dist/taxes/calendar.js'),
  { computePayslip, ratesFor } = require('../dist/payroll/rates.js'),
  { names, phone } = require('../dist/payroll/returns.js'),
  { months } = require('../dist/payroll/leave.js');

const boss = new Session(),
  other = new Session(),
  acc: Record<string, string> = {};
let run: any,
  vat = '',
  zero = '',
  customer = '',
  supplier = '',
  cost = '',
  invoice = '',
  payrollRun = '',
  people: any[] = [];
const token = (link: string) => /\/invite#([\w-]{43})$/.exec(link)![1];
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const raw = async (path: string, s = boss) => {
  const r = await fetch(`${run.base}/api${path}`, { headers: { cookie: s.cookie, 'x-org-id': s.org } });
  return { status: r.status, type: r.headers.get('content-type'), body: Buffer.from(await r.arrayBuffer()) };
};
const line = (o: object = {}) => ({ description: 'Goods', quantity: '1', unitPrice: '1000', accountId: acc['4000'], taxRateId: vat, ...o });
const doc = async (kind: string, date: string, lines: object[], over: object = {}, post = true) => {
  const buy = ['bill', 'order'].includes(kind);
  const d = await boss.ok('POST', '/documents', {
    kind,
    contactId: buy ? supplier : customer,
    issueDate: date,
    dueDate: date,
    lines: lines.map((l) => line({ accountId: buy ? cost : acc['4000'], ...l })),
    ...over,
  });
  if (post) await boss.ok('POST', `/documents/${d.id}/post`);
  return d.id;
};

before(async () => {
  run = await startTestApp();
  await setup(boss, 'boss');
  await setup(other, 'other');
  process.env.OPEN_SIGNUP = 'false';
  await run.appDb.query(`UPDATE users SET is_operator = true WHERE email = 'boss@test.local'`);
  for (const a of await boss.ok('GET', '/accounts')) acc[a.code] = a.id;
  cost = (await boss.ok('GET', '/accounts')).find((a: any) => a.type === 'expense' && !a.system_key).id;
  for (const r of await boss.ok('GET', '/tax-rates')) {
    if (r.name === 'VAT 16%') vat = r.id;
    if (r.name === 'Zero-rated') zero = r.id;
  }
  customer = (await boss.ok('POST', '/contacts', { kind: 'customer', name: 'Duka Moja', taxPin: 'P051234567A' })).id;
  supplier = (await boss.ok('POST', '/contacts', { kind: 'supplier', name: 'Jengo', taxPin: 'P059999999B' })).id;
});
after(async () => {
  await run?.stop();
});

test('nobody gets in without an invitation', async () => {
  const x = new Session();
  assert.equal(await status(x, 'POST', '/auth/register', { name: 'X', email: 'x@test.local', password: 'a-long-password' }), 403);
  assert.equal(await status(x, 'POST', '/auth/register', { name: 'X', password: 'a-long-password', token: 'a'.repeat(43) }), 400);
  assert.deepEqual(await x.ok('GET', '/auth/options'), { openSignUp: false, contact: null, operator: null, address: null, plans: [] });
});
test('an owner invites staff: the link fixes the email and role, and works once', async () => {
  const r = await boss.ok('POST', '/orgs/current/members', { email: 'Amina@test.local', role: 'sales' });
  assert.equal(r.emailed, false);
  const t = token(r.link);
  assert.equal((await run.appDb.query('SELECT count(*)::int AS n FROM invitations')).rows[0].n, 0, 'hidden without a business');
  assert.equal((await boss.ok('GET', '/orgs/current/invites'))[0].role_name, 'Sales');
  const a = new Session();
  assert.deepEqual(await a.ok('POST', '/auth/invite', { token: t }), {
    email: 'amina@test.local',
    business: 'boss Ltd',
    invitedBy: 'boss',
    hasAccount: false,
  });
  assert.equal(
    await status(a, 'POST', '/auth/register', { name: 'Amina', password: 'short', token: t }),
    400,
    'a weak password does not use the link up',
  );
  const u = await a.ok('POST', '/auth/register', {
    name: 'Amina',
    email: 'someone-else@test.local',
    password: 'a-long-password',
    token: t,
  });
  assert.equal(u.email, 'amina@test.local', 'the invited address counts, not the typed one');
  const me = await a.ok('GET', '/auth/me');
  assert.equal(me.orgs[0].role, 'sales');
  assert.equal(me.user.mayCreate, false);
  assert.equal(await status(a, 'POST', '/orgs', { name: 'Side business' }), 403, 'staff cannot open businesses');
  assert.equal(await status(new Session(), 'POST', '/auth/register', { name: 'B', password: 'a-long-password', token: t }), 400);
  const race = token((await boss.ok('POST', '/orgs/current/members', { email: 'race@test.local', role: 'viewer' })).link),
    all = await Promise.all(
      [1, 2, 3].map(() => status(new Session(), 'POST', '/auth/register', { name: 'R', password: 'a-long-password', token: race })),
    );
  assert.equal(all.filter((s) => s === 201).length, 1);
});
test('invitations can be replaced, cancelled and expire, and belong to one business', async () => {
  const one = token((await boss.ok('POST', '/orgs/current/members', { email: 'late@test.local', role: 'viewer' })).link),
    two = token((await boss.ok('POST', '/orgs/current/members', { email: 'late@test.local', role: 'payroll' })).link),
    x = new Session();
  assert.equal(await status(x, 'POST', '/auth/invite', { token: one }), 400);
  assert.equal(await status(x, 'POST', '/auth/invite', { token: two }), 200);
  const id = (await boss.ok('GET', '/orgs/current/invites'))[0].id;
  assert.deepEqual(await other.ok('GET', '/orgs/current/invites'), []);
  await other.ok('DELETE', `/orgs/current/invites/${id}`);
  assert.equal(await status(x, 'POST', '/auth/invite', { token: two }), 200, 'another business cannot cancel it');
  await boss.ok('DELETE', `/orgs/current/invites/${id}`);
  assert.equal(await status(x, 'POST', '/auth/register', { name: 'L', password: 'a-long-password', token: two }), 400);
  assert.equal(
    await status(boss, 'POST', '/orgs/current/members', {
      email: 'z@test.local',
      role: 'custom',
      roleId: '00000000-0000-4000-8000-000000000000',
    }),
    400,
  );
});
test('only the operator invites new businesses', async () => {
  assert.equal(await status(other, 'POST', '/operator/invites', { email: 'new@test.local' }), 403);
  assert.equal(await status(other, 'GET', '/operator/invites'), 403);
  const t = token((await boss.ok('POST', '/operator/invites', { email: 'new@test.local' })).link),
    n = new Session();
  assert.equal((await n.ok('POST', '/auth/invite', { token: t })).business, null);
  await n.ok('POST', '/auth/register', { name: 'New', password: 'a-long-password', token: t });
  assert.equal((await n.ok('GET', '/auth/me')).user.mayCreate, true);
  assert.ok((await n.ok('POST', '/orgs', { name: 'New Ltd' })).id);
  assert.deepEqual(await boss.ok('POST', '/operator/invites', { email: 'amina@test.local' }), { already: true });
});
test('the command line makes the first operator', async () => {
  // Not the kind that blocks: on a busy computer the server's open connections would time out meanwhile.
  const say = async (...a: string[]) =>
      (await promisify(execFile)('node', ['dist/auth/invite-cli.js', ...a], { env: process.env })).stdout.toString(),
    t = token((await say('first@test.local', '--operator')).trim().split('\n').at(-1)!),
    f = new Session();
  await f.ok('POST', '/auth/register', { name: 'First', password: 'a-long-password', token: t });
  const u = (await f.ok('GET', '/auth/me')).user;
  assert.equal(u.operator, true);
  assert.equal(u.mayCreate, true);
  assert.match(await say('amina@test.local'), /can now add a business/);
  assert.equal((await run.appDb.query(`SELECT is_operator FROM users WHERE email = 'amina@test.local'`)).rows[0].is_operator, false);
});
test('someone who already has an account can accept, but only their own invitation', async () => {
  const email = 'early@test.local',
    link = (await boss.ok('POST', '/orgs/current/members', { email, role: 'viewer' })).link;
  await run.appDb.query(
    `INSERT INTO users (name, email, password_hash) SELECT 'Early', $1, password_hash FROM users WHERE email = 'boss@test.local'`,
    [email],
  );
  assert.equal(await status(other, 'POST', '/auth/invite/accept', { token: token(link) }), 403);
  const e = new Session();
  await e.ok('POST', '/auth/login', { email, password: 'a-long-password' });
  assert.equal((await e.ok('POST', '/auth/invite/accept', { token: token(link) })).orgId, boss.org);
  assert.equal((await e.ok('GET', '/auth/me')).orgs.length, 1);
});

test('dates: working days, weekends and every kind of return', () => {
  assert.equal(workingDays('2026-12-24', 5), '2026-12-31');
  assert.equal(workingDays('2026-12-26', 1), '2026-12-28');
  assert.equal(payBy('2027-01-09'), '2027-01-08', 'a Saturday');
  assert.equal(payBy('2026-12-20'), '2026-12-18', 'a Sunday');
  const f = {
    taxes: ['vat', 'instalment'],
    payroll: true,
    yearStart: 1,
    since: '2026-01-01',
    employed: () => true,
    pay: new Map([['2026-11-01', { kra: '10.00', nssf: '2.00', shif: '3.00' }]]),
    vat: new Map([
      ['2026-11-01', '160.00'],
      ['2026-12-01', '-5.00'],
    ]),
    sales: new Map([['2026-11-01', '200000.00']]),
    withheld: [{ date: '2026-12-10', wht: '50.00', vat: '0.00' }],
    filed: new Map([['vat|2026-11-01', { filed_on: '2026-12-18', reference: 'KRA1' }]]),
  };
  const d = duties(f, '2026-12-01', '2027-01-31'),
    get = (t: string, p: string) => d.find((x: any) => x.tax === t && x.period === p);
  assert.deepEqual([get('paye', '2026-11-01').due, get('paye', '2026-11-01').amount], ['2026-12-09', '10.00']);
  assert.equal(get('paye', '2026-12-01').amount, null, 'not posted yet');
  assert.deepEqual([get('vat', '2026-11-01').due, get('vat', '2026-11-01').filed_on], ['2026-12-20', '2026-12-18']);
  assert.match(get('vat', '2026-12-01').note, /credit/);
  assert.deepEqual([get('wht', '2026-12-10').due, get('wht', '2026-12-10').amount], ['2026-12-17', '50.00']);
  assert.deepEqual([get('instalment', '2026-12-01').due, get('instalment', '2026-12-01').label], ['2026-12-20', 'Fourth instalment']);
  const spring = duties(f, '2027-04-01', '2027-06-30');
  assert.deepEqual(
    spring.filter((x: any) => /^income|^instal/.test(x.tax)).map((x: any) => [x.tax, x.due]),
    [
      ['instalment', '2027-04-20'],
      ['income_balance', '2027-04-30'],
      ['instalment', '2027-06-20'],
      ['income_return', '2027-06-30'],
    ],
  );
  const july = duties({ ...f, yearStart: 7 }, '2026-10-01', '2026-12-31');
  assert.deepEqual(
    july.filter((x: any) => /^income|^instal/.test(x.tax)).map((x: any) => [x.tax, x.due]),
    [
      ['instalment', '2026-10-20'],
      ['income_balance', '2026-10-31'],
      ['instalment', '2026-12-20'],
      ['income_return', '2026-12-31'],
    ],
  );
  const tot = duties({ ...f, taxes: ['tot'], payroll: false }, '2026-12-01', '2026-12-31');
  assert.deepEqual(
    tot.map((x: any) => [x.tax, x.amount, x.due]).filter((x: any) => x[0] === 'tot'),
    [['tot', '3000.00', '2026-12-20']],
  );
  assert.equal(
    duties({ ...f, since: '2026-12-01' }, '2026-12-01', '2027-01-31').some((x: any) => x.period < '2026-12-01'),
    false,
    'nothing from before the business joined',
  );
});
test('the tax-free pension limit is the lowest of three, as on the P9', () => {
  const slip = (basic: string, pension: string) =>
    computePayslip(
      { basic, items: [{ kind: 'pension', name: 'P', amount: pension }], personalRelief: true, paysNssf: true, insurancePremium: '0' },
      ratesFor('2026-12'),
    );
  assert.equal(slip('50000', '20000').taxable, '32875.00', '30% of pay: 50,000 - 15,000 - 1,375 - 750');
  assert.equal(slip('50000', '5000').taxable, '39875.00', 'what was paid');
  assert.equal(slip('200000', '40000').taxable, '161500.00', 'the fixed 30,000');
});
test('names, phone numbers and months', () => {
  assert.deepEqual(names('Mary Atieno Odhiambo'), { surname: 'Odhiambo', others: 'Mary Atieno' });
  for (const p of ['0712 345 678', '+254712345678', '254712345678', 'M-Pesa 0712-345-678']) assert.equal(phone(p), '254712345678');
  assert.equal(phone('0112345678'), '254112345678');
  assert.equal(phone('KCB 0123456789012'), null);
  assert.equal(months('2026-01-15', '2026-12-14'), 10);
  assert.equal(months('2026-01-15', '2026-12-15'), 11);
});

test('payroll files, P9 cards and the calendar agree with the books', async () => {
  const person = (staffNo: string, name: string, over: object) =>
    boss.ok('POST', '/payroll/employees', {
      staffNo,
      name,
      idNumber: '01234567',
      kraPin: 'A123456789B',
      nssfNo: '200',
      shaNo: 'CR1',
      startDate: '2026-01-01',
      endDate: null,
      basic: '60000',
      personalRelief: true,
      paysNssf: true,
      insurancePremium: '1000',
      payMethod: 'bank',
      payDetails: 'KCB 0123456789012',
      items: [],
      ...over,
    });
  await person('1', 'Mary Atieno Odhiambo', { items: [{ kind: 'pension', name: 'Pension', amount: '4000' }] });
  await person('2', '=HYPERLINK("x") Kamau', { payMethod: 'mpesa', payDetails: '0712 345 678', basic: '25000' });
  for (const p of ['2026-11', '2026-12']) {
    payrollRun = (await boss.ok('POST', '/payroll/runs', { period: p, wageAccountId: cost })).id;
    if (p === '2026-11') assert.equal((await raw(`/payroll/runs/${payrollRun}/files/nssf`)).status, 400, 'only after posting');
    await boss.ok('POST', `/payroll/runs/${payrollRun}/post`);
  }
  const n = await raw(`/payroll/runs/${payrollRun}/files/nssf`);
  assert.match(n.type!, /spreadsheetml/);
  writeFileSync('/tmp/hesabu-nssf.xlsx', n.body);
  const bank = (await raw(`/payroll/runs/${payrollRun}/files/bank`)).body.toString(),
    mpesa = (await raw(`/payroll/runs/${payrollRun}/files/mpesa`)).body.toString(),
    paye = (await raw(`/payroll/runs/${payrollRun}/files/paye`)).body.toString();
  assert.match(bank, /Odhiambo/);
  assert.doesNotMatch(bank, /Kamau/);
  assert.match(mpesa, /"254712345678","'=HYPERLINK/);
  assert.equal(paye.trim().split('\r\n').length, 3);
  assert.match(paye, /"A123456789B","Mary Atieno Odhiambo","Resident","No","60000.00"/);
  const run0 = await boss.ok('GET', `/payroll/runs/${payrollRun}`),
    p9 = await boss.ok('GET', '/payroll/p9?year=2026'),
    mary = p9.find((x: any) => x.staff_no === '1'),
    slip = run0.slips.find((s: any) => s.employee.staff_no === '1');
  assert.equal(mary.count, 2);
  assert.equal(Number(mary.chargeable), 2 * Number(slip.taxable));
  assert.equal(Number(mary.tax), 2 * Number(slip.paye));
  const [A, , , D, , E2, , F, G, , , J, K, L, M, N, O] = mary.totals.map(Number);
  assert.equal(A, D);
  assert.ok(Math.abs(D - J - K) < 0.005 && Math.abs(L - M - N - O) < 0.005 && Math.abs(J - (E2 + F + G)) < 0.005);
  assert.equal(N, 300, '15% of 1,000, twice');
  const card = await raw(`/payroll/p9/${mary.id}/pdf?year=2026`);
  assert.equal(card.type, 'application/pdf');
  writeFileSync('/tmp/hesabu-p9.pdf', card.body);
  assert.equal((await raw(`/payroll/p9/${mary.id}/pdf?year=2025`)).status, 404);
  await run.appDb.query('SELECT 1');
  const cal = await boss.ok('GET', '/taxes/calendar?today=2027-01-05'),
    t = run0.totals;
  const due = cal.find((d: any) => d.tax === 'paye' && d.period === '2026-12-01');
  assert.equal(due.due, '2027-01-09');
  assert.equal(Number(due.amount).toFixed(2), (Number(t.paye) + Number(t.ahl) + Number(t.employer_ahl) + Number(t.nita)).toFixed(2));
  assert.ok((await boss.ok('GET', '/reports/dashboard?today=2027-01-05')).todo.taxes.some((x: any) => /PAYE/.test(x.name)));
  await boss.ok('PUT', '/taxes/calendar', { tax: 'paye', period: '2026-12-01', filedOn: '2027-01-05', reference: 'KRA99' });
  assert.ok(
    !(await boss.ok('GET', '/reports/dashboard?today=2027-01-05')).todo.taxes.some(
      (x: any) => /PAYE/.test(x.name) && x.label === 'December 2026',
    ),
  );
  const sally = new Session();
  await sally.ok('POST', '/auth/login', { email: 'amina@test.local', password: 'a-long-password' });
  sally.org = boss.org;
  for (const p of ['/payroll/p9?year=2026', '/leave?today=2026-12-01', '/taxes/calendar?today=2026-12-01'])
    assert.equal(await status(sally, 'GET', p), 403);
  assert.deepEqual((await sally.ok('GET', '/reports/dashboard?today=2027-01-05')).todo.taxes, []);
});
test('leave: 1.75 days a month, no overlaps, no more days than there are', async () => {
  const list = async (today: string) => (await boss.ok('GET', `/leave?today=${today}`)).people,
    [mary] = await list('2026-12-31');
  assert.equal(mary.earned, '19.25');
  const add = (o: object) =>
    boss.call('POST', '/leave', { employeeId: mary.id, kind: 'annual', starts: '2026-08-03', ends: '2026-08-07', days: '5', ...o });
  assert.equal((await add({})).status, 201);
  assert.equal((await add({ starts: '2026-08-07', ends: '2026-08-08', days: '1' })).status, 400);
  assert.equal((await add({ starts: '2026-09-01', ends: '2026-09-02', days: '3' })).status, 400);
  assert.equal((await add({ starts: '2025-09-01', ends: '2025-09-02', days: '1' })).status, 400);
  assert.equal((await add({ kind: 'sick', starts: '2026-10-01', ends: '2026-10-01', days: '0.5' })).status, 201);
  assert.deepEqual([(await list('2026-12-31'))[0].balance, Number((await list('2026-12-31'))[0].sick)], ['14.25', 0.5]);
  await boss.ok('PUT', `/leave/terms/${mary.id}`, { days: '24', from: '2026-07-01', opening: '3' });
  assert.equal((await list('2026-12-31'))[0].balance, '8.00', '3 + 5 months of 2 - 5 taken');
  assert.equal(await status(boss, 'PUT', `/leave/terms/${mary.id}`, { days: '24', from: '2020-01-01', opening: '0' }), 400);
});

test('purchase orders stay out of the books, and turn into bills', async () => {
  const id = await doc('order', '2026-05-01', [{ quantity: '10' }], { dueDate: '2026-05-10' }),
    o = await boss.ok('GET', `/documents/${id}`);
  assert.equal(o.number, 'LPO-00001');
  assert.equal(o.entry_id, null);
  assert.equal(o.status, 'issued');
  const pdf = await raw(`/documents/${id}/pdf`);
  assert.equal(pdf.type, 'application/pdf');
  assert.match((await boss.ok('GET', `/documents/${id}/email`)).message, /eTIMS invoice/);
  const b1 = (await boss.ok('POST', `/documents/${id}/convert`, { date: '2026-05-11', dueDays: 30 })).id,
    b2 = (await boss.ok('POST', `/documents/${id}/convert`, { date: '2026-05-20', dueDays: 30 })).id,
    bill = await boss.ok('GET', `/documents/${b1}`);
  assert.equal(bill.kind, 'bill');
  assert.equal(bill.source_number, 'LPO-00001');
  assert.equal((await boss.ok('GET', `/documents/${id}`)).bills.length, 2);
  assert.equal(await status(boss, 'POST', `/documents/${id}/decline`), 409);
  await boss.ok('DELETE', `/documents/${b2}`);
  const sally = new Session();
  await sally.ok('POST', '/auth/login', { email: 'amina@test.local', password: 'a-long-password' });
  sally.org = boss.org;
  for (const p of [`/documents/${id}`, `/documents/${id}/pdf`, '/documents?kind=order']) assert.equal(await status(sally, 'GET', p), 403);
  await boss.ok('POST', `/documents/${b1}/post`);
});
test('delivery notes show no prices', async () => {
  invoice = await doc('invoice', '2026-06-02', [{ description: 'Desk', quantity: '7', unitPrice: '1234.56' }]);
  const r = await raw(`/documents/${invoice}/delivery-note`);
  assert.equal(r.type, 'application/pdf');
  writeFileSync('/tmp/hesabu-delivery.pdf', r.body);
  const text = execFileSync('pdftotext', ['-layout', '/tmp/hesabu-delivery.pdf', '-']).toString();
  assert.match(text, /Desk\s+7/);
  assert.doesNotMatch(text, /1,?234|8,?641/);
  assert.equal((await raw(`/documents/${await doc('quote', '2026-06-02', [{}])}/delivery-note`)).status, 400);
});
test('a statement follows the ledger, voids included', async () => {
  const gone = await doc('invoice', '2026-06-05', [{}]);
  await boss.ok('POST', `/documents/${gone}/void`, { date: '2026-06-06' });
  await boss.ok('POST', '/payments', {
    kind: 'received',
    contactId: customer,
    date: '2026-06-20',
    accountId: acc['1000'],
    method: 'mpesa',
    reference: 'QX1',
    allocations: [{ documentId: invoice, amount: '5000' }],
  });
  const s = await boss.ok('GET', `/contacts/${customer}/statement?from=2026-06-01&to=2026-06-30`);
  assert.deepEqual(
    s.rows.map((r: any) => [r.charged, r.paid]),
    [
      ['10024.63', null],
      ['1160.00', null],
      [null, '1160.00'],
      [null, '5000.00'],
    ],
  );
  assert.equal(s.closing, '5024.63');
  assert.equal(s.closing, (await boss.ok('GET', '/contacts?kind=customer'))[0].balance);
  const later = await boss.ok('GET', `/contacts/${customer}/statement?from=2026-07-01&to=2026-07-31`);
  assert.equal(later.opening, '5024.63');
  assert.equal(later.rows.length, 0);
  assert.ok((await boss.ok('GET', `/contacts/${supplier}/statement?from=2026-01-01&to=2026-12-31`)).closing > '0');
  const pdf = await raw(`/contacts/${customer}/statement/pdf?from=2026-06-01&to=2026-06-30`);
  writeFileSync('/tmp/hesabu-statement.pdf', pdf.body);
  assert.equal(pdf.type, 'application/pdf');
  assert.equal(await status(other, 'GET', `/contacts/${customer}/statement?from=2026-06-01&to=2026-06-30`), 404);
});
test('VAT lines add up to the VAT summary, and costs without eTIMS are found', async () => {
  const cn = await doc('credit_note', '2026-06-10', [{ unitPrice: '100' }]);
  await doc('invoice', '2026-06-11', [{ unitPrice: '500', taxRateId: zero }]);
  const b = await doc('bill', '2026-06-12', [{ unitPrice: '3000' }], { etimsNo: 'KRACU01/12' }),
    late = await doc('bill', '2026-06-13', [{ unitPrice: '700' }], { reference: 'J-9' });
  const exp = async (o: object) =>
    (
      await boss.ok('POST', '/expenses', {
        date: '2026-06-14',
        payee: 'Shell',
        accountId: cost,
        paidFromId: acc['1000'],
        total: '1160',
        taxRateId: vat,
        supplierPin: 'P051234567A',
        ...o,
      })
    ).id;
  const e = await exp({}),
    gone = await exp({ payee: 'Oops' });
  await boss.ok('POST', `/expenses/${gone}/void`, { date: '2026-06-30' });
  const range = 'from=2026-06-01&to=2026-06-30',
    l = await boss.ok('GET', `/tax-lines/vat?${range}`),
    v = await boss.ok('GET', `/reports/vat?${range}`),
    add = (rows: any[]) => rows.reduce((a, r) => a + Math.round(Number(r.tax) * 100), 0) / 100;
  assert.equal(add(l.sales), Number(v.output));
  assert.equal(add(l.purchases), Number(v.input));
  assert.ok(l.sales.some((r: any) => r.id === cn && r.net === '-100.00'));
  assert.ok(l.sales.some((r: any) => r.rate_name === 'Zero-rated' && r.net === '500.00'));
  assert.equal(l.purchases.find((r: any) => r.id === b).their_number, 'KRACU01/12');
  assert.equal(l.sales[0].tax_pin, 'P051234567A');
  const missing = async () => (await boss.ok('GET', `/tax-lines/without-etims?${range}`)).map((r: any) => [r.id, r.etims_exempt]);
  assert.deepEqual(new Set((await missing()).map((r: any) => r[0])), new Set([late, e]));
  await boss.ok('PUT', `/tax-lines/etims/bill/${late}`, { number: 'KRACU01/13', exempt: false });
  await boss.ok('PUT', `/tax-lines/etims/expense/${e}`, { number: null, exempt: true });
  assert.deepEqual(await missing(), [[e, true]]);
  assert.equal(await status(other, 'PUT', `/tax-lines/etims/bill/${late}`, { number: 'x', exempt: false }), 404);
  assert.equal(await status(boss, 'PUT', '/orgs/current/taxes', { taxes: ['vat', 'tot'] }), 400);
  await boss.ok('PUT', '/orgs/current/taxes', { taxes: ['tot'] });
  assert.deepEqual((await boss.ok('GET', '/auth/me')).orgs.find((o: any) => o.id === boss.org).taxes, ['tot']);
});
