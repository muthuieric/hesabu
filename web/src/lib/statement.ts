import Papa from 'papaparse';
import Decimal from 'decimal.js';

/** Reads bank and M-Pesa CSV files. Every bank uses its own headings, so columns are guessed and the person can correct them. */
export interface Table {
  headers: string[];
  rows: string[][];
}
export interface Mapping {
  date: number;
  description: number;
  reference: number;
  mode: 'split' | 'signed';
  moneyIn: number;
  moneyOut: number;
  amount: number;
  status: number;
  order: 'dmy' | 'mdy';
}
export interface Row {
  date: string;
  description: string;
  reference: string;
  amount: string;
}

const NAMES: Record<string, RegExp> = {
  date: /^(completion time|transaction date|trans(action)?\.? ?date|posting date|value date|date.*|.*\bdate)$/i,
  description: /^(details|description|narration|narrative|particulars|transaction details|remarks)$/i,
  reference: /^(receipt.*|reference.*|ref.*|transaction id|trans(action)? (no|ref).*|cheque.*)$/i,
  moneyIn: /^(paid in|money in|credit.*|deposits?|cr)$/i,
  moneyOut: /^(withdraw(n|als?)?|paid out|money out|debit.*|dr)$/i,
  amount: /^(amount.*|transaction amount)$/i,
  status: /^(transaction status|status)$/i,
};
const clean = (s: string) =>
  s
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/^\ufeff/, '')
    .trim();
const find = (h: string[], k: string) => h.findIndex((x) => NAMES[k].test(clean(x)));

export function readTable(text: string): Table {
  const all = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' }).data.map((r) => r.map(clean));
  // Statements often start with account details, so look for the first row that reads like headings.
  const at = all
    .slice(0, 60)
    .findIndex((r) => find(r, 'date') >= 0 && (find(r, 'moneyIn') >= 0 || find(r, 'moneyOut') >= 0 || find(r, 'amount') >= 0));
  if (at < 0) throw new Error('No headings found. The file needs a heading row with a date and an amount, saved as CSV.');
  const headers = all[at].map((h, i) => h || `Column ${i + 1}`);
  return { headers, rows: all.slice(at + 1).filter((r) => r.length > 1) };
}

export function guess(t: Table): Mapping {
  const f = (k: string) => find(t.headers, k);
  const m: Mapping = {
    date: f('date'),
    description: f('description'),
    reference: f('reference'),
    moneyIn: f('moneyIn'),
    moneyOut: f('moneyOut'),
    amount: f('amount'),
    status: f('status'),
    mode: f('moneyIn') >= 0 && f('moneyOut') >= 0 ? 'split' : 'signed',
    order: 'dmy',
  };
  if (m.description < 0)
    m.description = Math.max(
      0,
      t.headers.findIndex((_, i) => ![m.date, m.reference, m.moneyIn, m.moneyOut, m.amount, m.status].includes(i)),
    );
  // Day first is normal in Kenya. Switch only if the file proves otherwise.
  const parts = t.rows.map((r) => (r[m.date] ?? '').match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/)).filter(Boolean) as RegExpMatchArray[];
  if (parts.some((p) => +p[2] > 12) && !parts.some((p) => +p[1] > 12)) m.order = 'mdy';
  return m;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function readDate(s: string, order: 'dmy' | 'mdy'): string | null {
  let y = 0,
    mo = 0,
    d = 0,
    m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/))) {
    [d, mo] = order === 'dmy' ? [+m[1], +m[2]] : [+m[2], +m[1]];
    y = +m[3];
  } else if ((m = s.match(/^(\d{1,2})[ /.-]([a-z]{3})[a-z]*[ ,/.-]+(\d{4}|\d{2})(?!\d)/i))) {
    d = +m[1];
    mo = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    y = +m[3];
  }
  if (y && y < 100) y += 2000;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return y > 1990 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
}
/** Understands 1,234.50, -1234.5, (1,234.50), KES 1,234.50, 1,234.50 DR and empty cells. Returns null if it is not a number. */
export function readAmount(s: string): Decimal | null {
  let v = (s ?? '').replace(/kes|ksh\.?/gi, '').replace(/[,\s]/g, '');
  if (!v || v === '-') return new Decimal(0);
  let sign = 1;
  if (/^\(.*\)$/.test(v)) {
    sign = -1;
    v = v.slice(1, -1);
  }
  if (/dr$/i.test(v)) {
    sign = -1;
    v = v.slice(0, -2);
  } else if (/cr$/i.test(v)) v = v.slice(0, -2);
  return /^[+-]?\d*\.?\d+$/.test(v) ? new Decimal(v).times(sign) : null;
}

export function convert(t: Table, m: Mapping): { rows: Row[]; problems: string[]; skipped: number } {
  const rows: Row[] = [],
    problems: string[] = [];
  let skipped = 0;
  t.rows.forEach((r, i) => {
    if (m.status >= 0 && r[m.status] && !/^(completed?|success(ful)?|posted|cleared)$/i.test(r[m.status])) {
      skipped++;
      return;
    } // failed or pending
    const cell = r[m.date] ?? '',
      date = readDate(cell, m.order);
    let amount: Decimal | null;
    if (m.mode === 'split') {
      const a = readAmount(r[m.moneyIn] ?? ''),
        b = readAmount(r[m.moneyOut] ?? '');
      // Some statements show withdrawals as -500 and others as 500. Both mean money out.
      amount = a && b && a.abs().minus(b.abs());
    } else amount = readAmount(r[m.amount] ?? '');
    if (!date && (!cell || !amount || amount.isZero())) {
      skipped++;
      return;
    } // totals and footers
    if (!date) {
      problems.push(`Row ${i + 1}: cannot read the date "${cell}"`);
      return;
    }
    if (!amount) {
      problems.push(`Row ${i + 1}: cannot read the amount`);
      return;
    }
    if (amount.isZero()) {
      skipped++;
      return;
    }
    if (amount.decimalPlaces() > 2) {
      problems.push(`Row ${i + 1}: the amount has more than two decimals`);
      return;
    }
    rows.push({
      date,
      amount: amount.toFixed(2),
      description: (r[m.description] || 'No description').slice(0, 500),
      reference: (m.reference >= 0 ? (r[m.reference] ?? '') : '').slice(0, 100),
    });
  });
  return { rows, problems, skipped };
}
