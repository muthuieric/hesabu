import { Area, allowed } from '../common/access';
import { dec, str, sum } from '../common/money';
import type { Ctx, Tx } from '../db/db.service';
import { contains } from '../common/paging';
import { agedDebt, balances, cashNow, profitAndLoss, vatTotals } from '../reports/figures';
import type { Calendar } from '../taxes/calendar';
import { words } from './match';

/** An answer the screen can show: a sentence, perhaps a few rows, and where to look next. */
export interface Answer {
  text: string;
  rows?: { label: string; value: string; to?: string }[];
  links?: { label: string; to: string }[];
  more?: string[];
}
interface Asked {
  tx: Tx;
  ctx: Ctx;
  today: string;
  currency: string;
  calendar: Calendar;
  period: Period;
  name?: string;
}
export interface Period {
  from: string;
  to: string;
  label: string;
}
export interface Tool {
  id: string;
  about: string;
  areas: Area[];
  period?: boolean;
  name?: boolean;
  fits: (w: Set<string>, q: string) => number;
  run: (a: Asked) => Promise<Answer>;
}

const money = (v: string) => {
  const n = dec(v),
    [w, c] = n.abs().toFixed(2).split('.');
  return `${n.isNegative() ? '-' : ''}${w.replace(/\B(?=(\d{3})+$)/g, ',')}.${c}`;
};
const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const has = (w: Set<string>, ...any: string[]) => any.some((x) => w.has(x));
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** "last month", "this year", "in October" and so on. Months and years are the calendar's. */
export function periodOf(question: string, today: string): Period {
  const q = question.toLowerCase(),
    [y, m] = today.split('-').map(Number),
    month = (yy: number, mm: number): Period => {
      const from = new Date(Date.UTC(yy, mm - 1, 1)),
        end = iso(new Date(Date.UTC(yy, mm, 0)));
      return {
        from: iso(from),
        to: end > today ? today : end,
        label: from.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      };
    };
  if (/\b(today|leo)\b/.test(q)) return { from: today, to: today, label: 'today' };
  if (/\b(last|past|previous) (month|mwezi)\b|mwezi (uliopita|jana)/.test(q)) return month(y, m - 1);
  if (/\b(last|past|previous) year\b|mwaka (uliopita|jana)/.test(q))
    return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31`, label: String(y - 1) };
  if (/\bweek\b|wiki/.test(q)) {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 6);
    return { from: iso(d), to: today, label: 'the last 7 days' };
  }
  const names = 'january february march april may june july august september october november december'.split(' '),
    at = names.findIndex((n) => new RegExp(`\\b(${n}|${n.slice(0, 3)})\\b`).test(n === 'may' ? q.replace(/^may /, '') : q)),
    said = /\b(20\d\d)\b/.exec(q)?.[1];
  if (at >= 0) return month(said ? Number(said) : at + 1 > m ? y - 1 : y, at + 1);
  if (said) return { from: `${said}-01-01`, to: `${said}-12-31` > today ? today : `${said}-12-31`, label: said };
  if (/\byear\b|mwaka/.test(q)) return { from: `${y}-01-01`, to: today, label: `${y} so far` };
  return { from: `${today.slice(0, 7)}-01`, to: today, label: 'this month so far' };
}

const debt =
  (side: 'receivable' | 'payable') =>
  async ({ tx, today, currency }: Asked): Promise<Answer> => {
    const d = await agedDebt(tx, side, today),
      you = side === 'receivable',
      late = str(sum(d.buckets.slice(1))),
      top = d.contacts
        .filter((c) => dec(c.total).greaterThan(0))
        .sort((a, b) => dec(b.total).comparedTo(a.total))
        .slice(0, 5),
      page = { label: you ? 'Who owes you' : 'Who you owe', to: `/reports?r=${side}` };
    if (dec(d.total).isZero()) return { text: you ? 'Nobody owes you anything right now.' : 'You owe your suppliers nothing right now.' };
    return {
      text: `${you ? 'Customers owe you' : 'You owe suppliers'} ${currency} ${money(d.total)}. ${dec(late).isZero() ? 'None of it is late.' : `${currency} ${money(late)} of that is late.`}`,
      rows: top.map((c) => ({ label: c.name, value: money(c.total), to: `/${you ? 'customers' : 'suppliers'}/${c.id}` })),
      links: [page],
      more: you ? ['Which invoices are the latest?', 'How much cash do I have?'] : ['How much cash do I have?'],
    };
  };

/** Everything the assistant can look up. All of it only reads, and each needs the same access as the screen it comes from. */
export const TOOLS: Tool[] = [
  {
    id: 'who_owes_me',
    about: 'Money customers owe the business, how much is late, and the five largest debtors',
    areas: ['sales', 'reports'],
    fits: (w, q) =>
      (has(w, 'owe', 'receivable', 'collect') && !/\b(do i|i|we) owe\b|nadaiwa/.test(q) ? 3 : 0) +
      (has(w, 'customer') && has(w, 'owe') ? 1 : 0),
    run: debt('receivable'),
  },
  {
    id: 'what_i_owe',
    about: 'Money the business owes suppliers, how much is late, and the five largest',
    areas: ['purchases', 'reports'],
    fits: (w, q) =>
      (/\b(do i|i|we|do we) owe\b|nadaiwa/.test(q) && !has(w, 'vat', 'tax', 'kra') ? 4 : 0) +
      (has(w, 'owe', 'pay') && has(w, 'supplier') ? 3 : 0),
    run: debt('payable'),
  },
  {
    id: 'late_invoices',
    about: 'The invoices that are overdue, latest first',
    areas: ['sales', 'reports'],
    fits: (w) =>
      (has(w, 'overdue', 'late', 'latest', 'unpaid') ? 2 : 0) +
      (has(w, 'overdue', 'late', 'latest', 'unpaid') && has(w, 'invoice') ? 2 : 0),
    run: async ({ tx, today, currency }) => {
      const rows = (await agedDebt(tx, 'receivable', today)).contacts
        .flatMap((c) => c.documents)
        .filter((d) => d.kind === 'invoice' && d.days_late > 0)
        .sort((a, b) => b.days_late - a.days_late);
      return rows.length
        ? {
            text: `${rows.length} ${rows.length === 1 ? 'invoice is' : 'invoices are'} late, for ${currency} ${money(str(sum(rows.map((r) => r.open))))} in total.`,
            rows: rows.slice(0, 6).map((r) => ({
              label: `${r.number}, ${r.contact}, ${r.days_late} ${r.days_late === 1 ? 'day' : 'days'} late`,
              value: money(r.open),
              to: `/invoices/${r.id}`,
            })),
            links: [{ label: 'All overdue invoices', to: '/invoices?status=overdue' }],
          }
        : { text: 'No invoices are late.' };
    },
  },
  {
    id: 'cash',
    about: 'Money in each bank account, M-Pesa till and cash box today',
    areas: ['banking', 'accounting', 'reports'],
    fits: (w, q) =>
      (has(w, 'cash', 'balance') ? 3 : 0) +
      (has(w, 'money', 'bank') && /how much|do i have|pesa ngapi|ngapi/.test(q) ? 3 : 0) +
      (/(in|at) the bank|\bmpesa balance/.test(q) ? 2 : 0),
    run: async ({ tx, today, currency }) => {
      const c = await cashNow(tx, today);
      return {
        text: `You have ${currency} ${money(str(sum(c.map((x) => x.balance))))} in all.`,
        rows: c.map((x) => ({ label: x.name, value: money(x.balance), to: `/accounts/${x.id}` })),
        links: [{ label: 'Banking', to: '/banking' }],
        more: ['Who owes me money?'],
      };
    },
  },
  {
    id: 'profit',
    about: 'Income, costs and profit or loss for a period',
    areas: ['reports'],
    period: true,
    fits: (w, q) =>
      (has(w, 'profit', 'loss', 'earn', 'earned', 'profitable') ? 4 : 0) +
      (/how (am i|is the business|are we|is business) doing/.test(q) ? 4 : 0),
    run: async ({ tx, today, currency, period }) => {
      const p = profitAndLoss(await balances(tx, period.from, period.to)),
        loss = p.netProfit.startsWith('-');
      return {
        text: `${period.label[0].toUpperCase() + period.label.slice(1)}: ${loss ? 'a loss' : 'a profit'} of ${currency} ${money(p.netProfit.replace('-', ''))}.`,
        rows: [
          { label: 'Income', value: money(str(dec(p.income.total).plus(p.otherIncome.total))) },
          { label: 'Cost of sales', value: money(p.costOfSales.total) },
          { label: 'Expenses', value: money(p.expenses.total) },
          { label: loss ? 'Loss' : 'Profit', value: money(p.netProfit) },
        ],
        links: [{ label: 'Profit and loss', to: '/reports?r=profit-and-loss' }],
        more: ['What did I spend the most on?', ...(period.to === today ? ['How about last month?'] : [])],
      };
    },
  },
  {
    id: 'sales',
    about: 'Total sales before VAT for a period, and the best customers',
    areas: ['reports'],
    period: true,
    fits: (w, q) =>
      (has(w, 'sales') && !has(w, 'tax', 'vat', 'record') ? 3 : 0) + (/best (customer|client)|top (customer|client)/.test(q) ? 4 : 0),
    run: async ({ tx, today, currency, period }) => {
      const total = profitAndLoss(await balances(tx, period.from, period.to)).income.total,
        best = (
          await tx.query(
            `SELECT c.id, c.name, sum((d.base_total - round(d.tax_total * d.fx_rate, 2)) * CASE WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END)::numeric(18,2) AS v FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.kind IN ('invoice','credit_note') AND d.status = 'posted' AND d.issue_date BETWEEN $1 AND $2 GROUP BY c.id HAVING sum(d.base_total) > 0 ORDER BY v DESC LIMIT 5`,
            [period.from, period.to],
          )
        ).rows;
      return {
        text: `Sales for ${period.label} are ${currency} ${money(total)}, before VAT.${best.length ? ' Your best customers:' : ''}`,
        rows: best.map((b) => ({ label: b.name, value: money(b.v), to: `/customers/${b.id}` })),
        links: [{ label: 'Invoices', to: '/invoices' }],
        more: ['Did I make a profit?', ...(period.to === today ? ['How about last month?'] : [])],
      };
    },
  },
  {
    id: 'spending',
    about: 'What the business spent for a period, by kind of cost',
    areas: ['reports'],
    period: true,
    fits: (w, q) => (has(w, 'expense') && /how much|what|most|total|ngapi/.test(q) && !/how do|record|etims/.test(q) ? 4 : 0),
    run: async ({ tx, currency, period }) => {
      const p = profitAndLoss(await balances(tx, period.from, period.to)),
        all = [...p.costOfSales.rows, ...p.expenses.rows].sort((a, b) => dec(b.amount).comparedTo(a.amount));
      return all.length
        ? {
            text: `You spent ${currency} ${money(str(sum(all.map((x) => x.amount))))} for ${period.label}. The largest:`,
            rows: all
              .slice(0, 6)
              .map((x) => ({ label: x.name, value: money(x.amount), to: `/accounts/${x.id}?from=${period.from}&to=${period.to}` })),
            links: [{ label: 'Expenses', to: '/expenses' }],
          }
        : { text: `Nothing is recorded as spent for ${period.label}.` };
    },
  },
  {
    id: 'vat',
    about: 'VAT charged, VAT paid and the difference for a period',
    areas: ['reports'],
    period: true,
    fits: (w, q) => (has(w, 'vat') && /how much|owe|to pay|due|ngapi|my vat/.test(q) && !/how do|when/.test(q) ? 5 : 0),
    run: async ({ tx, currency, period }) => {
      const v = await vatTotals(tx, period.from, period.to),
        credit = v.net.startsWith('-');
      return {
        text: `${credit ? 'You are in credit by' : 'VAT to pay is'} ${currency} ${money(v.net.replace('-', ''))} for ${period.label}. Not all VAT on purchases can be claimed, so check before you file.${dec(v.byHand).isZero() ? '' : ` Journals entered by hand changed it by ${money(v.byHand)}, which is not counted here.`}`,
        rows: [
          { label: 'VAT on sales', value: money(v.output) },
          { label: 'VAT on purchases', value: money(v.input) },
          ...(dec(v.withheld).isZero() ? [] : [{ label: 'Withheld by customers', value: money(v.withheld) }]),
        ],
        links: [{ label: 'VAT return details', to: '/reports?r=vat-lines' }],
        more: ['How much VAT for last month?', 'When are my taxes due?'],
      };
    },
  },
  {
    id: 'tax_dates',
    about: 'The next tax returns to file, with amounts and dates',
    areas: ['payroll'],
    fits: (w, q) =>
      (has(w, 'tax', 'vat', 'paye', 'nssf', 'sha', 'return', 'kra') && (has(w, 'due', 'date', 'next', 'file') || /when|lini/.test(q))
        ? 4
        : 0) + (/tax/.test(q) && /\bowe\b/.test(q) ? 4 : 0),
    run: async ({ tx, ctx, today, calendar }) => {
      const l = (await calendar.list(tx, ctx, today)).filter((d) => !d.filed_on),
        late = l.filter((d) => d.due < today).length;
      return l.length
        ? {
            text: `${late ? `${late} ${late === 1 ? 'return is' : 'returns are'} late. ` : ''}Next to file:`,
            rows: l.slice(0, 6).map((d) => ({
              label: `${d.name}, ${d.label}`,
              value: `${day(d.due)}${d.amount && !dec(d.amount).isZero() ? `, ${money(d.amount)}` : ''}`,
              to: '/taxes',
            })),
            links: [{ label: 'Taxes', to: '/taxes' }],
          }
        : { text: 'No returns are due in the next 35 days.' };
    },
  },
  {
    id: 'low_stock',
    about: 'Products that are running low',
    areas: ['stock'],
    fits: (w, q) => (has(w, 'stock', 'reorder') && /low|out of|reorder|running|finish/.test(q) ? 5 : 0),
    run: async ({ tx }) => {
      const r = (
        await tx.query(
          `SELECT name, quantity, reorder_level FROM items WHERE kind = 'stock' AND is_active AND quantity <= reorder_level ORDER BY quantity LIMIT 8`,
        )
      ).rows;
      return r.length
        ? {
            text: `${r.length} ${r.length === 1 ? 'product is' : 'products are'} running low.`,
            rows: r.map((i) => ({ label: i.name, value: `${dec(i.quantity).toString()} left` })),
            links: [{ label: 'Products', to: '/products' }],
          }
        : { text: 'Nothing is running low.' };
    },
  },
  {
    id: 'person',
    about: 'What one named customer or supplier owes or is owed',
    areas: ['sales', 'purchases'],
    name: true,
    fits: () => 0,
    run: async ({ tx, ctx, currency, name }) => {
      const kinds = [allowed(ctx, 'sales') && 'customer', allowed(ctx, 'purchases') && 'supplier'].filter(Boolean),
        c = (
          await tx.query(
            `SELECT c.id, c.name, c.kind, coalesce(sum((l.debit - l.credit) * CASE WHEN c.kind = 'customer' THEN 1 ELSE -1 END) FILTER (WHERE a.system_key IN ('receivable','payable')), 0)::numeric(18,2) AS balance
      FROM contacts c LEFT JOIN journal_lines l ON l.contact_id = c.id LEFT JOIN accounts a ON a.id = l.account_id WHERE c.kind = ANY($1) AND c.name ILIKE $2 GROUP BY c.id ORDER BY length(c.name) LIMIT 5`,
            [kinds, contains(name ?? '')],
          )
        ).rows;
      if (!c.length) return { text: `I found nobody called "${name}".` };
      const one = c[0],
        sure = c.length === 1;
      return {
        text: sure
          ? dec(one.balance).isZero()
            ? `${one.name}: nothing is owed.`
            : one.kind === 'customer'
              ? `${one.name} ${one.balance.startsWith('-') ? 'is in credit by' : 'owes you'} ${currency} ${money(one.balance.replace('-', ''))}.`
              : `You owe ${one.name} ${currency} ${money(one.balance)}.`
          : 'More than one name fits:',
        rows: sure ? undefined : c.map((x) => ({ label: x.name, value: money(x.balance), to: `/${x.kind}s/${x.id}` })),
        links: sure ? [{ label: 'Statement', to: `/${one.kind}s/${one.id}` }] : undefined,
      };
    },
  },
];

/** Works out which look-up a question needs without any AI. */
export async function chooseTool(tx: Tx, ctx: Ctx, question: string): Promise<{ tool: Tool; name?: string } | null> {
  const q = question.toLowerCase(),
    w = new Set(words(question)),
    [best] = TOOLS.map((tool) => ({ tool, n: tool.fits(w, q) })).sort((a, b) => b.n - a.n);
  // "How much does Savanna Lodge owe?" names someone, so look for them before giving the general answer.
  if (has(w, 'owe', 'balance', 'statement', 'paid')) {
    const names = (
      await tx.query('SELECT name FROM contacts WHERE kind = ANY($1)', [
        [allowed(ctx, 'sales') && 'customer', allowed(ctx, 'purchases') && 'supplier'].filter(Boolean),
      ])
    ).rows.map((r) => r.name as string);
    const said = names.find((n) => {
      const first = n
        .toLowerCase()
        .replace(/\(.*\)/, '')
        .trim();
      return (
        first.length > 2 &&
        (q.includes(first) ||
          (first.split(/\s+/)[0].length > 3 && new RegExp(`\\b${first.split(/\s+/)[0].replace(/[^\p{L}\p{N}]/gu, '.')}\\b`, 'u').test(q)))
      );
    });
    if (said) return { tool: TOOLS.find((t) => t.id === 'person')!, name: said };
  }
  return best.n >= 3 ? { tool: best.tool } : null;
}
export const toolAllowed = (ctx: Ctx, t: Tool) => t.areas.some((a) => allowed(ctx, a));
