// Payroll, withholding tax, M-Pesa and eTIMS. Safaricom and KRA are played by a small server in this file.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp, join } from './helper.mts';

const s = new Session(),
  viewer = new Session();
const acc: Record<string, string> = {},
  rate: Record<string, string> = {};
let run: any,
  fake: any,
  customer = '',
  supplier = '',
  hook = '',
  calls: { path: string; body: any; headers: any }[] = [];
// What the pretend servers answer. Tests change these.
const prompts = new Map<string, string>(); // checkout id -> ResultCode
const kra = { mode: 'ok' as 'ok' | 'down' | 'reject', lastNo: 0, signed: new Map<number, any>() };

const sale = (price: string, over: object = {}, tax = 'VAT 16%') => ({
  kind: 'invoice',
  contactId: customer,
  issueDate: '2026-11-01',
  dueDate: '2026-11-30',
  lines: [{ description: 'Design', quantity: '1', unitPrice: price, accountId: acc['4100'], taxRateId: rate[tax] ?? null }],
  ...over,
});
const post = async (d: object) => s.ok('POST', `/documents/${(await s.ok('POST', '/documents', d)).id}/post`);
const doc = (id: string) => s.ok('GET', `/documents/${id}`);
const bal = async (code: string) => (await s.ok('GET', '/accounts')).find((a: any) => a.code === code).balance;
const job = (cls: string) => run.app.get(require(`../dist/${cls.toLowerCase()}/${cls.toLowerCase()}.js`)[cls]);
const later = () =>
  run.admin(
    `UPDATE mpesa_requests SET created_at = created_at - interval '4 minutes' WHERE status = 'pending'; UPDATE etims_submissions SET next_try = now()`,
  );

before(async () => {
  fake = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const path = q.url!.split('?')[0],
        body = raw ? JSON.parse(raw) : null,
        send = (o: object, code = 200) => {
          r.writeHead(code, { 'content-type': 'application/json' });
          r.end(JSON.stringify(o));
        };
      calls.push({ path, body, headers: q.headers });
      if (path === '/oauth/v1/generate')
        return q.headers.authorization === `Basic ${Buffer.from('key:secret').toString('base64')}`
          ? send({ access_token: 't', expires_in: '3599' })
          : send({}, 400);
      if (path === '/mpesa/stkpush/v1/processrequest') {
        const id = `ws_${prompts.size + 1}`;
        prompts.set(id, '');
        hook = body.CallBackURL.match(/hooks\/([\w-]+)/)[1];
        return send({ ResponseCode: '0', CheckoutRequestID: id });
      }
      if (path === '/mpesa/stkpushquery/v1/query') {
        const c = prompts.get(body.CheckoutRequestID);
        return c
          ? send({ ResponseCode: '0', ResultCode: c, ResultDesc: 'x' })
          : send({ errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }, 500);
      }
      if (path === '/mpesa/c2b/v2/registerurl') return send({ ResponseCode: '0' });
      // KRA
      if (kra.mode === 'down') return r.destroy();
      if (path === '/selectInitOsdcInfo')
        return send({ resultCd: '000', resultMsg: 'ok', data: { info: { cmcKey: 'very-secret', sdcId: 'KRACU0100000001' } } });
      if (q.headers.cmckey !== 'very-secret' || q.headers.tin !== 'P123456789A')
        return send({ resultCd: '901', resultMsg: 'Not a valid device' });
      if (path === '/selectItemClsList')
        return send({
          resultCd: '000',
          resultMsg: 'ok',
          data: {
            itemClsList: [
              { itemClsCd: '8014150000', itemClsNm: 'Market research' },
              { itemClsCd: '8211150000', itemClsNm: 'Graphic design' },
            ],
          },
        });
      if (path === '/saveItem') return send({ resultCd: '000', resultMsg: 'ok', data: null });
      if (path === '/saveTrnsSalesOsdc') {
        if (kra.mode === 'reject') return send({ resultCd: '910', resultMsg: 'Request parameter error' });
        if (body.invcNo !== kra.lastNo + 1) return send({ resultCd: '921', resultMsg: `expected ${kra.lastNo + 1}` });
        kra.lastNo = body.invcNo;
        kra.signed.set(body.invcNo, body);
        return send({
          resultCd: '000',
          resultMsg: 'ok',
          data: {
            curRcptNo: body.invcNo,
            totRcptNo: body.invcNo,
            intrlData: 'TE68SLA234J5EAV3N56988LJQ7',
            rcptSign: 'V249J39CFJ48HE2W',
            sdcDateTime: '20261101101500',
          },
        });
      }
      send({}, 404);
    });
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  process.env.DARAJA_BASE_URL = process.env.ETIMS_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.APP_SECRET = 'x'.repeat(40);
  process.env.MPESA_ADDRESSES = '127.0.0.1, 10.0.0.0/8';
  process.env.PUBLIC_URL = 'https://books.example.test';
  run = await startTestApp();
  const { Client } = require('pg');
  const admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  run.admin = (sql: string) => admin.query(sql);
  run.closeAdmin = () => admin.end();
  await setup(s, 'wanjiku');
  await setup(viewer, 'viewer');
  await join(s, viewer, 'viewer@test.local', { role: 'viewer' });
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  for (const r of await s.ok('GET', '/tax-rates')) rate[r.name] = r.id;
  customer = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa', taxPin: 'P987654321Z' })).id;
  supplier = (await s.ok('POST', '/contacts', { kind: 'supplier', name: 'Consultant', taxPin: 'A111111111B' })).id;
  await s.ok('POST', '/journal', {
    date: '2026-01-01',
    memo: 'Capital',
    lines: [
      { accountId: acc['1000'], debit: '5000000' },
      { accountId: acc['3000'], credit: '5000000' },
    ],
  });
});
after(async () => {
  await run?.closeAdmin();
  await run?.stop();
  fake?.close();
});

/* ------------------------------------------------------------ payroll */
test('PAYE matches published worked examples, and limits and floors apply', () => {
  const { computePayslip, ratesFor } = require('../dist/payroll/rates.js');
  const pay = (basic: string, period = '2026-10', over: object = {}) =>
    computePayslip({ basic, items: [], personalRelief: true, paysNssf: true, insurancePremium: '0', ...over }, ratesFor(period));
  const a = pay('80000'); // gsyncd.com, checked October 2026
  assert.deepEqual(
    [a.nssf, a.shif, a.ahl, a.taxable, a.tax, a.paye, a.net],
    ['4800.00', '2200.00', '1200.00', '71800.00', '16323.35', '13923.35', '57876.65'],
  );
  const b = pay('100000'); // paybillke.com: 21,708 less 2,400
  assert.equal(b.paye, '19308.35');
  assert.equal(pay('200000').nssf, '6480.00'); // the 2026 maximum
  assert.equal(pay('200000', '2026-01').nssf, '4320.00'); // January 2026 still used the 2025 limits
  const low = pay('9000');
  assert.deepEqual([low.shif, low.paye], ['300.00', '0.00']);
  assert.equal(pay('0').shif, '0.00');
  const top = pay('1000000'); // each band once: 2400 + 2083.25 + 140300.10 + 97500 + 35% of the rest
  assert.equal(top.taxable, '951020.00');
  assert.equal(top.tax, '295140.35');
  const pension = pay('200000', '2026-10', { items: [{ kind: 'pension', name: 'Fund', amount: '40000' }] });
  assert.equal(pension.taxable, '161500.00'); // 200000 - 30000 limit - 5500 - 3000
  assert.equal(pay('80000', '2026-10', { insurancePremium: '10000' }).relief, '3900.00');
  assert.equal(pay('80000', '2026-10', { personalRelief: false }).paye, '16323.35');
  assert.throws(() => pay('80000', '2024-12'));
  assert.throws(() => pay('1000', '2026-10', { items: [{ kind: 'deduction', name: 'Loan', amount: '5000' }] }));
});

const person = (staffNo: string, basic: string, over: object = {}) => ({
  staffNo,
  name: `Person ${staffNo}`,
  startDate: '2026-01-01',
  endDate: null,
  basic,
  personalRelief: true,
  paysNssf: true,
  insurancePremium: '0',
  payMethod: 'bank',
  items: [],
  ...over,
});
let runId = '';
test('a payroll posts a balanced entry, is locked, and is private', async () => {
  await s.ok('POST', '/payroll/employees', person('1', '80000'));
  await s.ok(
    'POST',
    '/payroll/employees',
    person('2', '30000', {
      name: '=HYPERLINK("x")',
      items: [
        { kind: 'earning', name: 'House', amount: '5000' },
        { kind: 'deduction', name: 'SACCO', amount: '2000' },
        { kind: 'reimbursement', name: 'Fares', amount: '700' },
      ],
    }),
  );
  await s.ok('POST', '/payroll/employees', person('3', '50000', { endDate: '2026-09-30' })); // left before
  runId = (await s.ok('POST', '/payroll/runs', { period: '2026-10', wageAccountId: acc['6010'] })).id;
  assert.equal((await s.call('POST', '/payroll/runs', { period: '2026-10', wageAccountId: acc['6010'] })).status, 409);
  let r = await s.ok('GET', `/payroll/runs/${runId}`);
  assert.equal(r.slips.length, 2);
  await s.ok('PUT', `/payroll/runs/${runId}/payslips/${r.slips[0].id}`, {
    basic: '80000',
    items: [{ kind: 'earning', name: 'Bonus', amount: '20000' }],
  });
  assert.equal(await bal('2270'), '0.00');
  const both = await Promise.all([1, 2].map(() => s.call('POST', `/payroll/runs/${runId}/post`)));
  assert.equal(both.filter((x) => x.status === 201).length, 1);
  r = await s.ok('GET', `/payroll/runs/${runId}`);
  assert.equal(r.slips[0].paye, '19308.35');
  assert.equal(await bal('2270'), r.totals.net);
  assert.equal(await bal('2210'), r.totals.paye);
  assert.equal(await bal('2220'), (Number(r.totals.nssf) * 2).toFixed(2));
  assert.equal(await bal('2250'), '100.00');
  assert.equal((await s.call('PUT', `/payroll/runs/${runId}/payslips/${r.slips[0].id}`, { basic: '1', items: [] })).status, 409);
  for (const p of ['/payroll/runs', '/payroll/employees', `/payroll/runs/${runId}`, '/taxes/owed?asOf=2026-12-31&vatUpTo=2026-12-31'])
    assert.equal((await viewer.call('GET', p)).status, 403);
  const get = (p: string) => fetch(`${run.base}/api/payroll/runs/${runId}${p}`, { headers: { cookie: s.cookie, 'x-org-id': s.org } });
  assert.match(await (await get('/csv')).text(), /"'=HYPERLINK/);
  assert.equal(
    Buffer.from(await (await get(`/payslips/${r.slips[0].id}/pdf`)).arrayBuffer())
      .subarray(0, 5)
      .toString(),
    '%PDF-',
  );
});

test('wages and taxes are paid from what is owed, and a paid payroll cannot be voided', async () => {
  const owed = async (k: string) =>
    (await s.ok('GET', '/taxes/owed?asOf=2026-11-30&vatUpTo=2026-11-30')).items.find((i: any) => i.key === k).balance;
  const paye = await owed('paye');
  const pay = (key: string, amount: string) => s.call('POST', '/taxes/pay', { key, amount, date: '2026-11-09', accountId: acc['1000'] });
  assert.equal((await pay('paye', (Number(paye) + 0.01).toFixed(2))).status, 400);
  const p = await pay('paye', paye);
  assert.equal(p.status, 201);
  assert.equal(await owed('paye'), '0.00');
  assert.equal((await s.call('POST', `/payroll/runs/${runId}/void`, { date: '2026-11-10' })).status, 409);
  await s.ok('POST', `/journal/${p.body.id}/reverse`, { date: '2026-11-10' });
  await s.ok('POST', `/payroll/runs/${runId}/void`, { date: '2026-11-10' });
  for (const c of ['2210', '2220', '2230', '2240', '2250', '2260', '2270', '6010', '6015']) assert.equal(await bal(c), '0.00');
  await s.ok('POST', '/payroll/runs', { period: '2026-10', wageAccountId: acc['6010'] }); // can be run again
});

test('wages can be paid before the last day of the month', async () => {
  const r = (await s.ok('GET', '/payroll/runs')).find((x: any) => x.status === 'draft');
  await s.ok('POST', `/payroll/runs/${r.id}/post`);
  assert.equal(
    (await s.ok('GET', '/taxes/owed?asOf=2026-10-28&vatUpTo=2026-09-30')).items.find((i: any) => i.key === 'wages').balance,
    r.net,
  );
  await s.ok('POST', '/taxes/pay', { key: 'wages', amount: r.net, date: '2026-10-28', accountId: acc['1000'] });
  assert.equal(await bal('2270'), '0.00');
  assert.equal((await s.call('POST', '/taxes/pay', { key: 'wages', amount: '1', date: '2026-10-28', accountId: acc['1000'] })).status, 400);
});

/* ------------------------------------------------------------ withholding */
test('withholding tax settles the full bill, and is owed to KRA', async () => {
  const b = await post({
    ...sale('100000'),
    kind: 'bill',
    contactId: supplier,
    lines: [{ description: 'Advice', quantity: '1', unitPrice: '100000', accountId: acc['6070'], taxRateId: rate['VAT 16%'] }],
  });
  const pay = {
    kind: 'made',
    contactId: supplier,
    date: '2026-11-05',
    accountId: acc['1000'],
    method: 'bank',
    wht: '5000',
    vatWithheld: '2000',
    allocations: [{ documentId: b.id, amount: '116000' }],
  };
  assert.equal((await s.call('POST', '/payments', { ...pay, wht: '116000' })).status, 400);
  const before = Number(await bal('1000')),
    p = await s.ok('POST', '/payments', pay);
  assert.equal(before - Number(await bal('1000')), 109000);
  assert.equal((await doc(b.id)).balance, '0.00');
  assert.equal(await bal('2300'), '5000.00');
  assert.equal(await bal('2310'), '2000.00');
  assert.equal((await s.ok('GET', '/taxes/withheld?side=made&from=2026-11-01&to=2026-11-30'))[0].tax_pin, 'A111111111B');
  await s.ok('POST', `/payments/${p.id}/void`, { date: '2026-11-06' });
  assert.equal(await bal('2300'), '0.00');
});
test('tax kept back by a customer becomes your credit, and VAT is settled net', async () => {
  const i = await post(sale('100000'));
  await s.ok('POST', '/payments', {
    kind: 'received',
    contactId: customer,
    date: '2026-11-08',
    accountId: acc['1000'],
    method: 'bank',
    wht: '5000',
    vatWithheld: '2000',
    allocations: [{ documentId: i.id, amount: '116000' }],
  });
  assert.equal((await doc(i.id)).balance, '0.00');
  assert.equal(await bal('1250'), '5000.00');
  const v = await s.ok('GET', '/reports/vat?from=2026-11-01&to=2026-11-30');
  assert.deepEqual([v.output, v.input, v.withheld, v.net], ['16000.00', '16000.00', '2000.00', '-2000.00']);
  assert.equal(
    (await s.call('POST', '/taxes/pay', { key: 'vat', upTo: '2026-11-30', date: '2026-12-20', accountId: acc['1000'] })).status,
    400,
  ); // a credit, nothing to pay
  await post(sale('50000'));
  const paid = await s.ok('POST', '/taxes/pay', { key: 'vat', upTo: '2026-11-30', date: '2026-12-20', accountId: acc['1000'] });
  assert.equal(paid.amount, '6000.00');
  for (const c of ['2100', '1200', '1260']) assert.equal(await bal(c), '0.00');
});

/* ------------------------------------------------------------ M-Pesa */
const ask = (documentId: string, amount: string) => s.call('POST', '/mpesa/requests', { documentId, amount, phone: '0712 345 678' });
const send = (path: string, body: object, token = hook) =>
  fetch(`${run.base}/api/hooks/${token}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const answer = (id: string, amount: number, receipt: string) => ({
  Body: {
    stkCallback: {
      CheckoutRequestID: id,
      ResultCode: 0,
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: amount },
          { Name: 'MpesaReceiptNumber', Value: receipt },
        ],
      },
    },
  },
});
const c2b = (id: string, amount: string, ref: string) => ({
  TransID: id,
  TransAmount: amount,
  TransTime: '20261115101010',
  BusinessShortCode: '174379',
  BillRefNumber: ref,
  FirstName: 'JANE',
});
const last = () => [...prompts.keys()].at(-1)!;

test('M-Pesa keys are stored encrypted and never sent back', async () => {
  const set = {
    environment: 'production',
    password: 'a-long-password',
    kind: 'paybill',
    shortcode: '174379',
    accountId: acc['1010'],
    consumerKey: 'key',
    consumerSecret: 'secret',
    passkey: 'pass',
  };
  assert.equal((await s.call('PUT', '/mpesa/settings', { ...set, consumerKey: '' })).status, 400);
  await s.ok('PUT', '/mpesa/settings', set);
  await s.ok('PUT', '/mpesa/settings', { ...set, consumerKey: '', consumerSecret: '', passkey: '' }); // keeps the saved ones
  assert.doesNotMatch(JSON.stringify(await s.ok('GET', '/mpesa/settings')), /secret|"pass"/);
  assert.doesNotMatch(JSON.stringify((await run.admin('SELECT * FROM mpesa_settings')).rows), /"secret"|"pass"/);
  await s.ok('POST', '/mpesa/register');
  assert.match(calls.at(-1)!.body.ConfirmationURL, /^https:\/\/books\.example\.test\/api\/hooks\/[\w-]{43}\/confirm$/);
});

test('a paid prompt records one payment, even when messages repeat or are forged', async () => {
  const i = await post(sale('1000')); // 1,160
  assert.equal((await ask(i.id, '1161')).status, 409);
  assert.equal((await ask(i.id, '1160')).status, 201);
  assert.equal(calls.at(-1)!.body.PhoneNumber, '254712345678');
  assert.equal((await ask(i.id, '1160')).status, 409); // one is already on the phone
  // A forged "paid" message: Safaricom says it is still waiting, so nothing is recorded.
  await send('push', answer(last(), 1160, 'FORGED0001'));
  assert.equal((await doc(i.id)).balance, '1160.00');
  assert.equal((await send('push', answer(last(), 1160, 'X'), 'a'.repeat(43))).status, 404);
  prompts.set(last(), '0');
  await Promise.all([1, 2, 3].map(() => send('push', answer(last(), 1160, 'TKB1AAAAAA'))));
  await send('confirm', c2b('TKB1AAAAAA', '1160.00', i.number)); // the same money, reported the other way
  const d = await doc(i.id);
  assert.equal(d.balance, '0.00');
  assert.equal(d.payments.length, 1);
  assert.equal(d.payments[0].reference, 'TKB1AAAAAA');
  assert.equal(d.requests[0].status, 'paid');
});
test('the same payment is recorded once whichever message comes first', async () => {
  // The receipt arrives before the answer to the prompt.
  const a = await post(sale('100'));
  await ask(a.id, '116');
  await send('confirm', c2b('TKB2AAAAAA', '116.00', a.number));
  assert.equal((await doc(a.id)).balance, '0.00');
  prompts.set(last(), '0');
  await send('push', answer(last(), 116, 'TKB2AAAAAA'));
  let d = await doc(a.id);
  assert.equal(d.payments.length, 1);
  assert.equal(d.requests[0].status, 'paid');
  // The answer never arrives. The background check finds it paid, and the receipt number comes later.
  const b = await post(sale('200'));
  await ask(b.id, '232');
  prompts.set(last(), '0');
  await later();
  await job('Mpesa').checkPending();
  d = await doc(b.id);
  assert.equal(d.balance, '0.00');
  assert.equal(d.payments[0].reference, null);
  await send('confirm', c2b('TKB3AAAAAA', '232.00', b.number));
  d = await doc(b.id);
  assert.equal(d.payments.length, 1);
  assert.equal(d.payments[0].reference, 'TKB3AAAAAA');
  // Cancelled on the phone.
  const c = await post(sale('300'));
  await ask(c.id, '348');
  prompts.set(last(), '1032');
  await send('push', { Body: { stkCallback: { CheckoutRequestID: last(), ResultCode: 1032 } } });
  d = await doc(c.id);
  assert.equal(d.requests[0].status, 'failed');
  assert.equal(d.balance, '348.00');
});
test('paybill money finds its invoice, and anything unclear waits for a person', async () => {
  const i = await post(sale('1000')),
    n = String(Number(i.number.slice(4)));
  await Promise.all([1, 2, 3].map(() => send('confirm', c2b('TKC1AAAAAA', '160', `inv ${n}`))));
  assert.equal((await doc(i.id)).balance, '1000.00');
  await send('confirm', c2b('TKC2AAAAAA', '5000.00', i.number)); // more than is owed
  await send('confirm', c2b('TKC3AAAAAA', '1000.00', 'shoes'));
  await send('confirm', { ...c2b('TKC4AAAAAA', '10', i.number), BusinessShortCode: '999999' }); // another business
  const w = (await s.ok('GET', '/mpesa/receipts')).waiting;
  assert.deepEqual(
    w.map((x: any) => x.trans_id),
    ['TKC2AAAAAA', 'TKC3AAAAAA'],
  );
  assert.match(w[0].note, /left to pay/);
  const both = await Promise.all([1, 2].map(() => s.call('POST', `/mpesa/receipts/${w[1].id}/allocate`, { documentId: i.id })));
  assert.equal(both.filter((r) => r.status === 201).length, 1);
  assert.equal((await doc(i.id)).balance, '0.00');
  await s.ok('POST', `/mpesa/receipts/${w[0].id}/dismiss`);
});

/* ------------------------------------------------------------ eTIMS */
const kraStatus = async (id: string) => (await doc(id)).etims;
test('eTIMS: connecting stores the key encrypted, and posting needs item classes', async () => {
  await s.ok('POST', '/etims/connect', { environment: 'sandbox', tin: 'P123456789A', branch: '00', deviceSerial: 'DEV1' });
  assert.doesNotMatch(
    JSON.stringify([await s.ok('GET', '/etims/settings'), (await run.admin('SELECT * FROM etims_settings')).rows]),
    /very-secret/,
  );
  assert.equal((await s.ok('GET', '/etims/classes?q=graphic'))[0].code, '8211150000');
  await s.ok('PUT', '/etims/settings', { isActive: true, taxableIncludesVat: true, classes: [] });
  const { id } = await s.ok('POST', '/documents', sale('10'));
  assert.match((await s.call('POST', `/documents/${id}/post`)).body.message, /item class/);
  await s.ok('PUT', '/etims/settings', {
    isActive: true,
    taxableIncludesVat: true,
    classes: [{ accountId: acc['4100'], code: '8211150000' }],
  });
  await s.ok('DELETE', `/documents/${id}`);
});
test('eTIMS: invoices wait out an outage, go in order once each, and add up', async () => {
  kra.mode = 'down';
  const a = await post(
    sale('1000', {
      lines: [
        { description: 'Design', quantity: '3', unitPrice: '33.33', accountId: acc['4100'], taxRateId: rate['VAT 16%'] },
        { description: 'Hours', quantity: '1.333', unitPrice: '700', accountId: acc['4100'], taxRateId: rate['VAT 16%'] },
        { description: 'Book', quantity: '2', unitPrice: '50', accountId: acc['4100'], taxRateId: rate['Zero-rated'] },
        { description: 'Class', quantity: '1', unitPrice: '80', accountId: acc['4100'], taxRateId: rate['Exempt'] },
        { description: 'Other', quantity: '1', unitPrice: '9', accountId: acc['4100'], taxRateId: null },
      ],
    }),
  );
  const b = await post(sale('500'));
  await job('Etims').sendAll();
  assert.equal((await kraStatus(a.id)).status, 'queued');
  assert.match((await kraStatus(a.id)).error, /reached/);
  kra.mode = 'ok';
  await later();
  await Promise.all([job('Etims').sendAll(), job('Etims').sendAll()]);
  await job('Etims').sendAll();
  assert.equal((await kraStatus(a.id)).status, 'accepted');
  assert.equal((await kraStatus(b.id)).status, 'accepted');
  assert.equal(kra.lastNo, 2);
  const x = kra.signed.get(1),
    d = await doc(a.id),
    c = (v: number) => Math.round(v * 100);
  assert.equal(c(x.totAmt), c(Number(d.total)));
  assert.equal(c(x.totTaxAmt), c(Number(d.tax_total)));
  assert.equal(
    x.itemList.reduce((t: number, i: any) => t + c(i.totAmt), 0),
    c(x.totAmt),
  );
  assert.equal(c(x.taxAmtB), c(x.totTaxAmt));
  for (const i of x.itemList) assert.equal(c(i.prc * i.qty), c(i.splyAmt), i.itemNm);
  assert.deepEqual(
    x.itemList.map((i: any) => i.taxTyCd),
    ['B', 'B', 'C', 'A', 'D'],
  );
  assert.equal(x.custTin, 'P987654321Z');
  assert.equal(x.trdInvcNo, a.number);
  assert.equal(x.salesDt, '20261101');
  const items = calls.filter((k) => k.path === '/saveItem').map((k) => k.body.itemCd);
  assert.equal(new Set(items).size, 4); // one for each tax type, and the one KRA did not answer was asked for again with the same code
  assert.match((await kraStatus(a.id)).qr_url, /etims-sbx.*Data=P123456789A00V249J39CFJ48HE2W$/);
});
test('eTIMS: a rejection stops the queue and can be retried with the same number', async () => {
  kra.mode = 'reject';
  const a = await post(sale('10')),
    b = await post(sale('20'));
  await job('Etims').sendAll();
  assert.equal((await kraStatus(a.id)).status, 'rejected');
  assert.equal((await kraStatus(b.id)).status, 'queued');
  kra.mode = 'ok';
  await later();
  assert.equal((await s.ok('POST', `/etims/documents/${a.id}/retry`)).status, 'accepted');
  assert.equal((await kraStatus(b.id)).status, 'accepted');
  assert.equal(kra.lastNo, 4);
});
test('eTIMS: sent invoices cannot be voided, only credited, and credits name the original', async () => {
  const i = await post(sale('100'));
  assert.equal((await s.call('POST', `/documents/${i.id}/void`, { date: '2026-11-20' })).status, 409);
  const loose = await s.ok('POST', '/documents', sale('100', { kind: 'credit_note' }));
  assert.match((await s.call('POST', `/documents/${loose.id}/post`)).body.message, /name an invoice/);
  const c = await post(sale('100', { kind: 'credit_note', sourceId: i.id }));
  await job('Etims').sendAll();
  const x = kra.signed.get(kra.lastNo);
  assert.deepEqual([x.rcptTyCd, x.orgInvcNo, x.trdInvcNo], ['R', kra.lastNo - 1, c.number]);
  const pdf = await fetch(`${run.base}/api/documents/${i.id}/pdf`, { headers: { cookie: s.cookie, 'x-org-id': s.org } });
  assert.equal(pdf.status, 200);
});

test('after everything, the books balance and tie to the aged report', async () => {
  const tb = await s.ok('GET', '/reports/trial-balance?asOf=2027-12-31');
  assert.equal(tb.debit, tb.credit);
  const bs = await s.ok('GET', '/reports/balance-sheet?asOf=2027-12-31');
  assert.equal(bs.totalAssets, bs.totalLiabilitiesAndEquity);
  assert.equal((await s.ok('GET', '/reports/aged?side=receivable&asOf=2027-12-31')).total, await bal('1100'));
});
