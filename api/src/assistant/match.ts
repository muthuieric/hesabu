import { Help, HELP } from './help';

const STOP = new Set(
  'a an the is are am i my me we our you your it its to of in on for and or with do does did can could how what when where which would please want need this that have has be was will from at by if so any some about there tell show'.split(
    ' ',
  ),
);
/** Words people use for the same thing, including common Swahili. */
const SAME: Record<string, string> = {
  salary: 'payroll',
  salaries: 'payroll',
  wages: 'payroll',
  mshahara: 'payroll',
  invoices: 'invoice',
  ankara: 'invoice',
  deni: 'owe',
  madeni: 'owe',
  debt: 'owe',
  debts: 'owe',
  debtors: 'owe',
  owes: 'owe',
  owed: 'owe',
  owing: 'owe',
  faida: 'profit',
  hasara: 'loss',
  mauzo: 'sales',
  sold: 'sales',
  sell: 'sales',
  sale: 'sales',
  revenue: 'sales',
  income: 'sales',
  turnover: 'turnover',
  kodi: 'tax',
  taxes: 'tax',
  pesa: 'money',
  malipo: 'payment',
  payments: 'payment',
  wateja: 'customer',
  customers: 'customer',
  client: 'customer',
  clients: 'customer',
  suppliers: 'supplier',
  vendor: 'supplier',
  vendors: 'supplier',
  matumizi: 'expense',
  expenses: 'expense',
  spending: 'expense',
  spent: 'expense',
  spend: 'expense',
  costs: 'expense',
  gharama: 'expense',
  likizo: 'leave',
  simu: 'phone',
  mobile: 'phone',
  bei: 'price',
  cost: 'price',
  inventory: 'stock',
  bidhaa: 'stock',
  products: 'stock',
  product: 'stock',
  quotation: 'quote',
  quotations: 'quote',
  quotes: 'quote',
  estimate: 'quote',
  'm-pesa': 'mpesa',
  shif: 'sha',
  nhif: 'sha',
  secure: 'safe',
  security: 'safe',
  statements: 'statement',
  employees: 'employee',
  staff: 'employee',
  wafanyakazi: 'employee',
  returns: 'return',
  reports: 'report',
  bills: 'bill',
  days: 'day',
  deadline: 'due',
  deadlines: 'due',
  dates: 'date',
  backups: 'backup',
};
export const words = (s: string) => [
  ...new Set(
    s
      .toLowerCase()
      .replace(/m[\s-]pesa/g, 'mpesa')
      .replace(/[^\p{L}\p{N}.\s-]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/^[.-]+|[.-]+$/g, ''))
      .filter((w) => w && !STOP.has(w))
      .map((w) => SAME[w] ?? w),
  ),
];

// Rare words say more than common ones: "p9" picks one answer, "invoice" many.
const index = HELP.map((h) => ({ h, title: new Set(words(h.title)), all: new Set([...words(h.words), ...words(h.title)]) })),
  inHow = new Map<string, number>();
for (const { all } of index) for (const w of all) inHow.set(w, (inHow.get(w) ?? 0) + 1);
const near = (a: string, b: string) =>
  a === b ||
  (a.length > 4 && b.length > 4 && (a.startsWith(b) || b.startsWith(a))) ||
  (a.length > 4 && Math.abs(a.length - b.length) < 2 && slips(a, b) === 1);
function slips(a: string, b: string) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return Math.max(a.length, b.length) - i - j;
}

/** The best answers to a question, and how sure we are, from 0 to 1. */
export function findHelp(question: string): { best: Help | null; sure: number; others: Help[] } {
  const ask = words(question);
  if (!ask.length) return { best: null, sure: 0, others: HELP.slice(0, 3) };
  const value = (w: string) => Math.log(1 + HELP.length / (inHow.get(w) ?? HELP.length)),
    most = ask.reduce((n, w) => n + Math.max(value(w), 1.3), 0);
  const scored = index
    .map(({ h, title, all }) => ({
      h,
      n:
        ask.reduce((n, w) => {
          const hit = all.has(w) ? w : [...all].find((x) => near(w, x));
          return hit ? n + value(hit) * (title.has(hit) ? 1.35 : 1) : n;
        }, 0) / most,
    }))
    .sort((a, b) => b.n - a.n);
  const [first] = scored;
  return {
    best: first.n >= 0.42 ? first.h : null,
    sure: first.n,
    others: scored
      .slice(first.n >= 0.42 ? 1 : 0)
      .filter((x) => x.n > 0.2)
      .slice(0, 3)
      .map((x) => x.h),
  };
}
