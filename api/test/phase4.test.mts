import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { Session, setup, startTestApp } from './helper.mts';

const s = new Session(),
  stranger = new Session();
const acc: Record<string, string> = {},
  rate: Record<string, string> = {};
let run: any,
  claude: any,
  customer = '',
  supplier = '',
  widget = '',
  reply: any = null,
  asked: any = null;

const line = (o: object) => ({ description: 'x', quantity: '1', unitPrice: '100', accountId: acc['4000'], taxRateId: null, ...o });
const doc = (kind: string, date: string, lines: object[], over: object = {}) => ({
  kind,
  contactId: kind === 'bill' ? supplier : customer,
  issueDate: date,
  dueDate: date,
  lines: lines.map(line),
  ...over,
});
const post = async (d: object) => s.ok('POST', `/documents/${(await s.ok('POST', '/documents', d)).id}/post`);
const tryPost = async (d: object) => s.call('POST', `/documents/${(await s.ok('POST', '/documents', d)).id}/post`);
const view = (id: string) => s.ok('GET', `/documents/${id}`);
const accounts = async () => Object.fromEntries((await s.ok('GET', '/accounts')).map((a: any) => [a.code, a.balance]));
const item = async (id = widget) => (await s.ok('GET', '/items')).find((i: any) => i.id === id);
const have = async (q: number, v: string) => {
  const i = await item();
  assert.deepEqual([Number(i.quantity), i.value], [q, v]);
};
const pay = (kind: string, id: string, amount: string, date: string, fxRate?: string) =>
  s.call('POST', '/payments', {
    kind,
    contactId: kind === 'made' ? supplier : customer,
    date,
    accountId: acc['1000'],
    method: 'bank',
    fxRate,
    allocations: [{ documentId: id, amount }],
  });

/** Stock and customer balances must equal their accounts on every date. */
async function ties() {
  for (let m = 1; m <= 12; m++)
    for (const d of ['05', '15', '28']) {
      const asOf = `2026-${String(m).padStart(2, '0')}-${d}`,
        tb = await s.ok('GET', `/reports/trial-balance?asOf=${asOf}`);
      assert.equal(tb.debit, tb.credit);
      const net = (code: string) => {
        const r = tb.rows.find((x: any) => x.code === code);
        return r ? Math.round((Number(r.debit) - Number(r.credit)) * 100) : 0;
      };
      const cents = (v: string) => Math.round(Number(v) * 100);
      assert.equal(cents((await s.ok('GET', `/items/report/valuation?asOf=${asOf}`)).total), net('1300'), `stock on ${asOf}`);
      assert.equal(cents((await s.ok('GET', `/reports/aged?side=receivable&asOf=${asOf}`)).total), net('1100'), `customers on ${asOf}`);
      assert.equal(cents((await s.ok('GET', `/reports/aged?side=payable&asOf=${asOf}`)).total) + net('2000'), 0, `suppliers on ${asOf}`);
    }
  const b = await accounts(),
    i = await s.ok('GET', '/contacts?kind=customer');
  assert.equal(
    i.reduce((t: number, c: any) => t + Math.round(Number(c.balance) * 100), 0),
    Math.round(Number(b['1100']) * 100),
  );
}

before(async () => {
  claude = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      asked = { headers: q.headers, body: JSON.parse(raw) };
      r.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
      r.end(
        JSON.stringify(
          reply.body ?? { stop_reason: reply.stop ?? 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply.json) }] },
        ),
      );
    });
  });
  await new Promise<void>((ok) => claude.listen(0, '127.0.0.1', ok));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claude.address().port}`;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  run = await startTestApp();
  await setup(s, 'njeri');
  await setup(stranger, 'stranger');
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  for (const r of await s.ok('GET', '/tax-rates')) rate[r.name] = r.id;
  customer = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa' })).id;
  supplier = (await s.ok('POST', '/contacts', { kind: 'supplier', name: 'Umeme' })).id;
  widget = (
    await s.ok('POST', '/items', {
      sku: 'W1',
      name: 'Widget',
      kind: 'stock',
      salePrice: '100',
      purchasePrice: '10',
      incomeAccountId: acc['4000'],
      expenseAccountId: acc['5000'],
      taxRateId: null,
      reorderLevel: '2',
      isActive: true,
    })
  ).id;
});
after(async () => {
  await run?.stop();
  claude?.close();
});

/* ------------------------------------------------------------ stock */
let sale: any;
test('buying and selling moves stock at average cost, to the cent', async () => {
  await post(
    doc('bill', '2026-01-02', [{ itemId: widget, quantity: '3', unitPrice: '10', accountId: acc['5000'], taxRateId: rate['VAT 16%'] }]),
  );
  await post(doc('bill', '2026-01-03', [{ itemId: widget, quantity: '4', unitPrice: '17.5', accountId: acc['5000'] }]));
  await have(7, '100.00'); // 30 + 70, and the bill went to stock even though it named another account
  sale = await post(doc('invoice', '2026-01-10', [{ itemId: widget, quantity: '3' }]));
  await have(4, '57.14'); // 100 x 3/7 = 42.857
  let a = await accounts();
  assert.equal(a['5000'], '42.86');
  assert.equal(a['1300'], '57.14');
  const late = await post(
    doc('invoice', '2026-01-11', [
      { itemId: widget, quantity: '1.5' },
      { itemId: widget, quantity: '2.5' },
    ]),
  ); // the same product on two lines
  await have(0, '0.00');
  a = await accounts();
  assert.equal(a['5000'], '100.00');
  await s.ok('POST', `/documents/${late.id}/void`, { date: '2026-01-12' });
  await have(4, '57.14');
});
test('stock can never go below zero, even with sales at the same moment', async () => {
  assert.match((await tryPost(doc('invoice', '2026-01-13', [{ itemId: widget, quantity: '5' }]))).body.message, /Only 4 of Widget/);
  const ids = await Promise.all(
    [1, 2, 3].map(async () => (await s.ok('POST', '/documents', doc('invoice', '2026-01-14', [{ itemId: widget, quantity: '3' }]))).id),
  );
  const rs = await Promise.all(ids.map((id) => s.call('POST', `/documents/${id}/post`)));
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  assert.equal(Number((await item()).quantity), 1);
});
test('returns come back at their original cost, and never more than was sold', async () => {
  const back = (q: string) => doc('credit_note', '2026-01-20', [{ itemId: widget, quantity: q }], { sourceId: sale.id });
  assert.equal((await post(back('2'))).number, 'CN-00001');
  const i = await item();
  assert.equal(Number(i.quantity), 3);
  assert.equal(i.value, '42.85'); // 14.28 left, plus 42.86 x 2/3
  assert.equal((await tryPost(back('2'))).status, 409);
});
test('a bill cannot be voided once its goods are sold, and adjustments need a cost', async () => {
  const b = await post(doc('bill', '2026-02-01', [{ itemId: widget, quantity: '2', unitPrice: '50', accountId: acc['5000'] }]));
  await post(doc('invoice', '2026-02-02', [{ itemId: widget, quantity: '4' }]));
  assert.equal((await s.call('POST', `/documents/${b.id}/void`, { date: '2026-02-03' })).status, 409);
  const adjust = (quantity: string, over: object = {}) =>
    s.call('POST', `/items/${widget}/adjust`, { date: '2026-02-05', quantity, accountId: acc['5100'], note: 'Count', ...over });
  assert.equal((await adjust('-2')).status, 409);
  assert.equal((await adjust('-1')).status, 201);
  await have(0, '0.00');
  assert.equal((await adjust('5')).status, 400);
  assert.equal((await adjust('5', { unitCost: '20', accountId: acc['3900'] })).status, 201);
  await have(5, '100.00');
  assert.equal((await adjust('5', { accountId: acc['1000'] })).status, 400);
  // Nothing else may touch the stock account.
  assert.equal(
    (
      await s.call('POST', '/journal', {
        date: '2026-02-05',
        memo: 'x',
        lines: [
          { accountId: acc['1300'], debit: '5' },
          { accountId: acc['3000'], credit: '5' },
        ],
      })
    ).status,
    400,
  );
  await run.appDb.query('BEGIN');
  await run.appDb.query(`SELECT set_config('app.org_id', $1, true)`, [s.org]);
  await assert.rejects(run.appDb.query('UPDATE items SET quantity = 99'), /only through stock movements/);
  await run.appDb.query('ROLLBACK');
  await ties();
});

/* ------------------------------------------------------------ currencies */
test('a dollar invoice posts in shillings, and the rate difference becomes a gain', async () => {
  assert.equal((await s.call('POST', '/documents', doc('invoice', '2026-03-01', [{}], { currency: 'USD' }))).status, 400);
  const before = await accounts();
  const i = await post(
    doc('invoice', '2026-03-01', [{ unitPrice: '333.33' }, { unitPrice: '333.33' }, { unitPrice: '333.35' }], {
      currency: 'USD',
      fxRate: '129.123456',
    }),
  );
  const d = await view(i.id);
  assert.equal(d.total, '1000.01');
  let a = await accounts();
  assert.equal((Number(a['1100']) - Number(before['1100'])).toFixed(2), d.base_total);
  assert.equal((await pay('received', i.id, '400', '2026-03-10')).status, 400); // needs a rate
  assert.equal((await pay('received', i.id, '400', '2026-03-10', '131')).status, 201);
  assert.equal((await pay('received', i.id, '600.01', '2026-03-20', '127.5')).status, 201);
  a = await accounts();
  assert.equal(a['1100'], before['1100']); // cleared to the last cent
  const cash = 128901.28; // 400 x 131, plus 600.01 x 127.5 = 76,501.275 rounded up
  assert.equal((Number(a['1000']) - Number(before['1000'])).toFixed(2), cash.toFixed(2));
  assert.equal(a['4950'], (cash - Number(d.base_total)).toFixed(2));
  const p = (await view(i.id)).payments[1];
  await s.ok('POST', `/payments/${p.id}/void`, { date: '2026-03-25' });
  assert.equal((await view(i.id)).balance, '600.01');
  assert.equal((await pay('received', i.id, '600.01', '2026-03-28', '130')).status, 201);
  await ties();
});
test('foreign bills lose when the shilling weakens, and credits must share the rate', async () => {
  const fx0 = Number((await accounts())['4950']);
  const b = await post(doc('bill', '2026-04-01', [{ accountId: acc['6070'], unitPrice: '100' }], { currency: 'EUR', fxRate: '140' }));
  assert.equal((await pay('made', b.id, '100', '2026-04-10', '145')).status, 201);
  assert.equal((Number((await accounts())['4950']) - fx0).toFixed(2), '-500.00');
  const i = await post(doc('invoice', '2026-04-02', [{ unitPrice: '10.01' }], { currency: 'USD', fxRate: '129.55' }));
  assert.equal(
    (await s.call('POST', '/documents', doc('credit_note', '2026-04-03', [{}], { sourceId: i.id, currency: 'USD', fxRate: '130' }))).status,
    400,
  );
  const c = await post(doc('credit_note', '2026-04-03', [{ unitPrice: '5.55' }], { sourceId: i.id, currency: 'USD', fxRate: '129.55' }));
  await s.ok('POST', '/credits', { creditId: c.id, invoiceId: i.id, amount: '5.55', date: '2026-04-04' });
  const kes = await post(doc('invoice', '2026-04-05', [{}]));
  assert.equal(
    (
      await s.call('POST', '/payments', {
        kind: 'received',
        contactId: customer,
        date: '2026-04-10',
        accountId: acc['1000'],
        method: 'bank',
        fxRate: '130',
        allocations: [
          { documentId: i.id, amount: '1' },
          { documentId: kes.id, amount: '1' },
        ],
      })
    ).status,
    400,
  );
  assert.equal((await pay('received', i.id, '4.46', '2026-04-12', '129.55')).status, 201);
  await ties();
});
test('imported goods enter stock at their shilling cost', async () => {
  await post(
    doc('bill', '2026-05-01', [{ itemId: widget, quantity: '5', unitPrice: '1', accountId: acc['5000'] }], {
      currency: 'USD',
      fxRate: '130',
    }),
  );
  await have(10, '750.00');
  await ties();
});

/* ------------------------------------------------------------ projects and budgets */
test('project profit comes from the ledger, and a void takes it away again', async () => {
  const p = (await s.ok('POST', '/projects', { name: 'Clinic', contactId: customer, isActive: true })).id;
  const get = async () => (await s.ok('GET', '/projects?from=2026-06-01&to=2026-06-30')).find((x: any) => x.id === p);
  const i = await post(
    doc('invoice', '2026-06-01', [{ itemId: widget, quantity: '2', unitPrice: '500', taxRateId: rate['VAT 16%'] }], { projectId: p }),
  );
  await s.ok('POST', '/expenses', {
    date: '2026-06-02',
    payee: 'Fuel station 0412',
    paidFromId: acc['1000'],
    accountId: acc['6040'],
    taxRateId: null,
    total: '300',
    projectId: p,
  });
  let x = await get();
  assert.deepEqual([x.income, x.costs, x.profit], ['1000.00', '450.00', '550.00']); // 2 widgets at 75, plus fuel
  assert.equal((await s.ok('GET', `/reports/profit-and-loss?from=2026-06-01&to=2026-06-30&projectId=${p}`)).netProfit, '550.00');
  await s.ok('POST', `/documents/${i.id}/void`, { date: '2026-06-20' });
  x = await get();
  assert.equal(x.income, '0.00');
  assert.equal((await stranger.ok('GET', '/projects')).length, 0);
  assert.equal((await stranger.call('POST', '/documents', { ...doc('invoice', '2026-06-01', [{}]), projectId: p })).status, 400);
});
test('budgets compare with what really happened', async () => {
  const months = Array(12).fill('0');
  months[5] = '1000';
  months[6] = '200';
  await s.ok('PUT', '/budgets', { start: '2026-01', rows: [{ accountId: acc['6040'], months }] });
  assert.equal((await s.ok('GET', '/budgets?start=2026-01')).rows[0].months[5], '1000.00');
  const r = (await s.ok('GET', '/budgets/report?from=2026-06&to=2026-07')).expenses.rows.find((x: any) => x.code === '6040');
  assert.deepEqual([r.actual, r.budget, r.difference], ['300.00', '1200.00', '-900.00']);
  assert.equal((await s.call('PUT', '/budgets', { start: '2026-01', rows: [{ accountId: acc['1000'], months }] })).status, 400);
});

/* ------------------------------------------------------------ files and receipt reading */
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
const upload = async (data: Buffer, type = 'image/png', query = 'name=r.png', who = s) => {
  const r = await fetch(`${run.base}/api/files?${query}`, {
    method: 'POST',
    body: new Uint8Array(data),
    headers: { 'content-type': type, cookie: who.cookie, 'x-org-id': who.org },
  });
  return { status: r.status, body: (await r.json()) as any };
};
test('files are checked by content, sized, and private to the business', async () => {
  assert.equal((await upload(Buffer.from('<script>alert(1)</script>'))).status, 400);
  assert.equal((await upload(Buffer.concat([png, Buffer.alloc(6_000_000)]))).status, 413);
  const f = await upload(png);
  assert.equal(f.status, 201);
  assert.equal((await stranger.call('GET', `/files/${f.body.id}`)).status, 404);
  const e = {
    date: '2026-07-01',
    payee: 'Shop',
    paidFromId: acc['1000'],
    accountId: acc['6050'],
    taxRateId: null,
    total: '10',
    fileIds: [f.body.id],
  };
  assert.equal((await stranger.call('POST', '/expenses', { ...e })).status, 400);
  await s.ok('POST', '/expenses', e);
  assert.equal((await s.call('POST', '/expenses', e)).status, 400); // one photo, one expense
  assert.equal((await s.ok('GET', '/expenses')).rows.find((x: any) => x.payee === 'Shop').files.length, 1);
});
const good = {
  is_receipt: true,
  payee: 'Naivas',
  date: '2026-07-02',
  total: '1160.00',
  currency: 'KES',
  vat: '160.00',
  reference: 'R-77',
  description: 'Office tea',
  account_code: '6050',
  unclear: '',
};
test('receipt reading fills in a form, and only when the owner allows it', async () => {
  const f = (await upload(png)).body.id,
    read = () => s.call('POST', `/ai/receipts/${f}`);
  reply = { json: good };
  assert.equal((await read()).status, 400);
  assert.equal(asked, null); // off until turned on, and nothing was sent
  await s.ok('PUT', '/ai', { enabled: true });
  const r = await read();
  assert.equal(r.status, 200);
  assert.deepEqual(
    [r.body.payee, r.body.total, r.body.accountId, r.body.taxRateId, r.body.notes],
    ['Naivas', '1160.00', acc['6050'], rate['VAT 16%'], []],
  );
  assert.equal(asked.headers['x-api-key'], 'test-key');
  assert.equal(asked.body.model, 'claude-haiku-5-5');
  assert.equal(asked.body.output_config.format.type, 'json_schema');
  assert.equal(
    (await s.ok('GET', '/expenses')).rows.some((x: any) => x.payee === 'Naivas'),
    false,
  ); // nothing is saved by itself
});
test('receipt reading distrusts what comes back', async () => {
  const f = (await upload(png)).body.id,
    read = () => s.call('POST', `/ai/receipts/${f}`);
  reply = { json: { ...good, total: '1e9', date: '2099-01-01', account_code: acc['1000'], vat: '900' } };
  let r = (await read()).body;
  assert.deepEqual([r.total, r.date, r.accountId], ['', '', '']);
  assert.ok(r.notes.length);
  reply = { json: { ...good, total: '1000.00', vat: '40.00', currency: 'USD' } };
  r = (await read()).body;
  assert.equal(r.taxRateId, '');
  assert.equal(r.notes.length, 2);
  await s.ok('POST', '/expenses', {
    date: '2026-07-02',
    payee: 'NAIVAS 12',
    paidFromId: acc['1000'],
    accountId: acc['6900'],
    taxRateId: null,
    total: '1160',
    reference: 'R-77',
  });
  reply = { json: good };
  r = (await read()).body;
  assert.match(r.notes[0], /already be recorded/);
  assert.equal(r.accountId, acc['6900']); // your own past choice wins
  for (const bad of [{ json: good, stop: 'max_tokens' }, { json: { hello: 1 } }, { status: 500, body: {} }]) {
    reply = bad;
    assert.equal((await read()).status, 502);
  }
  reply = { json: { ...good, is_receipt: false } };
  assert.equal((await read()).status, 400);
});
test('statement lines remember what you chose last time', async () => {
  await s.ok('POST', `/banking/${acc['1000']}/import`, {
    filename: 'b.csv',
    rows: [
      { date: '2026-08-01', description: 'FUEL STATION 0387', reference: '', amount: '-900' },
      { date: '2026-08-01', description: 'Something new', reference: '', amount: '-5' },
    ],
  });
  const l = (await s.ok('GET', `/banking/${acc['1000']}/lines?status=unmatched`)).rows;
  assert.equal(l[0].before.accountId, acc['6040']);
  assert.equal(l[1].before, null);
});
test('search finds documents and people, only in your own business', async () => {
  const r = await s.ok('GET', '/search?q=INV-00001');
  assert.equal(r.documents[0].number, 'INV-00001');
  assert.equal((await s.ok('GET', '/search?q=ziw')).contacts[0].name, 'Ziwa');
  assert.equal((await s.ok('GET', '/search?q=%25')).contacts.length, 0);
  assert.deepEqual(await stranger.ok('GET', '/search?q=INV'), { documents: [], contacts: [] });
});
test('hiding a feature tidies the menu and touches no data', async () => {
  const before = (await s.ok('GET', '/items')).length;
  await s.ok('PUT', '/orgs/current/features', { features: ['quotes', 'quotes'] });
  assert.deepEqual((await s.ok('GET', '/auth/me')).orgs[0].features, ['quotes']);
  assert.equal((await s.ok('GET', '/items')).length, before);
  assert.equal((await s.call('PUT', '/orgs/current/features', { features: ['nonsense'] })).status, 400);
  const h = await s.ok('GET', '/reports/dashboard?today=2026-12-31');
  assert.equal(h.todo.bank, 2);
  assert.equal(h.started.invoice, true);
});
test('after all of this, everything still agrees', async () => {
  await ties();
  const b = await s.ok('GET', '/reports/balance-sheet?asOf=2027-01-01');
  assert.equal(b.totalAssets, b.totalLiabilitiesAndEquity);
});
