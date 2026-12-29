import { BadRequestException } from '@nestjs/common';
import { dec, Decimal, round2, str, sum } from '../common/money';

/**
 * Kenyan payroll rates by the month they start. To change a rate, add an entry. Never edit one that has been used.
 * Checked 29 December 2026 against KRA's PAYE guide, NSSF's Year 4 notice, and 2026 guides from PwC, KPMG and others.
 */
export interface Rates {
  from: string;
  bands: [upTo: string | null, percent: string][];
  personalRelief: string;
  insuranceReliefPercent: string;
  insuranceReliefMax: string;
  pensionMax: string;
  nssfPercent: string;
  nssfLower: string;
  nssfUpper: string;
  shifPercent: string;
  shifMin: string;
  ahlPercent: string;
  nita: string;
}
const COMMON = {
  bands: [
    ['24000', '10'],
    ['32333', '25'],
    ['500000', '30'],
    ['800000', '32.5'],
    [null, '35'],
  ] as [string | null, string][],
  personalRelief: '2400',
  insuranceReliefPercent: '15',
  insuranceReliefMax: '5000',
  pensionMax: '30000',
  nssfPercent: '6',
  shifPercent: '2.75',
  shifMin: '300',
  ahlPercent: '1.5',
  nita: '50',
};
export const RATES: Rates[] = [
  { ...COMMON, from: '2025-02', nssfLower: '8000', nssfUpper: '72000' },
  { ...COMMON, from: '2026-02', nssfLower: '9000', nssfUpper: '108000' },
];
/** From February 2027 NSSF limits come from a government notice, so months after this need a fresh check. */
export const CHECKED_THROUGH = '2027-01';

export function ratesFor(period: string): Rates {
  const r = [...RATES].reverse().find((x) => x.from <= period.slice(0, 7));
  if (!r) throw new BadRequestException(`Payroll starts from ${RATES[0].from}. Earlier months used different rules.`);
  return r;
}

export type ItemKind = 'earning' | 'absence' | 'reimbursement' | 'pension' | 'deduction';
export interface Item {
  kind: ItemKind;
  name: string;
  amount: string;
  /** Overtime: the amount is worked out from these, and never typed. */
  hours?: string;
  times?: string;
  /** Set on deductions that pay off a loan or go to HELB or a SACCO. */
  loanId?: string;
}
/** The Regulation of Wages (General) Order: one hour is the monthly basic pay over 225, at one and a half times on normal days and twice on rest days and holidays. */
export const HOURS = '225';
export const withOvertime = (basic: string, items: Item[]): Item[] =>
  items.map((i) =>
    i.hours
      ? {
          ...i,
          amount: str(
            round2(
              dec(basic)
                .div(HOURS)
                .times(i.hours)
                .times(i.times ?? '1.5'),
            ),
          ),
        }
      : i,
  );

export function computePayslip(
  e: { basic: string; items: Item[]; personalRelief: boolean; paysNssf: boolean; insurancePremium: string; taxExempt?: string },
  r: Rates,
) {
  const of = (k: ItemKind) => sum(e.items.filter((i) => i.kind === k).map((i) => i.amount));
  const pct = (v: Decimal, p: string) => round2(v.times(p).div(100));
  const zero = dec(0);
  const gross = dec(e.basic).plus(of('earning')).minus(of('absence'));
  if (gross.isNegative()) throw new BadRequestException('Unpaid time is more than the pay for the month.');
  const nssf = e.paysNssf ? pct(Decimal.min(gross, r.nssfUpper), r.nssfPercent) : zero;
  const shif = gross.isZero() ? zero : Decimal.max(pct(gross, r.shifPercent), r.shifMin);
  const ahl = pct(gross, r.ahlPercent);
  const pension = of('pension'),
    deductions = of('deduction'),
    reimbursed = of('reimbursement');
  // NSSF and a registered pension share one tax-free limit: the lowest of what was paid, 30% of pay, and a fixed amount (columns E1 to E3 of the P9).
  const before = Decimal.max(
    0,
    gross
      .minus(Decimal.min(nssf.plus(pension), pct(gross, '30'), r.pensionMax))
      .minus(shif)
      .minus(ahl),
  );
  // A person with a valid disability certificate pays no tax on the first part of their pay.
  const exempt = Decimal.min(before, e.taxExempt ?? '0'),
    taxable = before.minus(exempt);
  let tax = zero,
    floor = zero;
  for (const [upTo, percent] of r.bands) {
    const top = upTo === null ? taxable : Decimal.min(taxable, upTo);
    if (top.greaterThan(floor)) tax = tax.plus(top.minus(floor).times(percent).div(100));
    if (upTo === null || taxable.lessThanOrEqualTo(upTo)) break;
    floor = dec(upTo);
  }
  tax = round2(tax);
  const available = (e.personalRelief ? dec(r.personalRelief) : zero).plus(
    Decimal.min(pct(dec(e.insurancePremium), r.insuranceReliefPercent), r.insuranceReliefMax),
  );
  const relief = Decimal.min(tax, available);
  const paye = tax.minus(relief);
  const net = gross.plus(reimbursed).minus(nssf).minus(shif).minus(ahl).minus(pension).minus(paye).minus(deductions);
  if (net.isNegative()) throw new BadRequestException(`Deductions are ${str(net.abs())} more than the pay.`);
  const out = {
    gross,
    nssf,
    shif,
    ahl,
    pension,
    exempt,
    taxable,
    tax,
    relief,
    paye,
    deductions,
    reimbursed,
    net,
    employer_nssf: nssf,
    employer_ahl: ahl,
    nita: gross.isZero() ? zero : dec(r.nita),
  };
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, str(v)])) as Record<keyof typeof out, string>;
}
