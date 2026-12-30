import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { zId } from '../common/http';
import { dec, Decimal, str } from '../common/money';
import { Ctx, Tx } from '../db/db.service';
import { depositOf, depositTotal } from './deposits';
import { Documents } from './documents';

/** What a customer pays from a private link: an invoice, the deposit on a quote, or everything they owe. */
export type Target = { documentId: string } | { contactId: string };
export const zTarget: z.ZodType<Target> = z.union(
  [z.strictObject({ documentId: zId }), z.strictObject({ contactId: zId })],
  'Choose an invoice',
);
export interface Due {
  amount: string;
  currency: string;
  /** What to call it: INV-00012, QUO-00003, or nothing for a whole account. */
  number: string | null;
}
const OPEN = `kind = 'invoice' AND status = 'posted' AND currency = 'KES' AND amount_paid < total`;

@Injectable()
export class Settle {
  constructor(private readonly docs: Documents) {}

  /** How much is left to pay, or null when there is nothing. */
  async due(tx: Tx, t: Target): Promise<Due | null> {
    if ('contactId' in t) {
      const { rows } = await tx.query(
        `SELECT coalesce(sum(CASE kind WHEN 'invoice' THEN total - amount_paid ELSE amount_paid - total END), 0)::numeric(18,2) AS v FROM documents
         WHERE contact_id = $1 AND kind IN ('invoice','credit_note') AND status = 'posted' AND currency = 'KES'`,
        [t.contactId],
      );
      return dec(rows[0].v).greaterThan(0) ? { amount: rows[0].v, currency: 'KES', number: null } : null;
    }
    const d = (
      await tx.query('SELECT id, kind, number, status, currency, total - amount_paid AS balance FROM documents WHERE id = $1', [
        t.documentId,
      ])
    ).rows[0];
    if (d?.kind === 'invoice')
      return d.status === 'posted' && dec(d.balance).greaterThan(0) ? { amount: d.balance, currency: d.currency, number: d.number } : null;
    if (d?.kind !== 'quote' || d.status !== 'accepted') return null;
    if ((await tx.query(`SELECT 1 FROM documents WHERE source_id = $1 AND kind = 'invoice' AND status <> 'void'`, [d.id])).rowCount)
      return null;
    const made = await depositOf(tx, d.id),
      q = made ? null : await this.docs.read(tx, d.id);
    const amount = made ? dec(made.balance) : q.deposit_percent ? depositTotal(q.lines, q.deposit_percent) : dec(0);
    return amount.greaterThan(0) ? { amount: str(amount), currency: d.currency, number: d.number } : null;
  }

  /** Money that came in for this but is not recorded yet, so that nobody is asked for it a second time. */
  async received(tx: Tx, t: Target): Promise<string | null> {
    const whose =
      'contactId' in t
        ? 'x.contact_id = $1 OR x.document_id IN (SELECT id FROM documents WHERE contact_id = $1)'
        : `x.document_id = $1 OR x.document_id = (SELECT deposit_for FROM documents WHERE id = $1) OR x.contact_id = (SELECT contact_id FROM documents WHERE id = $1)`;
    const { rows } = await tx.query(
      `SELECT sum(amount)::numeric(18,2) AS v FROM (
         SELECT x.amount FROM card_payments x WHERE (${whose}) AND x.status = 'paid' AND x.is_live AND x.payment_id IS NULL AND NOT x.is_dismissed
         UNION ALL SELECT m.amount FROM mpesa_requests x JOIN mpesa_receipts m ON m.id = x.receipt_id WHERE (${whose}) AND m.payment_id IS NULL AND NOT m.is_dismissed) y`,
      ['contactId' in t ? t.contactId : t.documentId],
    );
    return rows[0].v;
  }

  /** Decides which invoices a payment settles, once the money is confirmed. A deposit gets its invoice here. */
  async allocate(tx: Tx, ctx: Ctx, t: Target, on: string, amount: string) {
    if ('documentId' in t) {
      let d = (await tx.query('SELECT id, kind, number, contact_id, currency FROM documents WHERE id = $1', [t.documentId])).rows[0];
      if (!d || !['invoice', 'quote'].includes(d.kind) || d.currency !== 'KES')
        throw new BadRequestException('Choose an invoice in Kenyan shillings.');
      if (d.kind === 'quote') {
        const made = (await depositOf(tx, d.id)) ?? (await this.docs.deposit(tx, ctx, d.id, { date: on, paidNow: true }));
        d = { ...d, id: made.id, number: made.number };
      }
      return { contactId: d.contact_id as string, label: d.number as string, allocations: [{ documentId: d.id as string, amount }] };
    }
    const c = (await tx.query('SELECT name FROM contacts WHERE id = $1', [t.contactId])).rows[0];
    if (!c) throw new BadRequestException('Choose a customer.');
    const open = (
      await tx.query(
        `SELECT id, number, total - amount_paid AS balance FROM documents WHERE contact_id = $1 AND ${OPEN} AND issue_date <= $2 ORDER BY due_date, issue_date, number FOR UPDATE`,
        [t.contactId, on],
      )
    ).rows;
    let left = dec(amount);
    const allocations: { documentId: string; amount: string }[] = [];
    for (const d of open) {
      if (!left.greaterThan(0) || allocations.length === 200) break;
      const part = Decimal.min(left, d.balance);
      allocations.push({ documentId: d.id, amount: str(part) });
      left = left.minus(part);
    }
    if (left.greaterThan(0))
      throw new BadRequestException(`${c.name} has only ${str(dec(amount).minus(left))} of unpaid invoices from before this date.`);
    return { contactId: t.contactId, label: `the account of ${c.name}`, allocations };
  }
}
