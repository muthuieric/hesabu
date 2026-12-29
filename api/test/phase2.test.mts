import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp } from './helper.mts';

const { SMTPServer } = require('smtp-server');
const s = new Session(),
  stranger = new Session();
const acc: Record<string, string> = {},
  rate: Record<string, string> = {};
let run: any,
  customer = '',
  supplier = '',
  smtp: any;
const mails: { to: string[]; raw: string }[] = [];

const doc = (kind: string, price: string, issueDate: string, over: object = {}) => ({
  kind,
  contactId: kind === 'bill' ? supplier : customer,
  issueDate,
  dueDate: issueDate,
  lines: [
    { description: 'Work', quantity: '1', unitPrice: price, accountId: kind === 'bill' ? acc['6000'] : acc['4100'], taxRateId: null },
  ],
  ...over,
});
const post = async (d: object) => s.ok('POST', `/documents/${(await s.ok('POST', '/documents', d)).id}/post`);
const bal = async (code: string) => (await s.ok('GET', '/accounts')).find((a: any) => a.code === code).balance;
const left = async (id: string) => (await s.ok('GET', `/documents/${id}`)).balance;
const pay = (kind: string, documentId: string, amount: string, date: string, account = '1000', reference: string | null = null) =>
  s.ok('POST', '/payments', {
    kind,
    contactId: kind === 'made' ? supplier : customer,
    date,
    accountId: acc[account],
    method: 'bank',
    reference,
    allocations: [{ documentId, amount }],
  });
const row = (date: string, amount: string, description: string, reference = '') => ({ date, amount, description, reference });
const imp = (rows: object[], account = '1010') => s.ok('POST', `/banking/${acc[account]}/import`, { filename: 'x.csv', rows });
const lines = async (status = 'unmatched', account = '1010') => (await s.ok('GET', `/banking/${acc[account]}/lines?status=${status}`)).rows;

/** The aged reports must equal the control accounts on every date anything happened. */
async function agedTiesToLedger() {
  for (let m = 1; m <= 12; m++)
    for (const d of ['01', '10', '15', '20', '28']) {
      const asOf = `2026-${String(m).padStart(2, '0')}-${d}`;
      const tb = (await s.ok('GET', `/reports/trial-balance?asOf=${asOf}`)).rows;
      const net = (code: string) => {
        const r = tb.find((x: any) => x.code === code);
        return r ? Math.round((Number(r.debit) - Number(r.credit)) * 100) : 0;
      };
      for (const [side, code, sign] of [
        ['receivable', '1100', 1],
        ['payable', '2000', -1],
      ] as const) {
        const aged = await s.ok('GET', `/reports/aged?side=${side}&asOf=${asOf}`);
        assert.equal(Math.round(Number(aged.total) * 100), net(code) * sign + 0, `${side} on ${asOf}`);
        assert.equal(
          Math.round(aged.buckets.reduce((a: number, b: string) => a + Number(b), 0) * 100),
          Math.round(Number(aged.total) * 100),
        );
      }
    }
}

before(async () => {
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onRcptTo: (a: any, _: any, cb: any) => cb(a.address.startsWith('bounce') ? new Error('No such user') : null),
    onData: (st: any, ses: any, cb: any) => {
      let raw = '';
      st.on('data', (c: any) => (raw += c));
      st.on('end', () => {
        mails.push({ to: ses.envelope.rcptTo.map((r: any) => r.address), raw });
        cb();
      });
    },
  });
  await new Promise<void>((ok) => smtp.listen(0, '127.0.0.1', ok));
  process.env.SMTP_URL = `smtp://127.0.0.1:${smtp.server.address().port}`;
  process.env.MAIL_FROM = 'books@test.local';
  run = await startTestApp();
  await setup(s, 'amina');
  await setup(stranger, 'stranger');
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  for (const r of await s.ok('GET', '/tax-rates')) rate[r.name] = r.id;
  customer = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa Traders', email: 'ziwa@test.local' })).id;
  supplier = (await s.ok('POST', '/contacts', { kind: 'supplier', name: 'Jengo' })).id;
});
after(async () => {
  await run?.stop();
  smtp?.close();
});

test('quotes stay out of the ledger and become one invoice only', async () => {
  const q = await post(doc('quote', '500', '2026-01-05', { dueDate: '2026-02-05' }));
  assert.equal(q.number, 'QUO-00001');
  assert.equal(await bal('1100'), '0.00');
  const rs = await Promise.all([1, 2, 3].map(() => s.call('POST', `/documents/${q.id}/convert`, { date: '2026-01-06', dueDays: 14 })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  const inv = await s.ok('GET', `/documents/${rs.find((r) => r.status === 201)!.body.id}`);
  assert.deepEqual(
    [inv.kind, inv.status, inv.total, inv.due_date, inv.source_number],
    ['invoice', 'draft', '500.00', '2026-01-20', 'QUO-00001'],
  );
  assert.equal((await s.ok('GET', `/documents/${q.id}`)).status, 'accepted');
  assert.equal((await s.call('POST', `/documents/${q.id}/decline`)).status, 409);
  assert.equal((await s.call('POST', `/documents/${q.id}/void`, { date: '2026-01-06' })).status, 409);
  await s.ok('DELETE', `/documents/${inv.id}`);
});

test('credit notes reverse income and VAT, and can be used, undone and refunded', async () => {
  const vat = { lines: [{ description: 'Work', quantity: '1', unitPrice: '1000', accountId: acc['4100'], taxRateId: rate['VAT 16%'] }] };
  const inv = await post(doc('invoice', '0', '2026-02-01', vat));
  const cn = await post(doc('credit_note', '0', '2026-02-10', { ...vat, sourceId: inv.id }));
  assert.equal(await bal('4100'), '0.00');
  assert.equal(await bal('2100'), '0.00');
  assert.equal(await bal('1100'), '0.00');
  const use = (amount: string, date = '2026-02-15') => s.call('POST', '/credits', { creditId: cn.id, invoiceId: inv.id, amount, date });
  assert.equal((await use('100', '2026-02-05')).status, 400);
  assert.equal((await use('1160.01')).status, 409);
  const a = await use('1000');
  assert.equal(a.status, 201);
  assert.equal(await left(inv.id), '160.00');
  assert.equal(await left(cn.id), '160.00');
  assert.equal((await s.call('POST', `/documents/${inv.id}/void`, { date: '2026-03-01' })).status, 409);
  await s.ok('POST', `/credits/${a.body.id}/remove`, { date: '2026-03-10' });
  assert.equal((await s.call('POST', `/credits/${a.body.id}/remove`, { date: '2026-03-10' })).status, 409);
  assert.equal(await left(inv.id), '1160.00');
  // Voiding with a date before the credit was undone would make older reports wrong.
  assert.equal((await s.call('POST', `/documents/${inv.id}/void`, { date: '2026-03-05' })).status, 400);
  await pay('received', inv.id, '1160', '2026-03-12');
  await pay('refund', cn.id, '1160', '2026-03-15');
  assert.equal(await bal('1000'), '0.00');
  assert.equal(await left(cn.id), '0.00');
  await agedTiesToLedger();
});

test('aged reports sort by lateness and agree with the ledger on every date', async () => {
  const a = await post(doc('invoice', '100', '2026-04-01')),
    b = await post(doc('invoice', '200', '2026-05-15'));
  await post(doc('credit_note', '30', '2026-06-01'));
  const bill = await post(doc('bill', '400', '2026-04-10'));
  const p = await pay('received', a.id, '40', '2026-05-01');
  await pay('made', bill.id, '150', '2026-05-20');
  const june = await s.ok('GET', '/reports/aged?side=receivable&asOf=2026-06-10');
  assert.deepEqual(june.buckets, ['-30.00', '200.00', '0.00', '60.00', '0.00']);
  assert.equal(june.total, '230.00');
  await s.ok('POST', `/payments/${p.id}/void`, { date: '2026-06-15' });
  await s.ok('POST', `/documents/${b.id}/void`, { date: '2026-06-20' });
  assert.equal((await s.ok('GET', '/reports/aged?side=receivable&asOf=2026-06-10')).total, '230.00'); // the past does not change
  assert.equal((await s.ok('GET', '/reports/aged?side=receivable&asOf=2026-06-30')).total, '70.00');
  const d = await s.ok('GET', '/reports/dashboard?today=2026-12-31');
  assert.equal(d.receivable.open, '70.00');
  assert.equal((await s.ok('GET', '/contacts?kind=customer'))[0].balance, '70.00');
  await agedTiesToLedger();
});

test('PDF and email: the right file reaches the right person, and failures are reported', async () => {
  const inv = await post(doc('invoice', '750', '2026-07-01', { notes: 'Asante' }));
  const r = await fetch(`${run.base}/api/documents/${inv.id}/pdf`, { headers: { cookie: s.cookie, 'x-org-id': s.org } });
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(
    Buffer.from(await r.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    '%PDF-',
  );
  const m = await s.ok('GET', `/documents/${inv.id}/email`);
  assert.equal(m.to, 'ziwa@test.local');
  assert.match(m.message, /KES 750\.00/);
  await s.ok('POST', `/documents/${inv.id}/email`, m);
  assert.deepEqual(mails.at(-1)!.to, ['ziwa@test.local']);
  assert.match(mails.at(-1)!.raw, new RegExp(`${inv.number}\\.pdf`));
  assert.equal((await s.call('POST', `/documents/${inv.id}/email`, { ...m, to: 'bounce@test.local' })).status, 502);
  assert.equal((await s.call('POST', `/documents/${inv.id}/email`, { ...m, subject: 'a\r\nBcc: x@y.z' })).status, 400);
  assert.equal((await s.ok('GET', `/documents/${inv.id}`)).emails.length, 2);
  const draft = await s.ok('POST', '/documents', doc('invoice', '1', '2026-07-01'));
  assert.equal((await s.call('POST', `/documents/${draft.id}/email`, m)).status, 400);
  await s.ok('DELETE', `/documents/${draft.id}`);
  assert.equal((await stranger.call('GET', `/documents/${inv.id}/pdf`)).status, 404);
});

test('recurring invoices catch up, handle month ends, run once each, and stop at the end date', async () => {
  const { Recurring } = require('../dist/recurring/recurring.js');
  const job = run.app.get(Recurring);
  const base = {
    name: 'Support',
    contactId: customer,
    frequency: 'monthly',
    startDate: '2026-08-31',
    endDate: '2026-11-30',
    dueDays: 7,
    autoPost: true,
    autoEmail: true,
    lines: doc('invoice', '90', '2026-08-31').lines,
  };
  const { id } = await s.ok('POST', '/recurring', base);
  assert.equal(await job.runDue('2026-08-30'), 0);
  const sent = mails.length;
  assert.equal(
    (await Promise.all([job.runDue('2026-10-31'), job.runDue('2026-10-31')])).reduce((a, b) => a + b),
    3,
  );
  assert.equal(await job.runDue('2026-10-31'), 0);
  assert.equal(mails.length, sent + 3);
  const made = (await s.ok('GET', '/documents?kind=invoice')).rows.filter((d: any) => d.total === '90.00');
  assert.deepEqual(made.map((d: any) => d.issue_date).sort(), ['2026-08-31', '2026-09-30', '2026-10-31']);
  assert.equal((await s.call('PUT', `/recurring/${id}`, { ...base, frequency: 'weekly' })).status, 400);
  assert.equal(await job.runDue('2027-06-01'), 1);
  assert.equal((await s.ok('GET', '/recurring'))[0].is_active, false);
  // A closed period stops the schedule safely and says why.
  await s.ok('PATCH', '/orgs/current', { name: 'amina Ltd', lockDate: '2026-01-31' });
  await s.ok('POST', '/recurring', { ...base, name: 'Late', startDate: '2026-01-15', endDate: null });
  assert.equal(await job.runDue('2026-01-20'), 0);
  const late = (await s.ok('GET', '/recurring')).find((r: any) => r.name === 'Late');
  assert.match(late.last_error, /closed/);
  assert.equal(late.runs, 0);
  await s.ok('DELETE', `/recurring/${late.id}`);
  await s.ok('PATCH', '/orgs/current', { name: 'amina Ltd', lockDate: null });
  assert.equal((await s.call('POST', '/recurring', { ...base, contactId: supplier })).status, 400);
  await agedTiesToLedger();
});

test('importing the same statement again adds nothing, but real twins are kept', async () => {
  const rows = [
    row('2026-09-01', '1000', 'Opening float', 'A0'),
    row('2026-09-02', '-7', 'Transfer charge', 'A1'),
    row('2026-09-02', '-500', 'Transfer to supplier', 'A1'),
    row('2026-09-03', '-20', 'Airtime', ''),
    row('2026-09-03', '-20', 'Airtime', ''),
  ];
  assert.deepEqual((({ added, repeats }) => ({ added, repeats }))(await imp(rows)), { added: 5, repeats: 0 });
  assert.deepEqual((({ added, repeats }) => ({ added, repeats }))(await imp([...rows, row('2026-09-04', '50', 'New', 'A2')])), {
    added: 1,
    repeats: 5,
  });
  assert.equal((await stranger.call('GET', `/banking/${acc['1010']}/lines?status=unmatched`)).body.total, 0);
  assert.equal((await s.call('POST', `/banking/${acc['1100']}/import`, { filename: 'x', rows })).status, 404);
});

test('statement lines can be recorded, paid, matched and undone', async () => {
  const find = async (d: string) => (await lines()).find((l: any) => l.description === d);
  // Owner's money in, a bulk of charges, and VAT is refused on money received.
  const float = await find('Opening float');
  assert.equal(
    (await s.call('POST', '/banking/categorise', { lineIds: [float.id], accountId: acc['3000'], taxRateId: rate['VAT 16%'] })).status,
    400,
  );
  assert.equal((await s.call('POST', '/banking/categorise', { lineIds: [float.id], accountId: acc['1100'], taxRateId: null })).status, 400);
  await s.ok('POST', '/banking/categorise', { lineIds: [float.id], accountId: acc['3000'], taxRateId: null });
  const small = (await lines()).filter((l: any) => ['Airtime', 'Transfer charge'].includes(l.description)).map((l: any) => l.id);
  assert.equal(small.length, 3);
  await s.ok('POST', '/banking/categorise', { lineIds: small, accountId: acc['6080'], taxRateId: null });
  assert.equal(await bal('6080'), '47.00');
  // A transfer out to the bank account.
  await s.ok('POST', '/banking/categorise', {
    lineIds: [(await find('Transfer to supplier')).id],
    accountId: acc['1000'],
    taxRateId: null,
  });
  // Money in for an invoice, found by name and amount.
  const inv = await post(doc('invoice', '50', '2026-09-01'));
  await imp([row('2026-09-05', '50', 'Payment from ZIWA TRADERS', 'A3')]);
  const paid = await find('Payment from ZIWA TRADERS');
  assert.equal(paid.likely, true);
  assert.equal(paid.documents[0].id, inv.id);
  const bodies = await Promise.all(
    [1, 2, 3].map(() =>
      s.call('POST', `/banking/lines/${paid.id}/pay`, { contactId: customer, allocations: [{ documentId: inv.id, amount: '50' }] }),
    ),
  );
  assert.equal(bodies.filter((r) => r.status === 201).length, 1);
  assert.equal(await left(inv.id), '0.00');
  // A payment already in the books is suggested instead of being recorded twice.
  const inv2 = await post(doc('invoice', '80', '2026-09-01'));
  const p = await pay('received', inv2.id, '80', '2026-09-06', '1010', 'A4');
  await imp([row('2026-09-07', '80', 'Someone', 'a4')]);
  const l = await find('Someone');
  assert.ok(l.record);
  assert.equal(
    (await s.call('POST', '/banking/match', { pairs: [{ bankLineId: (await find('New')).id, journalLineIds: [l.record.id] }] })).status,
    400,
  );
  await s.ok('POST', '/banking/match', { pairs: [{ bankLineId: l.id, journalLineIds: [l.record.id] }] });
  assert.equal((await s.call('POST', `/payments/${p.id}/void`, { date: '2026-09-08' })).status, 409);
  await s.ok('POST', `/banking/lines/${l.id}/unmatch`);
  assert.equal(await left(inv2.id), '0.00');
  await s.ok('POST', '/banking/match', { pairs: [{ bankLineId: l.id, journalLineIds: [l.record.id] }] });
  await agedTiesToLedger();
});

test('reconciling needs a zero difference, then locks the period', async () => {
  const at = (path: string, body?: object) => s.call('POST', `/banking/${acc['1010']}/${path}`, body);
  assert.equal((await at('reconcile', { date: '2026-09-30', balance: '583' })).status, 409); // "New" is unmatched
  const n = (await lines()).find((l: any) => l.description === 'New');
  await s.ok('POST', '/banking/categorise', { lineIds: [n.id], accountId: acc['4900'], taxRateId: null });
  // Statement: 1000 - 7 - 500 - 20 - 20 + 50 + 50 + 80 = 633
  assert.equal((await at('reconcile', { date: '2026-09-30', balance: '632.99' })).status, 409);
  assert.equal((await at('reconcile', { date: '2026-09-30', balance: '633' })).status, 201);
  assert.equal(await bal('1010'), '633.00');
  const done = (await lines('matched'))[0];
  assert.equal((await s.call('POST', `/banking/lines/${done.id}/unmatch`)).status, 409);
  const again = await imp([row('2026-09-15', '9', 'Too late', 'Z'), row('2026-10-01', '9', 'In time', 'Z')]);
  assert.deepEqual([again.added, again.beforeReconciled], [1, 1]);
  await at('reconcile/undo');
  await s.ok('POST', `/banking/lines/${done.id}/unmatch`);
});

test('opening balances can be ticked off by hand, and voided records never show as outstanding', async () => {
  const id = acc['1020'],
    out = async () => await s.ok('GET', `/banking/${id}/outstanding`);
  const e = (
    await s.ok('POST', '/journal', {
      date: '2026-01-01',
      memo: 'Opening',
      lines: [
        { accountId: id, debit: '300' },
        { accountId: acc['3900'], credit: '300' },
      ],
    })
  ).id;
  const x = await s.ok('POST', '/expenses', {
    date: '2026-01-02',
    payee: 'Oops',
    paidFromId: id,
    accountId: acc['6050'],
    taxRateId: null,
    total: '40',
  });
  await s.ok('POST', `/expenses/${x.id}/void`, { date: '2026-01-03' });
  const waiting = (await out()).waiting;
  assert.equal(waiting.length, 1);
  await s.ok('POST', `/banking/${id}/clear`, { journalLineIds: [waiting[0].id] });
  assert.equal((await s.call('POST', `/journal/${e}/reverse`, { date: '2026-01-05' })).status, 409);
  await s.ok('POST', `/banking/${id}/reconcile`, { date: '2026-01-31', balance: '300.00' });
  assert.equal((await s.call('POST', `/banking/${id}/reconcile/undo`)).status, 201);
  await s.ok('POST', `/banking/${id}/unclear`, { journalLineIds: [waiting[0].id] });
  assert.equal((await out()).waiting.length, 1);
});

test('the books still balance after everything', async () => {
  const tb = await s.ok('GET', '/reports/trial-balance?asOf=2030-01-01');
  assert.equal(tb.debit, tb.credit);
  const bs = await s.ok('GET', '/reports/balance-sheet?asOf=2030-01-01');
  assert.equal(bs.totalAssets, bs.totalLiabilitiesAndEquity);
  assert.equal((await run.appDb.query('SELECT count(*)::int AS n FROM bank_lines')).rows[0].n, 0); // nothing visible without a business
});
