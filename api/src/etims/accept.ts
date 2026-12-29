import { ConflictException } from '@nestjs/common';
import { dec, str } from '../common/money';
import { Ctx, nextNumber, Tx } from '../db/db.service';
import { isPin } from './kra';

export type Cost = 'bill' | 'expense' | 'supplier_credit';
/** The bill, supplier credit or expense a KRA invoice is matched with, in one shape. */
export async function costOf(tx: Tx, kind: Cost, id: string) {
  return (
    await tx.query(
      kind === 'expense'
        ? `SELECT id, 'expense' AS kind, number, status, total, tax, supplier_pin AS pin, payee AS supplier, NULL::uuid AS contact_id, etims_no FROM expenses WHERE id = $1 FOR NO KEY UPDATE`
        : `SELECT d.id, d.kind, d.number, d.status, d.base_total AS total, (SELECT coalesce(sum(base_tax), 0) FROM document_lines WHERE document_id = d.id) AS tax, c.tax_pin AS pin, c.name AS supplier, d.contact_id, d.etims_no
           FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1 AND d.kind = '${kind === 'bill' ? 'bill' : 'supplier_credit'}' FOR NO KEY UPDATE OF d`,
      [id],
    )
  ).rows[0];
}
/** Why the two cannot be the same invoice, in words a person can act on. A shilling of difference is rounding. */
export function mismatch(
  p: { supplier_pin: string; total: string; tax: string },
  c: { number: string; pin: string | null; total: string; tax: string },
) {
  if (isPin(c.pin) && c.pin!.toUpperCase() !== p.supplier_pin)
    return `${c.number} is from a supplier with PIN ${c.pin}, but KRA has this invoice from ${p.supplier_pin}.`;
  if (dec(c.total).minus(p.total).abs().greaterThan(1))
    return `${c.number} is for ${str(dec(c.total))}, but KRA has ${str(dec(p.total))}. Correct yours, or ask the supplier to correct theirs.`;
  if (dec(c.tax).minus(p.tax).abs().greaterThan(1))
    return `The VAT on ${c.number} is ${str(dec(c.tax))}, but KRA has ${str(dec(p.tax))}. Correct yours, or ask the supplier to correct theirs.`;
  return null;
}
/** Puts the acceptance in the queue, and writes KRA's number and the supplier's PIN on the cost where they were missing. */
export async function queueAcceptance(tx: Tx, ctx: Ctx, p: any, c: any) {
  const no = p.number ?? (await nextNumber(tx, ctx.orgId, `etims_purchase_${p.environment}`));
  await tx.query(
    `UPDATE etims_purchases SET status = 'queued', number = $2, document_id = $3, expense_id = $4, error = NULL, next_try = now() WHERE id = $1`,
    [p.id, no, c.kind === 'expense' ? null : c.id, c.kind === 'expense' ? c.id : null],
  );
  await tx.query(
    `UPDATE ${c.kind === 'expense' ? 'expenses' : 'documents'} SET etims_no = $2, etims_exempt = false WHERE id = $1 AND etims_no IS NULL`,
    [c.id, String(p.invoice_no)],
  );
  if (!c.pin)
    await (c.kind === 'expense'
      ? tx.query('UPDATE expenses SET supplier_pin = $2 WHERE id = $1', [c.id, p.supplier_pin])
      : tx.query('UPDATE contacts SET tax_pin = $2 WHERE id = $1 AND tax_pin IS NULL', [c.contact_id, p.supplier_pin]));
}

/** A bill made from a KRA invoice accepts that invoice when it is posted, if the amounts still agree. If not, it waits under From KRA. */
export async function acceptOnPosting(tx: Tx, ctx: Ctx, documentId: string) {
  const p = (await tx.query(`SELECT * FROM etims_purchases WHERE document_id = $1 AND status = 'new' FOR UPDATE`, [documentId])).rows[0];
  if (!p) return;
  const c = await costOf(tx, p.receipt_type === 'R' ? 'supplier_credit' : 'bill', documentId);
  if (c && !mismatch(p, c)) await queueAcceptance(tx, ctx, p, c);
}

/** Called before a cost is voided. An acceptance KRA may already have cannot be taken back, so the cost has to stay. */
export async function release(tx: Tx, column: 'document_id' | 'expense_id', id: string) {
  const p = (await tx.query(`SELECT * FROM etims_purchases WHERE ${column} = $1 FOR UPDATE`, [id])).rows[0];
  if (!p) return;
  if (p.status === 'accepted')
    throw new ConflictException(
      'You told KRA that you accept this invoice, so it cannot be voided. Ask the supplier for a credit note, and record that.',
    );
  if (p.status === 'queued' && p.attempts > 0)
    throw new ConflictException('KRA is being told that you accept this invoice. Try again when that has finished.');
  await tx.query(`UPDATE etims_purchases SET status = 'new', document_id = NULL, expense_id = NULL, error = NULL WHERE id = $1`, [p.id]);
}
