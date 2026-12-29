// A second set of books, kept here in whole cents with no code from Hesabu, beside hundreds of random transactions.
// Every report has to agree with it to the cent. AUDIT_SEED and AUDIT_STEPS run other mixes.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { require, Session, setup, startTestApp } from './helper.mts';

const SEED = Number(process.env.AUDIT_SEED ?? 20261229),
  STEPS = Number(process.env.AUDIT_STEPS ?? 260);
let state = SEED >>> 0;
const rnd = () => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)),
  pick = <T,>(l: T[]) => l[int(0, l.length - 1)],
  chance = (p: number) => rnd() < p;
/** "12.3456" as a whole number of 1/10^places. */
const big = (s: string, places: number) => {
  const neg = s.startsWith('-'),
    [w, f = ''] = s.replace('-', '').split('.');
  assert.ok(f.length <= places || /^0*$/.test(f.slice(places)), s);
  const v = BigInt(w + f.padEnd(places, '0').slice(0, places));
  return neg ? -v : v;
};
const cents = (s: string) => big(s, 2);
const show = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;
/** Division, with a half going away from zero. */
const div = (a: bigint, b: bigint) => {
  const n = a < 0n ? -a : a,
    q = (2n * n + b) / (2n * b);
  return a < 0n ? -q : q;
};
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const decimal = (lo: number, hi: number, places: number) =>
  `${int(lo, hi)}${places ? `.${String(int(0, 10 ** places - 1)).padStart(places, '0')}` : ''}`;
const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);

const s = new Session();
const id: Record<string, string> = {},
  type: Record<string, string> = {},
  sub: Record<string, string> = {},
  code: Record<string, string> = {};
let run: any,
  rates: { id: string | null; pct: string }[] = [];
interface Doc {
  id: string;
  kind: string;
  who: string;
  date: string;
  due: string;
  cur: string;
  fx: string;
  total: bigint;
  base: bigint;
  left: bigint;
  baseLeft: bigint;
  gone?: string;
  settled: { on: string; base: bigint; until?: string }[];
  post: [string, bigint][];
  goods: { item: string; q: bigint; cost: bigint }[];
}
const books: { date: string; code: string; v: bigint; manual?: boolean }[] = [],
  docs: Doc[] = [],
  paid: {
    id: string;
    on: string;
    void?: boolean;
    post: [string, bigint][];
    parts: { d: Doc; amount: bigint; base: bigint; ev: Doc['settled'][0] }[];
  }[] = [],
  stock: Record<string, { q: bigint; v: bigint }> = {};
const write = (date: string, lines: [string, bigint][], manual = false) => {
  assert.equal(
    lines.reduce((a, l) => a + l[1], 0n),
    0n,
    'this test balances too',
  );
  for (const [c, v] of lines) if (v) books.push({ date, code: c, v, manual });
};
const back = (lines: [string, bigint][]) => lines.map(([c, v]) => [c, -v] as [string, bigint]);
const count: Record<string, number> = {};
const did = (k: string) => (count[k] = (count[k] ?? 0) + 1);

before(async () => {
  run = await startTestApp();
  await setup(s, 'audit');
  await s.ok('POST', '/tax-rates', { name: 'VAT 8%', rate: '8' });
  for (const a of await s.ok('GET', '/accounts')) {
    id[a.code] = a.id;
    code[a.id] = a.code;
    type[a.code] = a.type;
    sub[a.code] = a.subtype;
  }
  rates = [{ id: null, pct: '0' }, ...(await s.ok('GET', '/tax-rates')).map((r: any) => ({ id: r.id, pct: r.rate }))];
});
after(() => run?.stop());

const who: Record<string, string[]> = { customer: [], supplier: [] };
async function document(kind: string, clock: number) {
  const buying = kind === 'bill' || kind === 'supplier_credit',
    credit = kind === 'credit_note' || kind === 'supplier_credit',
    foreign = !credit && chance(0.25),
    fx = foreign ? decimal(100, 150, 6) : '1',
    f = big(fx, 6);
  const goods: Doc['goods'] = [],
    post: Record<string, bigint> = {},
    add = (c: string, v: bigint) => (post[c] = (post[c] ?? 0n) + v);
  let total = 0n,
    base = 0n,
    tax = 0n;
  const used = new Set<string>(),
    lines = [];
  for (let i = int(1, 6); i > 0; i--) {
    const r = pick(rates),
      free = Object.keys(stock).filter((x) => !used.has(x) && (buying || stock[x].q > 0n)),
      item = !credit && free.length && chance(0.4) ? pick(free) : null;
    let quantity = decimal(0, 40, pick([0, 0, 1, 2, 4]));
    if (!/[1-9]/.test(quantity)) quantity = '1';
    if (item && !buying && big(quantity, 4) > stock[item].q)
      quantity = `${stock[item].q / 10000n}.${String(stock[item].q % 10000n).padStart(4, '0')}`;
    const unitPrice = decimal(1, foreign ? 90 : 9000, pick([0, 2, 2, 3, 4])),
      discountPercent = chance(0.3) ? decimal(0, 60, pick([0, 1, 4])) : null,
      account = buying ? pick(['6000', '6040', '6070', '5000']) : pick(['4000', '4100']);
    const net = div(big(quantity, 4) * big(unitPrice, 4) * (1000000n - big(discountPercent ?? '0', 4)), 1000000000000n),
      t = div(net * big(r.pct, 4), 1000000n),
      bn = div(net * f, 1000000n),
      bt = div(t * f, 1000000n);
    total += net + t;
    base += bn + bt;
    tax += bt;
    if (item) used.add(item);
    add(item && buying ? '1300' : account, bn);
    if (item) goods.push({ item, q: big(quantity, 4), cost: bn });
    lines.push({ description: `Line ${i}`, quantity, unitPrice, discountPercent, accountId: id[account], taxRateId: r.id, itemId: item });
  }
  if (total === 0n) return;
  const n = goods.length ? clock : Math.max(0, clock - int(0, 35)),
    contactId = pick(who[buying ? 'supplier' : 'customer']);
  const d = await s.ok('POST', '/documents', {
    kind,
    contactId,
    issueDate: day(n),
    dueDate: day(credit ? n : n + int(0, 45)),
    lines,
    ...(foreign ? { currency: 'USD', fxRate: fx } : {}),
  });
  await s.ok('POST', `/documents/${d.id}/post`);
  // Which side each account goes on, for each kind of document.
  const sign = kind === 'invoice' || kind === 'supplier_credit' ? -1n : 1n,
    entry: [string, bigint][] = Object.entries(post).map(([c, v]) => [c, v * sign]);
  entry.push([buying ? '1200' : '2100', tax * sign], [buying ? '2000' : '1100', -base * sign]);
  for (const g of goods) {
    const st = stock[g.item];
    if (buying) {
      st.q += g.q;
      st.v += g.cost;
    } else {
      g.cost = g.q === st.q ? st.v : div(st.v * g.q, st.q);
      st.q -= g.q;
      st.v -= g.cost;
      entry.push(['5000', g.cost], ['1300', -g.cost]);
    }
  }
  write(day(n), entry);
  docs.push({
    id: d.id,
    kind,
    who: contactId,
    date: day(n),
    due: day(credit ? n : n),
    cur: foreign ? 'USD' : 'KES',
    fx,
    total,
    base,
    left: total,
    baseLeft: base,
    settled: [],
    post: entry,
    goods,
  });
  docs.at(-1)!.due = (await s.ok('GET', `/documents/${d.id}`)).due_date;
  did(kind);
}
async function payment(clock: number) {
  const kind = pick(['received', 'received', 'made', 'refund', 'refund_in']),
    of = { received: 'invoice', made: 'bill', refund: 'credit_note', refund_in: 'supplier_credit' }[kind]!;
  const open = docs.filter((d) => d.kind === of && !d.gone && d.left > 0n);
  if (!open.length) return;
  const first = pick(open),
    chosen = open.filter((d) => d.who === first.who && d.cur === first.cur).slice(0, int(1, 4)),
    fx = first.cur === 'KES' ? '1' : decimal(100, 150, 6);
  const parts = chosen.map((d) => {
    const amount = chance(0.55) ? d.left : (d.left * BigInt(int(1, 99))) / 100n || 1n,
      base = amount === d.left ? d.baseLeft : min(d.baseLeft, div(amount * big(d.fx, 6), 1000000n));
    return { d, amount, base, ev: { on: day(clock), base } as Doc['settled'][0] };
  });
  const all = parts.reduce((a, p) => a + p.amount, 0n),
    cleared = parts.reduce((a, p) => a + p.base, 0n),
    settled = div(all * big(fx, 6), 1000000n);
  const keeps = first.cur === 'KES' && ['received', 'made'].includes(kind) && settled > 10000n && chance(0.3),
    wht = keeps ? div(settled * 5n, 100n) : 0n,
    vat = keeps && chance(0.5) ? div(settled * 2n, 100n) : 0n,
    bank = pick(['1000', '1010', '1020']),
    comes = kind === 'received' || kind === 'refund_in' ? 1n : -1n;
  const r = await s.call('POST', '/payments', {
    kind,
    contactId: first.who,
    date: day(clock),
    accountId: id[bank],
    method: 'bank',
    fxRate: first.cur === 'KES' ? null : fx,
    wht: show(wht),
    vatWithheld: show(vat),
    allocations: parts.map((p) => ({ documentId: p.d.id, amount: show(p.amount) })),
  });
  if (settled - wht - vat <= 0n) return assert.equal(r.status, 400);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const entry: [string, bigint][] = [
    [bank, (settled - wht - vat) * comes],
    [comes > 0n ? '1250' : '2300', wht * comes],
    [comes > 0n ? '1260' : '2310', vat * comes],
    [kind === 'received' || kind === 'refund' ? '1100' : '2000', -cleared * comes],
    ['4950', (cleared - settled) * comes],
  ];
  write(day(clock), entry);
  for (const p of parts) {
    p.d.left -= p.amount;
    p.d.baseLeft -= p.base;
    p.d.settled.push(p.ev);
  }
  paid.push({ id: r.body.id, on: day(clock), post: entry, parts });
  did(kind);
}
async function step(clock: number) {
  const x = rnd();
  if (x < 0.28) return document('invoice', clock);
  if (x < 0.48) return document('bill', clock);
  if (x < 0.53) return document('credit_note', clock);
  if (x < 0.57) return document('supplier_credit', clock);
  if (x < 0.77) return payment(clock);
  if (x < 0.86) {
    const r = pick(rates),
      total = decimal(1, 60000, 2),
      c = pick(['6030', '6040', '6080', '6900']),
      bank = pick(['1000', '1010', '1020']),
      n = Math.max(0, clock - int(0, 20)),
      net = div(cents(total) * 1000000n, 1000000n + big(r.pct, 4));
    if (!/[1-9]/.test(total)) return;
    await s.ok('POST', '/expenses', { date: day(n), payee: 'Shop', paidFromId: id[bank], accountId: id[c], taxRateId: r.id, total });
    write(day(n), [
      [c, net],
      ['1200', cents(total) - net],
      [bank, -cents(total)],
    ]);
    return did('expense');
  }
  if (x < 0.9) {
    const v = decimal(1, 90000, 2);
    await s.ok('POST', '/journal', {
      date: day(clock),
      memo: 'Capital',
      lines: [
        { accountId: id['1000'], debit: v },
        { accountId: id['3000'], credit: v },
      ],
    });
    write(
      day(clock),
      [
        ['1000', cents(v)],
        ['3000', -cents(v)],
      ],
      true,
    );
    return did('journal');
  }
  if (x < 0.94) {
    const c = pick(docs.filter((d) => d.kind === 'credit_note' && !d.gone && d.left > 0n)),
      i = c && docs.find((d) => d.kind === 'invoice' && d.who === c.who && d.cur === 'KES' && !d.gone && d.left > 0n);
    if (!i) return;
    const amount = chance(0.5) ? min(c.left, i.left) : (min(c.left, i.left) + 1n) / 2n;
    await s.ok('POST', '/credits', { creditId: c.id, invoiceId: i.id, amount: show(amount), date: day(clock) });
    for (const d of [c, i]) {
      d.left -= amount;
      d.baseLeft -= amount;
      d.settled.push({ on: day(clock), base: amount });
    }
    return did('credit used');
  }
  if (chance(0.5)) {
    const p = pick(paid.filter((x) => !x.void));
    if (!p) return;
    await s.ok('POST', `/payments/${p.id}/void`, { date: day(clock) });
    p.void = true;
    write(day(clock), back(p.post));
    for (const q of p.parts) {
      q.d.left += q.amount;
      q.d.baseLeft += q.base;
      q.ev.until = day(clock);
    }
    return did('payment voided');
  }
  const d = pick(docs.filter((d) => !d.gone && d.left === d.total && !(d.kind === 'bill' && d.goods.length)));
  if (!d) return;
  await s.ok('POST', `/documents/${d.id}/void`, { date: day(clock) });
  d.gone = day(clock);
  write(day(clock), back(d.post));
  for (const g of d.goods) {
    stock[g.item].q += g.q;
    stock[g.item].v += g.cost;
  }
  did('document voided');
}

const sums = (from: string, to: string, manual = true) => {
  const m: Record<string, bigint> = {};
  for (const b of books) if (b.date >= from && b.date <= to && (manual || !b.manual)) m[b.code] = (m[b.code] ?? 0n) + b.v;
  return m;
};
const of = (m: Record<string, bigint>, test: (c: string) => boolean) => Object.entries(m).reduce((a, [c, v]) => (test(c) ? a + v : a), 0n);
const profit = (m: Record<string, bigint>) => -of(m, (c) => type[c] === 'income' || type[c] === 'expense');
let compared = 0;
const same = (got: string | undefined, want: bigint, what: string) => {
  compared++;
  assert.equal(show(cents(got ?? '0')), show(want), what);
};
async function agree(on: string) {
  const all = sums('0000', on);
  const tb = await s.ok('GET', `/reports/trial-balance?asOf=${on}`);
  for (const c of Object.keys(id)) {
    const r = tb.rows.find((x: any) => x.code === c);
    same(r && show(cents(r.debit) - cents(r.credit)), all[c] ?? 0n, `trial balance ${c} on ${on}`);
  }
  assert.equal(tb.debit, tb.credit);
  const from = day(int(0, 200)) < on ? day(int(0, 100)) : '2026-01-01',
    m = sums(from <= on ? from : '2026-01-01', on),
    a = from <= on ? from : '2026-01-01';
  const pl = await s.ok('GET', `/reports/profit-and-loss?from=${a}&to=${on}`);
  same(pl.netProfit, profit(m), `profit ${a} to ${on}`);
  same(pl.income.total, -of(m, (c) => type[c] === 'income' && sub[c] !== 'other'), 'income');
  same(
    pl.costOfSales.total,
    of(m, (c) => sub[c] === 'cost-of-sales'),
    'cost of sales',
  );
  const bs = await s.ok('GET', `/reports/balance-sheet?asOf=${on}`);
  same(
    bs.totalAssets,
    of(all, (c) => type[c] === 'asset'),
    `assets on ${on}`,
  );
  assert.equal(bs.totalAssets, bs.totalLiabilitiesAndEquity);
  same(bs.equity.thisYearEarnings, profit(all), 'earnings');
  const v = await s.ok('GET', `/reports/vat?from=${a}&to=${on}`),
    t = sums(a, on, false);
  same(v.output, -(t['2100'] ?? 0n), 'VAT charged');
  same(v.input, t['1200'] ?? 0n, 'VAT paid');
  same(v.net, -(t['2100'] ?? 0n) - (t['1200'] ?? 0n) - (t['1260'] ?? 0n), 'VAT to pay');
  const lines = await s.ok('GET', `/tax-lines/vat?from=${a}&to=${on}`);
  for (const [side, total] of [
    ['sales', -(t['2100'] ?? 0n)],
    ['purchases', t['1200'] ?? 0n],
  ] as const)
    same(show(lines[side].reduce((x: bigint, r: any) => x + cents(r.tax), 0n)), total, `VAT on each of the ${side}`);
  for (const [side, kinds, ledger, turn] of [
    ['receivable', ['invoice', 'credit_note'], '1100', 1n],
    ['payable', ['bill', 'supplier_credit'], '2000', -1n],
  ] as const) {
    const want = [0n, 0n, 0n, 0n, 0n];
    for (const d of docs) {
      if (!(kinds as readonly string[]).includes(d.kind) || d.date > on || (d.gone && d.gone <= on)) continue;
      const open = d.base - d.settled.reduce((x, e) => (e.on <= on && !(e.until && e.until <= on) ? x + e.base : x), 0n),
        late = (Date.parse(on) - Date.parse(d.due)) / 86400000,
        credit = d.kind === kinds[1];
      want[credit || late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4] += credit ? -open : open;
    }
    const g = await s.ok('GET', `/reports/aged?side=${side}&asOf=${on}`);
    want.forEach((w, i) => same(g.buckets[i], w, `${side} column ${i} on ${on}`));
    same(g.total, (all[ledger] ?? 0n) * turn, `${side} and its account on ${on}`);
  }
  same((await s.ok('GET', `/items/report/valuation?asOf=${on}`)).total, all['1300'] ?? 0n, `stock on ${on}`);
  const cf = await s.ok('GET', `/reports/cash-flow?from=${a}&to=${on}`);
  same(
    cf.closing,
    of(all, (c) => sub[c] === 'bank'),
    `cash on ${on}`,
  );
  const l = await s.ok('GET', `/reports/account/${id['1000']}?from=${a}&to=${on}`);
  same(l.closing, all['1000'] ?? 0n, 'bank ledger');
}

test(`random business, seed ${SEED}: every report equals a second set of books`, async () => {
  for (const n of ['Ziwa', 'Baraka', 'Savanna']) who.customer.push((await s.ok('POST', '/contacts', { kind: 'customer', name: n })).id);
  for (const n of ['Jengo', 'Umeme', 'Duka']) who.supplier.push((await s.ok('POST', '/contacts', { kind: 'supplier', name: n })).id);
  for (const n of ['Cement', 'Paint', 'Nails', 'Wire']) {
    const i = await s.ok('POST', '/items', {
      sku: n,
      name: n,
      kind: 'stock',
      salePrice: '100',
      purchasePrice: '10',
      incomeAccountId: id['4000'],
      expenseAccountId: id['5000'],
      taxRateId: null,
      reorderLevel: '0',
      isActive: true,
    });
    stock[i.id] = { q: 0n, v: 0n };
  }
  for (let i = 0; i < STEPS; i++) {
    const clock = 36 + Math.floor((i / STEPS) * 300);
    await step(clock);
    if (i % 40 === 39) await agree(day(clock));
  }
  for (const n of [30, 80, 150, 220, 336, 364]) await agree(day(n)); // the past as well as today
  for (const d of docs) {
    const g = await s.ok('GET', `/documents/${d.id}`);
    same(g.total, d.total, `total of ${g.number}`);
    same(g.base_total, d.base, `${g.number} in shillings`);
    if (!d.gone) same(g.balance, d.left, `left on ${g.number}`);
  }
  for (const i of await s.ok('GET', '/items')) {
    assert.equal(big(i.quantity, 4), stock[i.id].q, i.name);
    same(i.value, stock[i.id].v, `value of ${i.name}`);
  }
  for (const side of ['customer', 'supplier'])
    for (const c of await s.ok('GET', `/contacts?kind=${side}`)) {
      const want = docs
        .filter((d) => d.who === c.id && !d.gone)
        .reduce((a, d) => a + (d.kind.includes('credit') ? -d.baseLeft : d.baseLeft), 0n);
      same(c.balance, want, `balance of ${c.name}`);
      const st = await s.ok('GET', `/contacts/${c.id}/statement?from=2026-01-01&to=2027-01-31`);
      same(st.closing, want, `statement of ${c.name}`);
    }
  const now = sums('0000', '9999');
  for (const a of await s.ok('GET', '/accounts'))
    same(a.balance, (now[a.code] ?? 0n) * (type[a.code] === 'asset' || type[a.code] === 'expense' ? 1n : -1n), `account ${a.code}`);
  console.log(`seed ${SEED}: ${JSON.stringify(count)}, ${books.length} ledger lines, ${compared} figures compared`);
});

test('payslips equal the published rules worked out a second way, for thousands of salaries', () => {
  const { computePayslip, ratesFor } = require('../dist/payroll/rates.js');
  const pct = (v: bigint, hundredths: bigint) => div(v * hundredths, 10000n);
  for (let i = 0; i < 5000; i++) {
    const basic = decimal(0, pick([15000, 60000, 200000, 1500000]), 2),
      old = chance(0.3),
      extra = chance(0.3) ? decimal(0, 50000, 2) : '0',
      work = () =>
        computePayslip(
          { basic, items: [{ kind: 'earning', name: 'x', amount: extra }], personalRelief: true, paysNssf: true, insurancePremium: '0' },
          ratesFor(old ? '2026-01' : '2026-12'),
        );
    const gross = cents(basic) + cents(extra),
      nssf = pct(min(gross, old ? 7200000n : 10800000n), 600n),
      shif = gross === 0n ? 0n : pct(gross, 275n) > 30000n ? pct(gross, 275n) : 30000n,
      levy = pct(gross, 150n);
    let taxable = gross - min(min(nssf, pct(gross, 3000n)), 3000000n) - shif - levy;
    if (taxable < 0n) taxable = 0n;
    let tax = 0n, // in 1/1000 of a cent
      below = 0n;
    for (const [width, rate] of [
      [2400000n, 100n],
      [833300n, 250n],
      [46766700n, 300n],
      [30000000n, 325n],
      [10n ** 15n, 350n],
    ]) {
      if (taxable > below) tax += min(taxable - below, width) * rate;
      below += width;
    }
    const due = div(tax, 1000n),
      paye = due > 240000n ? due - 240000n : 0n;
    if (nssf + shif + levy + paye > gross) {
      assert.throws(work, /more than the pay/);
      continue;
    }
    const p = work();
    assert.deepEqual(
      [p.nssf, p.shif, p.ahl, p.taxable, p.paye, p.net],
      [nssf, shif, levy, taxable, paye, gross - nssf - shif - levy - paye].map(show),
      `${basic} + ${extra}`,
    );
  }
});

test('VAT entered by hand is pointed out, and paying KRA is not mistaken for it', async () => {
  const w = new Session();
  await setup(w, 'byhand');
  const own: Record<string, string> = {};
  for (const a of await w.ok('GET', '/accounts')) own[a.code] = a.id;
  const vat = () => w.ok('GET', '/reports/vat?from=2026-03-01&to=2026-04-30');
  const c = await w.ok('POST', '/contacts', { kind: 'customer', name: 'Ziwa' }),
    r = (await w.ok('GET', '/tax-rates')).find((x: any) => x.name === 'VAT 16%');
  const line = { description: 'x', quantity: '1', unitPrice: '1000', accountId: own['4000'], taxRateId: r.id };
  const d = await w.ok('POST', '/documents', {
    kind: 'invoice',
    contactId: c.id,
    issueDate: '2026-03-01',
    dueDate: '2026-03-01',
    lines: [line],
  });
  await w.ok('POST', `/documents/${d.id}/post`);
  assert.equal((await vat()).byHand, '0.00');
  // VAT paid at customs, typed as a journal.
  const lines = [
    { accountId: own['1200'], debit: '40' },
    { accountId: own['1000'], credit: '40' },
  ];
  await w.ok('POST', '/journal', { date: '2026-03-10', memo: 'Customs', lines });
  await w.ok('POST', '/taxes/pay', { key: 'vat', upTo: '2026-03-31', date: '2026-04-20', accountId: own['1000'] });
  const v = await vat();
  assert.deepEqual([v.output, v.input, v.net, v.byHand], ['160.00', '0.00', '160.00', '-40.00']);
});

test('twenty people paying the same invoice at once cannot overpay it', async () => {
  const d = await s.ok('POST', '/documents', {
    kind: 'invoice',
    contactId: who.customer[0],
    issueDate: '2026-12-01',
    dueDate: '2026-12-01',
    lines: [{ description: 'x', quantity: '1', unitPrice: '100', accountId: id['4000'], taxRateId: null }],
  });
  await s.ok('POST', `/documents/${d.id}/post`);
  const all = await Promise.all(
    Array.from({ length: 20 }, () =>
      s.call('POST', '/payments', {
        kind: 'received',
        contactId: who.customer[0],
        date: '2026-12-02',
        accountId: id['1000'],
        method: 'cash',
        allocations: [{ documentId: d.id, amount: '30' }],
      }),
    ),
  );
  assert.equal(all.filter((r) => r.status === 201).length, 3);
  assert.equal((await s.ok('GET', `/documents/${d.id}`)).balance, '10.00');
});
