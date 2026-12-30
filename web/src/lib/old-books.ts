/** Reads lists and reports saved from other systems, above all QuickBooks, into plain rows for the Import screen. */
export interface Wanted {
  key: string;
  label: string;
  also: string[];
}
export interface OldFile {
  head: string[];
  rows: string[][];
  /** The row of each one in the spreadsheet, so that a problem can be found there. */
  at: number[];
  /** Rows that hold no record of their own, in words. */
  left: string[];
  map: Record<string, string>;
}
export type Order = 'day' | 'month';

export const plain = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** Balances that come from the lists imported before, and the account that takes up the difference. */
const ELSEWHERE = /^(accounts receivable( \(a\/r\))?|accounts payable( \(a\/p\))?|inventory asset|opening balance equity)$/;
const FOOTER = /\b(accrual|cash) basis\b|^(mon|tues|wednes|thurs|fri|satur|sun)day, .*\d{4}/i;
const ADDRESS = /^(street address|city|bill (to|from) [1-5])$/;

export function readOldFile(all: string[][], kind: string, columns: Wanted[]): OldFile {
  const known = columns.map((c) => [plain(c.label), ...c.also]),
    any = known.flat();
  // Some systems print a title above the table, so the headings are the first row that names something we know.
  const top = Math.max(
    0,
    all.slice(0, 15).findIndex((r) => r.filter((c) => any.includes(plain(c))).length >= Math.min(2, columns.length)),
  );
  const head = [...(all[top] ?? [])],
    body = all.map((r, i) => ({ r: r.map((c) => c.trim()), at: i + 1 })).slice(top + 1),
    left: string[] = [];
  // A report has a title above it, or no heading over its first column. Only there are totals and footers looked for: a customer may well be called Total Kenya.
  const report = all.slice(0, top).some((r) => r.some((c) => c.trim())) || !plain(head[0] ?? ''),
    grouped = report && (kind === 'invoices' || kind === 'bills') && !plain(head[0] ?? '') && body.some((b) => b.r[0]);
  let rows = body.filter((b) => b.r.some((c) => c));
  if (report) {
    const seen = new Set<string>();
    let open: string[] = [],
      totals = 0;
    rows = rows.filter((b) => {
      const first = b.r[0] ?? '',
        alone = b.r.filter((c) => c).length === 1,
        of = /^total (?:for )?(.+?)(?: with sub-?\s?\w+)?$/i.exec(first)?.[1];
      if (first && alone && FOOTER.test(first)) return false;
      if (/^total$/i.test(first) || (of && seen.has(plain(of)))) {
        totals++;
        const i = of ? open.map(plain).lastIndexOf(plain(of)) : 0;
        if (i >= 0) open = open.slice(0, i);
        return false;
      }
      if (first) seen.add(plain(first));
      if (grouped && first && alone) {
        open.push(first);
        return false;
      }
      // Under a customer's name, each line belongs to them.
      if (grouped && !first && open.length) b.r = [open.at(-1)!, ...b.r.slice(1)];
      return true;
    });
    if (totals) left.push(totals === 1 ? '1 row of totals' : `${totals} rows of totals`);
  }
  if (kind === 'balances') {
    const name = Math.max(
      0,
      head.findIndex((h) => known[0].includes(plain(h))),
    );
    rows = rows.filter((b) => {
      // QuickBooks Desktop writes 1000 · Bank.
      const v = (b.r[name] ?? '').replace(/^(\d+)\s*·\s*/, '$1 ');
      b.r[name] = v;
      if (!ELSEWHERE.test(plain(v.replace(/^\d+ /, '')))) return true;
      left.push(v);
      return false;
    });
  }

  const map: Record<string, string> = {},
    used = new Set<number>();
  columns.forEach((c, k) => {
    const i = known[k].map((n) => head.findIndex((h, j) => !used.has(j) && plain(h) === n)).find((x) => x >= 0) ?? -1;
    if (i >= 0) used.add(i);
    map[c.key] = i >= 0 ? String(i) : '';
  });
  // The names in a report often stand under no heading.
  if (report && !map[columns[0].key] && !plain(head[0] ?? '') && rows.some((b) => b.r[0])) {
    head[0] = columns[0].label;
    map[columns[0].key] = '0';
  }
  const parts = head.map((h, i) => (ADDRESS.test(plain(h)) ? i : -1)).filter((i) => i >= 0);
  if (map.address === '' && parts.length) {
    const who = Number(map.name || -1);
    map.address = String(head.length);
    for (const b of rows) {
      while (b.r.length < head.length) b.r.push('');
      // Desktop repeats the name as the first line of the address.
      b.r[head.length] = [...new Set(parts.map((i) => b.r[i]))].filter((v) => v && v !== b.r[who]).join(', ');
    }
    head.push(parts.map((i) => head[i]).join(', '));
  }
  const phone = Number(map.phone || -1),
    email = Number(map.email || -1);
  for (const { r } of rows) {
    // "Phone:0712 345 678 Mobile:0733 000 111"
    const p = /(?:phone|mobile):\s*([+\d][\d ()-]+\d)/i.exec(r[phone] ?? '');
    if (p) r[phone] = p[1];
    // One address is kept for each person, so the first of several.
    if (/@.*[,;]/.test(r[email] ?? '')) r[email] = r[email].split(/[,;]/)[0].trim();
  }
  return { head, rows: rows.map((b) => b.r), at: rows.map((b) => b.at), left, map };
}

const DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;
/** How the dates in a file are written: 'both' if they contradict each other, and null if they fit either way, so that a person has to say. */
export function dateOrder(values: string[]): Order | 'both' | 'none' | null {
  const d = values.map((v) => DATE.exec(v.trim())).filter((m) => m) as RegExpExecArray[];
  if (!d.length) return 'none';
  const day = d.some((m) => Number(m[1]) > 12),
    month = d.some((m) => Number(m[3]) > 12);
  if (day && month) return 'both';
  // 5/5/2026 is the same day either way.
  return day ? 'day' : month ? 'month' : d.every((m) => Number(m[1]) === Number(m[3])) ? 'day' : null;
}
/** Month-first dates become 2026-12-31. The rest are left for the server, which reads them day first. */
export const toDate = (v: string, order: Order) => {
  const m = DATE.exec(v.trim());
  return m && order === 'month' ? `${m[4]}-${m[1].padStart(2, '0')}-${m[3].padStart(2, '0')}` : v;
};
