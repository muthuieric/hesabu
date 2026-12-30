import { ConflictException } from '@nestjs/common';
import { dec, Decimal, lineAmounts, sum } from '../common/money';
import type { Tx } from '../db/db.service';

/**
 * A deposit is part of an accepted quote, paid before the work is done. It gets an invoice of its own, because VAT is due when it is paid.
 * The money is not income yet, so it waits in Customer Deposits until the invoice for the rest is posted.
 */
interface QuoteLine {
  quantity: string;
  unit_price: string;
  discount_percent: string;
  account_id: string;
  tax_rate_id: string | null;
  tax_rate: string;
  net: string;
}
interface Part {
  accountId: string;
  taxRateId: string | null;
  rate: string;
  net: Decimal;
}

/** What each line comes to once the deposit is taken off. */
export const restPrice = (l: { unit_price: string }, percent: number) =>
  dec(l.unit_price)
    .times(100 - percent)
    .div(100)
    .toDecimalPlaces(4)
    .toFixed();
/** The deposit, one part for each income account and VAT rate. It is the quote less the rest, so the two always add up to the quote before VAT. */
export function depositParts(lines: QuoteLine[], percent: number): Part[] {
  const parts = new Map<string, Part>();
  for (const l of lines) {
    const key = `${l.account_id}|${l.tax_rate_id}`,
      p = parts.get(key) ?? { accountId: l.account_id, taxRateId: l.tax_rate_id, rate: l.tax_rate, net: dec(0) };
    p.net = p.net.plus(l.net).minus(lineAmounts(l.quantity, restPrice(l, percent), l.tax_rate, l.discount_percent).net);
    parts.set(key, p);
  }
  return [...parts.values()].filter((p) => p.net.greaterThan(0));
}
export const depositTotal = (lines: QuoteLine[], percent: number) =>
  sum(
    depositParts(lines, percent).map((p) => {
      const a = lineAmounts('1', p.net.toFixed(2), p.rate);
      return a.net.plus(a.tax);
    }),
  );

export interface Deposit {
  id: string;
  number: string;
  percent: number;
  total: string;
  balance: string;
  credited: string;
}
/** The deposit invoice of a quote, and how much of it was credited back. */
export async function depositOf(tx: Tx, quoteId: string): Promise<Deposit | null> {
  const r = await tx.query(
    `SELECT d.id, d.number, d.deposit_percent AS percent, d.total, d.total - d.amount_paid AS balance,
       (SELECT coalesce(sum(c.total), 0)::numeric(18,2) FROM documents c WHERE c.source_id = d.id AND c.kind = 'credit_note' AND c.status = 'posted') AS credited
     FROM documents d WHERE d.deposit_for = $1 AND d.status = 'posted'`,
    [quoteId],
  );
  return r.rows[0] ?? null;
}
/** A deposit that was credited back in full no longer counts. One credited in part cannot be taken off exactly, so a person sorts it out first. */
export function inForce(d: Deposit | null) {
  if (!d || dec(d.credited).greaterThanOrEqualTo(d.total)) return null;
  if (!dec(d.credited).isZero())
    throw new ConflictException(
      `Part of deposit invoice ${d.number} was credited. Credit the rest of it, and then make one invoice for the whole quote.`,
    );
  return d;
}
/** The invoice that took this deposit off, if there is one. */
export const finalOf = async (tx: Tx, depositInvoiceId: string) =>
  (await tx.query(`SELECT id, number, status FROM documents WHERE deposit_invoice_id = $1 AND status <> 'void'`, [depositInvoiceId]))
    .rows[0] as { id: string; number: string | null; status: string } | undefined;

/** Whether this document's sales still wait in Customer Deposits, rather than being income. Refuses what would leave the deposit counted twice or not at all. */
export async function waits(tx: Tx, d: { kind: string; deposit_for: string | null; source_id: string | null; total: string }) {
  if (d.kind === 'invoice') return !!d.deposit_for;
  if (d.kind !== 'credit_note' || !d.source_id) return false;
  const of = (await tx.query('SELECT id, number, total, deposit_for FROM documents WHERE id = $1 FOR UPDATE', [d.source_id])).rows[0];
  if (!of?.deposit_for) return false;
  const credited = (await depositOf(tx, of.deposit_for))?.credited ?? '0';
  if (dec(credited).plus(d.total).greaterThan(of.total))
    throw new ConflictException(`Deposit invoice ${of.number} was for ${of.total}, so no more than that can be credited.`);
  const final = await finalOf(tx, of.id);
  if (final?.status === 'draft')
    throw new ConflictException('A draft invoice for the rest of the quote takes this deposit off. Delete that draft first.');
  return !final; // once the final invoice is posted, the deposit has become income
}
/** What moves out of Customer Deposits into income when the final invoice is posted. */
export async function released(tx: Tx, depositInvoiceId: string) {
  const d = (
    await tx.query('SELECT id, number, status, deposit_for, source_id, total FROM documents WHERE id = $1 FOR UPDATE', [depositInvoiceId])
  ).rows[0];
  const now = d.status === 'posted' && (await depositOf(tx, d.deposit_for));
  if (!now || !dec(now.credited).isZero())
    throw new ConflictException(
      `Deposit invoice ${d.number} was cancelled or credited. Delete this draft and create it again from the quote.`,
    );
  return (
    await tx.query(
      'SELECT account_id, sum(base_net)::numeric(18,2) AS net FROM document_lines WHERE document_id = $1 GROUP BY account_id',
      [depositInvoiceId],
    )
  ).rows as { account_id: string; net: string }[];
}
/** Voids that would leave a deposit without its other half are refused, with what to do first. */
export async function mayVoid(
  tx: Tx,
  d: { id: string; kind: string; deposit_for: string | null; deposit_invoice_id: string | null; source_id: string | null },
) {
  if (d.deposit_for) {
    const final = await finalOf(tx, d.id);
    if (final)
      throw new ConflictException(
        final.status === 'draft'
          ? 'A draft invoice for the rest of the quote takes this deposit off. Delete that draft first.'
          : `${final.number} took this deposit off. Void that invoice first.`,
      );
  }
  if (d.deposit_invoice_id) {
    const c = await tx.query(`SELECT number FROM documents WHERE source_id = $1 AND kind = 'credit_note' AND status = 'posted' LIMIT 1`, [
      d.deposit_invoice_id,
    ]);
    if (c.rowCount) throw new ConflictException(`Credit note ${c.rows[0].number} was made for the deposit. Void it first.`);
  }
  if (d.kind === 'credit_note' && d.source_id) {
    const whole = (
      await tx.query(
        `SELECT i.number FROM documents c JOIN documents i ON i.source_id = c.deposit_for AND i.kind = 'invoice' AND i.status <> 'void' AND i.deposit_invoice_id IS NULL
         WHERE c.id = $1 AND c.deposit_for IS NOT NULL`,
        [d.source_id],
      )
    ).rows[0];
    if (whole)
      throw new ConflictException(
        `The quote was invoiced in full${whole.number ? ` on ${whole.number}` : ''} after this deposit was credited. Void that invoice first.`,
      );
  }
}
