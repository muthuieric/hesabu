import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, Zod, zDate, zOptional } from '../common/http';
import { dec, str } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';

/**
 * Kenyan filing dates, checked 29 December 2026 against KRA's PAYE brochure 2026, its withholding VAT guidelines, section 42A(4B) of the Tax Procedures Act
 * and PwC's Kenya summary of July 2026. Turnover tax is 1.5% of gross sales for businesses between KES 1 million and 25 million a year.
 */
export const TOT_PERCENT = '1.5';
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Day d of the month that is n months after a date. Day 0 means the last day of the month before. */
export const dayOf = (date: string, n: number, d: number) => {
  const [y, m] = date.split('-').map(Number);
  return iso(new Date(Date.UTC(y, m - 1 + n, d)));
};
/** Public holidays are not skipped, so near a holiday the date shown is early rather than late. */
export function workingDays(from: string, n: number) {
  const d = new Date(`${from}T00:00:00Z`);
  while (n > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() % 6) n--;
  }
  return iso(d);
}
/** When a date falls on a weekend, a bank payment has to leave on the Friday before. */
export const payBy = (due: string) => {
  const d = new Date(`${due}T00:00:00Z`),
    w = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (w === 6 ? 1 : w === 0 ? 2 : 0));
  return iso(d);
};

export interface Duty {
  tax: string;
  name: string;
  to: string;
  period: string;
  label: string;
  due: string;
  payBy: string;
  amount: string | null;
  note?: string;
  filed_on: string | null;
  reference: string | null;
}
export interface Facts {
  taxes: string[];
  payroll: boolean;
  yearStart: number;
  since: string;
  employed: (month: string) => boolean;
  pay: Map<string, { kra: string; nssf: string; shif: string; helb?: string }>;
  vat: Map<string, string>;
  sales: Map<string, string>;
  withheld: { date: string; wht: string; vat: string }[];
  filed: Map<string, { filed_on: string; reference: string | null }>;
}
const monthName = (p: string) =>
  new Date(`${p}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayName = (p: string) =>
  new Date(`${p}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Everything due between two dates. No database here, so the rules can be tested alone. */
export function duties(f: Facts, from: string, to: string): Duty[] {
  const out: Duty[] = [];
  const add = (
    tax: string,
    name: string,
    who: string,
    period: string,
    label: string,
    due: string,
    amount: string | null,
    note?: string,
  ) => {
    if (due < from || due > to || label === '') return;
    const done = f.filed.get(`${tax}|${period}`);
    out.push({
      tax,
      name,
      to: who,
      period,
      label,
      due,
      payBy: payBy(due),
      amount,
      note,
      filed_on: done?.filed_on ?? null,
      reference: done?.reference ?? null,
    });
  };
  // Months are looked at from well before the window, because a duty is due after its month ends.
  for (let m = dayOf(from, -2, 1); m <= to; m = dayOf(m, 1, 1)) {
    if (m < `${f.since.slice(0, 7)}-01`) continue;
    const ninth = dayOf(m, 1, 9),
      twentieth = dayOf(m, 1, 20),
      label = monthName(m),
      pay = f.pay.get(m);
    if (f.payroll && (pay || f.employed(m))) {
      const wait = pay ? undefined : 'Post the payroll to see the amount';
      add('paye', 'PAYE, Housing Levy and NITA', 'KRA', m, label, ninth, pay?.kra ?? null, wait);
      add('nssf', 'NSSF', 'NSSF', m, label, ninth, pay?.nssf ?? null, wait);
      add('shif', 'SHIF', 'SHA', m, label, ninth, pay?.shif ?? null, wait);
      if (pay?.helb && !dec(pay.helb).isZero()) add('helb', 'HELB loans', 'HELB', m, label, dayOf(m, 1, 15), pay.helb);
    }
    if (f.taxes.includes('vat')) {
      const v = f.vat.get(m) ?? '0.00';
      add(
        'vat',
        'VAT',
        'KRA',
        m,
        label,
        twentieth,
        v,
        dec(v).isZero() ? 'File a nil return' : dec(v).isNegative() ? 'A credit, but the return is still due' : undefined,
      );
    }
    if (f.taxes.includes('tot'))
      add(
        'tot',
        'Turnover tax',
        'KRA',
        m,
        label,
        twentieth,
        str(
          dec(f.sales.get(m) ?? '0')
            .times(TOT_PERCENT)
            .div(100)
            .toDecimalPlaces(2),
        ),
        `${TOT_PERCENT}% of sales in your books`,
      );
    // Which month of the financial year this is, from 1 to 12.
    const n = ((Number(m.slice(5, 7)) - f.yearStart + 12) % 12) + 1;
    if (f.taxes.includes('instalment') && [4, 6, 9, 12].includes(n))
      add(
        'instalment',
        'Instalment tax',
        'KRA',
        m,
        `${['First', 'Second', 'Third', 'Fourth'][[4, 6, 9, 12].indexOf(n)]} instalment`,
        dayOf(m, 0, 20),
        null,
        'A quarter of the tax you expect for the year',
      );
  }
  for (const w of f.withheld) {
    if (w.date < f.since) continue;
    const due = workingDays(w.date, 5);
    if (!dec(w.wht).isZero()) add('wht', 'Withholding tax', 'KRA', w.date, `Paid ${dayName(w.date)}`, due, w.wht);
    if (!dec(w.vat).isZero()) add('whvat', 'Withholding VAT', 'KRA', w.date, `Paid ${dayName(w.date)}`, due, w.vat);
  }
  // Income tax: the balance four months after the year ends, and the return six months after.
  for (let y = Number(from.slice(0, 4)) - 2; y <= Number(to.slice(0, 4)); y++) {
    const start = `${y}-${String(f.yearStart).padStart(2, '0')}-01`,
      end = dayOf(start, 12, 0),
      label = `Year to ${dayName(end)}`;
    if (end < f.since) continue;
    if (f.taxes.includes('instalment'))
      add(
        'income_balance',
        'Income tax balance',
        'KRA',
        end,
        label,
        dayOf(start, 16, 0),
        null,
        'Tax for the year, less instalments and tax withheld',
      );
    add('income_return', 'Income tax return', 'KRA', end, label, dayOf(start, 18, 0), null, 'Costs need eTIMS invoices. See Reports');
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
}

@Injectable()
export class Calendar {
  async list(tx: Tx, ctx: Ctx, today: string) {
    const plus = (n: number) => iso(new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000)),
      from = plus(-75),
      to = plus(35),
      start = dayOf(from, -2, 1);
    const org = (
      await tx.query(
        `SELECT taxes, features, fiscal_start_month, (created_at AT TIME ZONE 'Africa/Nairobi')::date AS since FROM organizations WHERE id = $1`,
        [ctx.orgId],
      )
    ).rows[0];
    const staff = (await tx.query('SELECT start_date, end_date FROM employees')).rows as { start_date: string; end_date: string | null }[];
    const pay = (
      await tx.query(
        `SELECT r.period, sum(s.paye + s.ahl + s.employer_ahl + s.nita)::numeric(18,2) AS kra, sum(s.nssf + s.employer_nssf)::numeric(18,2) AS nssf, sum(s.shif)::numeric(18,2) AS shif,
              sum((SELECT coalesce(sum((i->>'amount')::numeric), 0) FROM jsonb_array_elements(s.items) i JOIN staff_loans l ON l.id = (i->>'loanId')::uuid AND l.kind = 'helb'))::numeric(18,2) AS helb
       FROM payroll_runs r JOIN payslips s ON s.run_id = r.id WHERE r.status = 'posted' AND r.period >= $1 GROUP BY r.period`,
        [start],
      )
    ).rows;
    const books = (
      await tx.query(
        `SELECT date_trunc('month', e.entry_date)::date AS m, coalesce(sum(l.credit - l.debit) FILTER (WHERE a.system_key IN ('vat_output','vat_input','vat_wh_credit') AND e.source_type <> 'manual'), 0)::numeric(18,2) AS vat,
              coalesce(sum(l.credit - l.debit) FILTER (WHERE a.type = 'income' AND a.subtype = 'operating'), 0)::numeric(18,2) AS sales
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id WHERE e.entry_date >= $1 GROUP BY 1`,
        [start],
      )
    ).rows;
    const withheld = (
      await tx.query(
        `SELECT payment_date AS date, sum(wht)::numeric(18,2) AS wht, sum(vat_withheld)::numeric(18,2) AS vat FROM payments WHERE kind = 'made' AND status = 'posted' AND payment_date >= $1 AND (wht > 0 OR vat_withheld > 0) GROUP BY 1`,
        [start],
      )
    ).rows;
    const filed = (await tx.query('SELECT tax, period, filed_on, reference FROM tax_filings')).rows;
    return duties(
      {
        taxes: org.taxes,
        payroll: org.features.includes('payroll'),
        yearStart: org.fiscal_start_month,
        since: org.since,
        employed: (m) => staff.some((s) => s.start_date <= dayOf(m, 1, 0) && (!s.end_date || s.end_date >= m)),
        pay: new Map(pay.map((p) => [p.period, p])),
        vat: new Map(books.map((b) => [b.m, b.vat])),
        sales: new Map(books.map((b) => [b.m, b.sales])),
        withheld,
        filed: new Map(filed.map((x) => [`${x.tax}|${x.period}`, x])),
      },
      from,
      to,
    );
  }
}

const Filed = z.object({
  tax: z.enum(['paye', 'nssf', 'shif', 'helb', 'vat', 'tot', 'instalment', 'wht', 'whvat', 'income_balance', 'income_return']),
  period: zDate,
  filedOn: zDate.nullable(),
  reference: zOptional(60),
});
@Needs('payroll')
@Controller('taxes/calendar')
export class CalendarController {
  constructor(
    private readonly db: Db,
    private readonly calendar: Calendar,
  ) {}
  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(z.object({ today: zDate }))) q: { today: string }) {
    return this.db.run(ctx, (tx) => this.calendar.list(tx, ctx, q.today));
  }
  /** Marks a return as filed, or takes the mark away. This is a note for you: nothing is sent to KRA. */
  @HttpCode(200)
  @Put()
  mark(@Org() ctx: Ctx, @Body(new Zod(Filed)) b: z.infer<typeof Filed>) {
    return this.db.run(ctx, async (tx) => {
      if (b.filedOn && b.filedOn > '2100-01-01') throw new BadRequestException('Check the date.');
      if (b.filedOn)
        await tx.query(
          'INSERT INTO tax_filings (org_id, tax, period, filed_on, reference, filed_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, tax, period) DO UPDATE SET filed_on = $4, reference = $5, filed_by = $6',
          [ctx.orgId, b.tax, b.period, b.filedOn, b.reference, ctx.userId],
        );
      else await tx.query('DELETE FROM tax_filings WHERE tax = $1 AND period = $2', [b.tax, b.period]);
      await audit(tx, ctx, b.filedOn ? 'marked as filed' : 'unmarked as filed', 'tax return', null, { number: `${b.tax} ${b.period}` });
      return { ok: true };
    });
  }
}
