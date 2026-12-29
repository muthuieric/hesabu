// Selling goods with eTIMS: movements, what is left, and accepting suppliers' invoices. KRA is played by a small server that keeps its own count.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { join, require, Session, setup, startTestApp } from './helper.mts';

const s = new Session(),
  buyer = new Session(),
  seller = new Session(),
  other = new Session();
const acc: Record<string, string> = {},
  rate: Record<string, string> = {},
  item: Record<string, string> = {};
let run: any,
  admin: any,
  fake: any,
  customer = '',
  supplier = '';
const kra = {
  mode: 'ok' as 'ok' | 'down' | 'lost' | 'refuse',
  log: [] as { path: string; body: any }[],
  items: new Map<string, any>(),
  sales: new Set<string>(),
  moves: new Map<number, any>(),
  count: new Map<string, number>(), // KRA's own sum of what came in and went out
  left: new Map<string, number>(),
  bought: new Map<number, any>(),
  list: [] as any[],
  complaints: [] as string[],
};
const cents = (v: number) => Math.round(v * 100);
/** The arithmetic KRA is known to check, on every line of every message. */
const lineOk = (l: any, dc: string) => {
  if (cents(l.prc * l.qty) !== cents(l.splyAmt)) kra.complaints.push(`price: ${JSON.stringify(l)}`);
  if (cents(l.splyAmt) - cents(l[dc]) !== cents(l.totAmt)) kra.complaints.push(`discount: ${JSON.stringify(l)}`);
  if (l[dc] < 0 || !Number.isInteger(cents(l.qty))) kra.complaints.push(`numbers: ${JSON.stringify(l)}`);
};
const sales = () => kra.log.filter((c) => c.path === '/saveTrnsSalesOsdc');
const moved = (type?: string) => [...kra.moves.values()].filter((m) => !type || m.sarTyCd === type);

before(async () => {
  fake = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const path = q.url!.split('?')[0],
        body = JSON.parse(raw),
        send = (resultCd: string, data: any = null) => {
          r.writeHead(200, { 'content-type': 'application/json' });
          r.end(JSON.stringify({ resultCd, resultMsg: resultCd === '000' ? 'ok' : 'no', data }));
        };
      if (kra.mode === 'down') return r.destroy();
      kra.log.push({ path, body });
      if (path === '/selectInitOsdcInfo') return send('000', { info: { cmcKey: 'very-secret', sdcId: 'KRACU01' } });
      if (path === '/saveItem') {
        kra.items.set(body.itemCd, body);
        return send('000');
      }
      const known = (code: string) => kra.items.has(code) || kra.complaints.push(`unknown item ${code}`);
      if (path === '/saveTrnsSalesOsdc') {
        for (const l of body.itemList) known(l.itemCd) && lineOk(l, 'dcAmt');
        kra.sales.add(body.trdInvcNo);
        return send('000', { curRcptNo: body.invcNo, rcptSign: 'V249J39CFJ48HE2W', intrlData: 'X', sdcDateTime: '20261101120000' });
      }
      if (path === '/insertStockIO') {
        if (kra.mode === 'refuse') return send('910');
        if (kra.moves.has(body.sarNo)) return send('994');
        const out = Number(body.sarTyCd) > 10;
        for (const l of body.itemList) {
          known(l.itemCd);
          lineOk(l, 'totDcAmt');
          kra.count.set(l.itemCd, (kra.count.get(l.itemCd) ?? 0) + (out ? -l.qty : l.qty));
        }
        const add = (k: string) => body.itemList.reduce((a: number, l: any) => a + cents(l[k]), 0);
        if (cents(body.totAmt) !== add('totAmt') || cents(body.totTaxAmt) !== add('taxAmt')) kra.complaints.push('movement totals');
        const n = body.remark.match(/(?:INV|CN)-\d+/)?.[0];
        if (['11', '03'].includes(body.sarTyCd) && !kra.sales.has(n)) kra.complaints.push(`movement of ${n} came before its invoice`);
        kra.moves.set(body.sarNo, body);
        return kra.mode === 'lost' ? r.destroy() : send('000');
      }
      if (path === '/saveStockMaster') {
        known(body.itemCd);
        if (Math.abs((kra.count.get(body.itemCd) ?? 0) - body.rsdQty) > 0.011)
          kra.complaints.push(`left ${body.rsdQty} but counted ${kra.count.get(body.itemCd)} of ${body.itemCd}`);
        kra.left.set(body.itemCd, body.rsdQty);
        return send('000');
      }
      if (path === '/selectTrnsPurchaseSalesList') return kra.list.length ? send('000', { saleList: kra.list }) : send('001');
      if (path === '/insertTrnsPurchase') {
        if (kra.mode === 'refuse') return send('910');
        if (kra.bought.has(body.invcNo)) return send('994');
        kra.bought.set(body.invcNo, body);
        return kra.mode === 'lost' ? r.destroy() : send('000');
      }
      send('000');
    });
  });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', () => ok()));
  process.env.ETIMS_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.APP_SECRET = 'x'.repeat(40);
  run = await startTestApp();
  const { Client } = require('pg');
  admin = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await admin.connect();
  await setup(s, 'duka');
  await setup(other, 'stranger');
  await setup(buyer, 'buyer');
  await setup(seller, 'seller');
  await join(s, buyer, 'buyer@test.local', { role: 'purchases' });
  await join(s, seller, 'seller@test.local', { role: 'sales' });
  for (const a of await s.ok('GET', '/accounts')) acc[a.code] = a.id;
  for (const r of await s.ok('GET', '/tax-rates')) rate[r.name] = r.id;
  customer = (await s.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa', taxPin: 'P987654321Z' })).id;
  supplier = (await s.ok('POST', '/contacts', { kind: 'supplier', name: 'Jumla Ltd', taxPin: 'P111111111B' })).id;
  for (const [sku, name, tax] of [
    ['SUG', 'Sugar 1 kg', 'VAT 16%'],
    ['OIL', 'Cooking oil', 'VAT 16%'],
    ['FLO', 'Maize flour', 'Zero-rated'],
  ])
    item[sku] = (await s.ok('POST', '/items', product(sku, name, tax))).id;
  for (const [k, q] of [
    ['SUG', '100'],
    ['OIL', '40'],
  ])
    await s.ok('POST', `/items/${item[k]}/adjust`, {
      date: '2026-10-01',
      quantity: q,
      unitCost: '90',
      accountId: acc['5100'],
      note: 'Count',
    });
});
after(async () => {
  await admin?.end();
  await run?.stop();
  fake?.close();
});
const product = (sku: string, name: string, tax: string, over: object = {}) => ({
  sku,
  name,
  kind: 'stock',
  salePrice: '130',
  purchasePrice: '90',
  incomeAccountId: acc['4000'] ?? acc['4100'],
  expenseAccountId: acc['5000'],
  taxRateId: rate[tax],
  reorderLevel: '0',
  isActive: true,
  ...over,
});
const line = (sku: string, quantity: string, unitPrice: string, tax = 'VAT 16%') => ({
  description: sku,
  quantity,
  unitPrice,
  accountId: acc['4100'],
  taxRateId: rate[tax],
  itemId: item[sku],
});
const make = async (kind: string, lines: object[], over: object = {}) => {
  const buying = ['bill', 'supplier_credit'].includes(kind);
  const { id } = await s.ok('POST', '/documents', {
    kind,
    contactId: buying ? supplier : customer,
    issueDate: '2026-11-05',
    dueDate: '2026-11-30',
    lines: lines.map((l) => ({ ...l, ...(buying ? { accountId: acc['5000'] ?? acc['6100'] } : {}) })),
    ...over,
  });
  return { id, ...(await s.ok('POST', `/documents/${id}/post`)) };
};
const etims = () => run.app.get(require('../dist/etims/etims.js').Etims);
const send = async () => {
  await admin.query(
    'UPDATE etims_stock SET next_try = now(); UPDATE etims_products SET next_try = now(); UPDATE etims_purchases SET next_try = now(); UPDATE etims_submissions SET next_try = now()',
  );
  await etims().sendAll();
};
const options = (over: object = {}) => ({
  isActive: true,
  taxableIncludesVat: true,
  classes: Object.values(acc).length ? [{ accountId: acc['4100'], code: '5019000000' }] : [],
  ...over,
});
const codeOf = async (sku: string) =>
  (await admin.query('SELECT item_code FROM etims_products WHERE item_id = $1', [item[sku]])).rows[0]?.item_code;
const same = async () => {
  for (const i of await s.ok('GET', '/items')) {
    const c = await codeOf(i.sku);
    if (c) assert.equal(kra.left.get(c), Math.round(Number(i.quantity) * 100) / 100, `${i.name} at KRA`);
  }
  assert.deepEqual(kra.complaints, []);
};

test('the stock you already have is sent first, once a class is known', async () => {
  await s.ok('POST', '/etims/connect', { environment: 'sandbox', tin: 'P123456789A', branch: '00', deviceSerial: 'DEV1' });
  await s.ok('PUT', '/etims/settings', { isActive: true, taxableIncludesVat: true, classes: [], sendsStock: true });
  await send();
  let d = await s.ok('GET', '/etims/settings');
  assert.equal(d.stock.length, 1);
  assert.equal(d.stock[0].status, 'rejected');
  assert.match(d.stock[0].error, /KRA item class/);
  assert.equal(kra.moves.size, 0);
  for (const [sku, name, tax] of [
    ['SUG', 'Sugar 1 kg', 'VAT 16%'],
    ['OIL', 'Cooking oil', 'VAT 16%'],
    ['FLO', 'Maize flour', 'Zero-rated'],
  ])
    await s.ok('PUT', `/items/${item[sku]}`, product(sku, name, tax, { etimsClass: '5016150900' }));
  await send(); // goes by itself now that the class is known
  d = await s.ok('GET', '/etims/settings');
  assert.deepEqual([d.stock.length, d.stockWaiting, d.balances.length], [0, 0, 0]);
  const [first] = moved();
  assert.deepEqual([first.sarNo, first.sarTyCd, first.totItemCnt], [1, '06', 2]); // the refusal used no number
  assert.equal(kra.items.get(first.itemList[0].itemCd).itemTyCd, '2');
  assert.match(first.itemList[0].itemCd, /^KE2NTXU\d{7}$/);
  await same();
  await s.ok('PUT', '/etims/settings', options()); // saving again sends nothing twice, and leaves the choice on
  await send();
  assert.equal(kra.moves.size, 1);
  assert.equal((await s.ok('GET', '/etims/settings')).settings.sends_stock, true);
});

test('sales, returns, purchases, losses and voids all reach KRA, each with its own reason, and the count agrees', async () => {
  const inv = await make('invoice', [line('SUG', '3', '33.33'), line('SUG', '2', '130'), line('OIL', '1.333', '250')]);
  await send();
  const sale = sales().at(-1)!.body,
    out = moved('11').at(-1)!;
  assert.equal(sale.itemList[0].qty, 3); // the true quantity, although 115.99 cannot be divided by 3
  assert.ok(sale.itemList[0].dcAmt > 0 && sale.itemList[0].dcAmt <= 0.03);
  assert.equal(out.itemList.find((l: any) => l.itemNm === 'Sugar 1 kg').qty, 5);
  assert.equal(cents(out.totAmt), cents(sale.totAmt));
  assert.equal(out.custTin, 'P987654321Z');
  await make('credit_note', [line('SUG', '1', '130')], { sourceId: inv.id });
  await send();
  assert.equal(moved('03').at(-1)!.orgSarNo, out.sarNo);
  const bill = await make('bill', [line('SUG', '10', '95'), line('FLO', '20', '60', 'Zero-rated')]);
  await make('supplier_credit', [line('SUG', '2', '95')], { sourceId: bill.id });
  await s.ok('POST', `/items/${item.OIL}/adjust`, {
    date: '2026-11-06',
    quantity: '-1',
    accountId: acc['5100'],
    note: 'Broke',
    discarded: true,
  });
  await s.ok('POST', `/items/${item.OIL}/adjust`, { date: '2026-11-06', quantity: '-1', accountId: acc['5100'], note: 'Count' });
  const wrong = await make('bill', [line('OIL', '4', '90')]);
  await s.ok('POST', `/documents/${wrong.id}/void`, { date: '2026-11-07' });
  await send();
  assert.deepEqual(
    moved()
      .slice(3)
      .map((m) => m.sarTyCd),
    ['02', '12', '15', '16', '02', '16'],
  );
  assert.equal(moved('12')[0].orgSarNo, moved('02')[0].sarNo);
  await same();
});

test('moving goods between your own branches is not reported', async () => {
  const b = await s.ok('POST', '/locations', { name: 'Thika' }),
    n = kra.moves.size;
  await s.ok('POST', '/items/transfer', {
    date: '2026-11-08',
    fromId: null,
    toId: b.id,
    note: null,
    lines: [{ itemId: item.SUG, quantity: '5' }],
  });
  await send();
  assert.equal(kra.moves.size, n);
  await same();
});

test('an outage or a lost answer never counts anything twice, and a sale always goes before its movement', async () => {
  kra.mode = 'down';
  await make('invoice', [line('SUG', '4', '130')]);
  await s.ok('POST', `/items/${item.FLO}/adjust`, { date: '2026-11-09', quantity: '5', accountId: acc['5100'], note: 'Found' });
  await send();
  const n = kra.moves.size;
  kra.mode = 'lost';
  await send();
  await send();
  kra.mode = 'ok';
  await Promise.all([send(), send()]);
  await send();
  assert.equal(kra.moves.size, n + 2);
  await same();
});

test('what KRA refuses is set aside, does not hold up the rest, and can be left out', async () => {
  kra.mode = 'refuse';
  await s.ok('POST', `/items/${item.SUG}/adjust`, { date: '2026-11-10', quantity: '-1', accountId: acc['5100'], note: 'Gone' });
  await send();
  kra.mode = 'ok';
  await s.ok('POST', `/items/${item.OIL}/adjust`, { date: '2026-11-10', quantity: '-1', accountId: acc['5100'], note: 'Gone' });
  await send();
  const d = await s.ok('GET', '/etims/settings');
  assert.deepEqual(
    d.stock.map((x: any) => [x.goods, x.what, x.status]),
    [['Sugar 1 kg', 'Taken away', 'rejected']],
  );
  assert.equal(kra.left.get(await codeOf('SUG')), Number((await s.ok('GET', '/items')).find((i: any) => i.sku === 'SUG').quantity) + 1); // not told yet
  assert.equal((await s.ok('GET', '/reports/dashboard?today=2026-11-10')).todo.kra_stock, 1);
  assert.equal((await seller.call('POST', `/etims/stock/${d.stock[0].id}/leave-out`)).status, 403);
  kra.count.set((await codeOf('SUG'))!, kra.count.get((await codeOf('SUG'))!)! - 1); // as if corrected on the portal
  await s.ok('POST', `/etims/stock/${d.stock[0].id}/leave-out`);
  await same();
});

test('stock that moved while sending was off is made up when it is turned on again', async () => {
  // What was left out before is included, so the pretend portal correction is taken back first.
  const sug = (await codeOf('SUG'))!;
  kra.count.set(sug, kra.count.get(sug)! + 1);
  await s.ok('PUT', '/etims/settings', options({ sendsStock: false }));
  await s.ok('POST', `/items/${item.SUG}/adjust`, { date: '2026-11-11', quantity: '-7', accountId: acc['5100'], note: 'Quiet' });
  await s.ok('POST', `/items/${item.FLO}/adjust`, { date: '2026-11-11', quantity: '6', accountId: acc['5100'], note: 'Quiet' });
  await send();
  const n = kra.moves.size;
  await s.ok('PUT', '/etims/settings', options({ sendsStock: true }));
  await send();
  assert.equal(kra.moves.size, n + 2);
  await same();
});

/* ------------------------------------------------------------ purchases */
const theirs = (no: number, net: number, over: any = {}) => {
  const tax = Math.round(net * 16) / 100,
    total = Math.round((net + tax) * 100) / 100;
  return {
    spplrTin: 'P111111111B',
    spplrNm: 'JUMLA LIMITED',
    spplrBhfId: '00',
    spplrInvcNo: no,
    rcptTyCd: 'S',
    pmtTyCd: '01',
    cfmDt: '2026-11-12 10:00:00',
    salesDt: '20261112',
    totItemCnt: 1,
    taxblAmtB: total,
    taxRtB: 16,
    taxAmtB: tax,
    totTaxblAmt: total,
    totTaxAmt: tax,
    totAmt: total,
    itemList: [
      {
        itemSeq: 1,
        itemCd: 'KE2NTXU0000009',
        itemClsCd: '5016150900',
        itemNm: 'Sugar 1 kg',
        bcd: null,
        pkgUnitCd: 'NT',
        pkg: 1,
        qtyUnitCd: 'U',
        qty: 10,
        prc: total / 10,
        splyAmt: total,
        dcRt: 0,
        dcAmt: 0,
        taxTyCd: 'B',
        taxblAmt: total,
        taxAmt: tax,
        totAmt: total,
      },
    ],
    ...over,
  };
};
const inbox = (show = 'new') => s.ok('GET', `/etims-purchases?show=${show}`);
const find = async (no: string, show = 'new') => (await inbox(show)).rows.find((r: any) => r.invoice_no === no);

test('invoices from suppliers arrive once, safely, and nothing is accepted without a person', async () => {
  assert.equal((await s.call('POST', '/etims-purchases/fetch')).status, 400); // still off
  await s.ok('PUT', '/etims/settings', options({ sendsPurchases: true }));
  kra.list = [
    theirs(501, 900),
    theirs(502, 500),
    theirs(503, 700, { spplrTin: 'A222222222C', spplrNm: '<img src=x onerror=alert(1)> Mpya' }),
    theirs(504, 1, { spplrTin: 'not a pin' }),
    theirs(505, 1, { salesDt: '2026-99' }),
    { nonsense: true },
  ];
  assert.equal((await s.ok('POST', '/etims-purchases/fetch')).found, 3);
  assert.equal((await s.ok('POST', '/etims-purchases/fetch')).found, 0);
  const d = await inbox();
  assert.equal(d.on, true);
  assert.equal(d.rows.length, 3);
  await send();
  assert.equal(kra.bought.size, 0);
  assert.equal((await seller.call('GET', '/etims-purchases')).status, 403);
  assert.equal((await buyer.call('GET', '/etims-purchases')).status, 200);
  assert.equal((await other.ok('GET', '/etims-purchases')).rows.length, 0);
  assert.equal((await other.call('POST', `/etims-purchases/${d.rows[0].id}/hide`, { hidden: true })).status, 404);
  assert.deepEqual((await s.ok('GET', '/auth/me')).orgs[0].kra, ['stock', 'purchases']);
});

test('an invoice is matched with a bill, but only when the money, the VAT and the PIN agree', async () => {
  const wrong = await make('bill', [line('SUG', '10', '80')]),
    vat = await make('bill', [line('SUG', '10', '104.4', 'Zero-rated')]),
    right = await make('bill', [line('SUG', '10', '90')], { issueDate: '2026-11-13' });
  const p = await find('501');
  assert.equal(
    p.matches.some((m: any) => m.id === right.id),
    true,
  );
  assert.equal(
    p.matches.some((m: any) => m.id === wrong.id),
    false,
  );
  const accept = (id: string, costId: string, kind = 'bill') => buyer.call('POST', `/etims-purchases/${id}/accept`, { kind, costId });
  assert.match((await accept(p.id, wrong.id)).body.message, /KRA has 1044.00/);
  assert.match((await accept(p.id, vat.id)).body.message, /VAT/);
  assert.match((await accept((await find('503')).id, right.id)).body.message, /PIN/);
  assert.equal((await accept(p.id, right.id, 'supplier_credit')).status, 400);
  assert.equal((await accept(p.id, right.id)).body.status, 'accepted');
  const [x] = kra.bought.values();
  assert.deepEqual(
    [x.invcNo, x.orgInvcNo, x.spplrTin, x.spplrInvcNo, x.rcptTyCd, x.pchsSttsCd, x.pchsDt, x.totAmt, x.totTaxAmt, x.taxAmtB],
    [1, 0, 'P111111111B', 501, 'P', '02', '20261112', 1044, 144, 144],
  );
  assert.equal(x.itemList[0].spplrItemCd, 'KE2NTXU0000009');
  assert.equal((await s.ok('GET', `/documents/${right.id}`)).etims_no, '501');
  assert.equal((await accept(p.id, right.id)).status, 409);
  assert.match((await s.call('POST', `/documents/${right.id}/void`, { date: '2026-11-20' })).body.message, /cannot be voided/);
});

test('a lost answer is not sent as a second purchase, and an expense works the same way', async () => {
  const e = await s.ok('POST', '/expenses', {
    date: '2026-11-12',
    payee: 'Jumla',
    description: null,
    reference: null,
    paidFromId: acc['1000'],
    accountId: acc['6100'] ?? acc['6000'],
    taxRateId: rate['VAT 16%'],
    total: '580.00',
    fileIds: [],
  });
  const p = await find('502');
  assert.deepEqual(
    p.matches.map((m: any) => m.kind),
    ['expense'],
  );
  kra.mode = 'lost';
  assert.equal((await s.ok('POST', `/etims-purchases/${p.id}/accept`, { kind: 'expense', costId: e.id })).status, 'queued');
  assert.match((await s.call('POST', `/expenses/${e.id}/void`, { date: '2026-11-20' })).body.message, /being told/);
  kra.mode = 'ok';
  await send();
  assert.equal((await find('502', 'done')).status, 'accepted');
  assert.equal(kra.bought.size, 2);
  assert.equal((await s.call('POST', `/expenses/${e.id}/void`, { date: '2026-11-20' })).status, 409);
});

test('a bill made from an invoice adds the stock, and posting it accepts the invoice', async () => {
  const p = await find('503');
  assert.doesNotMatch(p.supplier, /[\u0000-\u001f]/);
  const d = await buyer.ok('POST', `/etims-purchases/${p.id}/draft`, { accountId: acc['6100'] ?? acc['6000'] });
  assert.equal((await s.call('POST', `/etims-purchases/${p.id}/draft`, { accountId: acc['6100'] ?? acc['6000'] })).status, 409);
  await s.ok('DELETE', `/documents/${d.id}`); // changes their mind: only the link goes
  assert.equal((await find('503')).document_id, null);
  const again = await s.ok('POST', `/etims-purchases/${p.id}/draft`, { accountId: acc['6100'] ?? acc['6000'] }),
    b = await s.ok('GET', `/documents/${again.id}`);
  assert.deepEqual(
    [b.kind, b.total, b.tax_total, b.etims_no, b.tax_pin, b.issue_date],
    ['bill', '812.00', '112.00', '503', 'A222222222C', '2026-11-12'],
  );
  assert.equal(b.lines[0].item_id, item.SUG);
  await s.ok('POST', `/documents/${again.id}/post`);
  await send();
  assert.equal((await find('503', 'done')).cost_number, (await s.ok('GET', `/documents/${again.id}`)).number);
  assert.equal(kra.bought.size, 3);
  await same();
});

test('a supplier credit note names the purchase it belongs to, and refusals can be undone', async () => {
  kra.list = [theirs(601, 180, { rcptTyCd: 'R' }), theirs(602, 300)];
  await s.ok('POST', '/etims-purchases/fetch');
  const first = (await find('501', 'done')).document_id,
    c = await make('supplier_credit', [line('SUG', '2', '90')], { sourceId: first, issueDate: '2026-11-14' }),
    p = await find('601');
  assert.deepEqual(
    p.matches.map((m: any) => m.id),
    [c.id],
  );
  assert.equal((await s.ok('POST', `/etims-purchases/${p.id}/accept`, { kind: 'supplier_credit', costId: c.id })).status, 'accepted');
  assert.deepEqual([kra.bought.get(4).rcptTyCd, kra.bought.get(4).orgInvcNo], ['R', 1]);
  const b = await make('bill', [line('SUG', '10', '30')], { issueDate: '2026-11-12' }),
    q = await find('602');
  await send();
  kra.mode = 'refuse';
  assert.equal((await s.ok('POST', `/etims-purchases/${q.id}/accept`, { kind: 'bill', costId: b.id })).status, 'rejected');
  kra.mode = 'ok';
  await s.ok('POST', `/etims-purchases/${q.id}/undo`);
  await s.ok('POST', `/etims-purchases/${q.id}/hide`, { hidden: true });
  assert.equal((await find('602', 'hidden')).status, 'hidden');
  await s.ok('POST', `/documents/${b.id}/void`, { date: '2026-11-20' });
  await send();
  await same();
});

test('another PIN on the same device starts from nothing', async () => {
  await s.ok('POST', '/etims/connect', { environment: 'sandbox', tin: 'P123456789B', branch: '00', deviceSerial: 'DEV2' });
  kra.count.clear();
  kra.left.clear();
  kra.items.clear();
  const n = kra.moves.size;
  await s.ok('PUT', '/etims/settings', options());
  await send();
  assert.ok(kra.moves.size > n);
  await same();
});

test('the books still balance, and stock equals its account', async () => {
  const tb = await s.ok('GET', '/reports/trial-balance?asOf=2027-12-31');
  assert.equal(tb.debit, tb.credit);
  const v = await s.ok('GET', '/items/report/valuation?asOf=2027-12-31'),
    a = (await s.ok('GET', '/accounts')).find((x: any) => /^(stock|inventory)$/i.test(x.name) || x.system_key === 'stock');
  assert.equal(v.total, a.balance);
});
