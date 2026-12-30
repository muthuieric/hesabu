import { dec, Decimal, str, sum } from '../common/money';
import type { Tx } from '../db/db.service';
import { balances } from './figures';
import { SIGNED } from './tax-lines';

interface Row {
  id: string | null;
  name: string;
  sales: Decimal;
  quantity: Decimal;
  cost: Decimal | null;
  invoices: number;
}

/**
 * Sales before VAT by product or by customer, from posted invoices less credit notes, in the money of the books.
 * It follows the ledger: a void counts on the day it was voided, and a deposit counts when the final invoice is posted. So these sales are part of the
 * income in Profit and loss, and `other` is the income that did not come from an invoice.
 */
export async function salesBy(tx: Tx, by: 'product' | 'customer', from: string, to: string, location: string | null) {
  // A deposit invoice, and a credit note that gave a deposit back, never touched income.
  const DOCS = `SELECT d.* FROM (${SIGNED('documents', 'issue_date')}) d
    WHERE d.kind IN ('invoice','credit_note') AND d.on_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR coalesce(d.location_id::text, 'main') = $3)
      AND NOT EXISTS (SELECT 1 FROM documents o JOIN journal_lines jl ON jl.entry_id = d.entry_id JOIN accounts ja ON ja.id = jl.account_id AND ja.system_key = 'customer_deposits'
                      WHERE o.id = coalesce(CASE WHEN d.kind = 'credit_note' THEN d.source_id END, d.id) AND o.deposit_for IS NOT NULL)`;
  const SIGN = `d.sign * CASE WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END`,
    args = [from, to, location];
  const rows = new Map<string, Row>();
  const row = (key: string, id: string | null, name: string) => {
    if (!rows.has(key)) rows.set(key, { id, name, sales: dec(0), quantity: dec(0), cost: null, invoices: 0 });
    return rows.get(key)!;
  };
  // Lines without a product are kept together by the account they were recorded under.
  const lines = (
    await tx.query(
      by === 'product'
        ? `WITH d AS (${DOCS}) SELECT coalesce(i.id, a.id) AS key, i.id, coalesce(i.name, a.name) AS name, sum(l.base_net * ${SIGN}) AS sales, sum(l.quantity * ${SIGN}) AS quantity, 0 AS invoices
           FROM d JOIN document_lines l ON l.document_id = d.id JOIN accounts a ON a.id = l.account_id AND a.type = 'income' LEFT JOIN items i ON i.id = l.item_id
           GROUP BY coalesce(i.id, a.id), i.id, coalesce(i.name, a.name)`
        : `WITH d AS (${DOCS}) SELECT c.id AS key, c.id, c.name, sum(l.base_net * ${SIGN}) AS sales, 0 AS quantity,
             (count(DISTINCT d.id) FILTER (WHERE d.kind = 'invoice' AND d.sign = 1) - count(DISTINCT d.id) FILTER (WHERE d.kind = 'invoice' AND d.sign = -1))::int AS invoices
           FROM d JOIN document_lines l ON l.document_id = d.id JOIN accounts a ON a.id = l.account_id AND a.type = 'income' JOIN contacts c ON c.id = d.contact_id GROUP BY c.id`,
      args,
    )
  ).rows;
  for (const l of lines) {
    const r = row(l.key, l.id, l.name);
    r.sales = r.sales.plus(l.sales);
    r.quantity = r.quantity.plus(l.quantity);
    r.invoices += l.invoices;
  }
  // The final invoice of a quote is for the rest. The deposit, invoiced before, became income with it, and belongs to the same products.
  const deposits = (
    await tx.query(
      `WITH d AS (${DOCS}) SELECT d.id AS final, d.sign, d.contact_id, c.name AS contact, a.id AS account_id, a.name AS account, sum(l.base_net) AS net
       FROM d JOIN document_lines l ON l.document_id = d.deposit_invoice_id JOIN accounts a ON a.id = l.account_id JOIN contacts c ON c.id = d.contact_id
       GROUP BY d.id, d.sign, d.contact_id, c.name, a.id, a.name`,
      args,
    )
  ).rows;
  const parts =
    by === 'product' && deposits.length
      ? (
          await tx.query(
            `SELECT l.document_id, l.account_id, i.id, i.name, l.base_net AS net FROM document_lines l LEFT JOIN items i ON i.id = l.item_id WHERE l.document_id = ANY($1) ORDER BY l.line_no`,
            [deposits.map((d) => d.final)],
          )
        ).rows
      : [];
  for (const d of deposits) {
    const amount = dec(d.net).times(d.sign);
    if (by === 'customer') {
      const r = row(d.contact_id, d.contact_id, d.contact);
      r.sales = r.sales.plus(amount);
      continue;
    }
    const same = parts.filter((p) => p.document_id === d.final && p.account_id === d.account_id),
      whole = sum(same.map((p) => p.net));
    let left = amount;
    if (!whole.isZero())
      for (const [i, p] of same.entries()) {
        // The last one takes what is left, so nothing is lost to rounding.
        const share = i === same.length - 1 ? left : amount.times(p.net).div(whole).toDecimalPlaces(2);
        const r = row(p.id ?? d.account_id, p.id, p.name ?? d.account);
        r.sales = r.sales.plus(share);
        left = left.minus(share);
      }
    if (!left.isZero()) {
      const r = row(d.account_id, null, d.account);
      r.sales = r.sales.plus(left);
    }
  }
  if (by === 'product') {
    const costs = (
      await tx.query(
        `SELECT i.id, i.name, -sum(m.value) AS cost FROM stock_moves m JOIN documents d ON d.id = m.document_id AND d.kind IN ('invoice','credit_note') JOIN items i ON i.id = m.item_id
         WHERE m.move_date BETWEEN $1 AND $2 AND ($3::text IS NULL OR coalesce(d.location_id::text, 'main') = $3) GROUP BY i.id`,
        args,
      )
    ).rows;
    for (const c of costs) row(c.id, c.id, c.name).cost = dec(c.cost);
  }
  const list = [...rows.values()]
    .filter((r) => !r.sales.isZero() || !r.quantity.isZero() || r.invoices || (r.cost && !r.cost.isZero()))
    .sort((a, b) => b.sales.comparedTo(a.sales) || a.name.localeCompare(b.name));
  const total = sum(list.map((r) => r.sales)),
    costed = list.filter((r) => r.cost);
  const income = sum((await balances(tx, from, to, null, location)).filter((r) => r.type === 'income').map((r) => dec(r.net).negated()));
  return {
    rows: list.map((r) => ({
      id: r.id,
      name: r.name,
      sales: str(r.sales),
      share: total.greaterThan(0) ? r.sales.div(total).times(100).toFixed(1) : null,
      ...(by === 'product'
        ? { quantity: r.quantity.toString(), cost: r.cost && str(r.cost), profit: r.cost && str(r.sales.minus(r.cost)) }
        : { invoices: r.invoices }),
    })),
    total: str(total),
    invoices: list.reduce((a, r) => a + r.invoices, 0),
    cost: str(sum(costed.map((r) => r.cost!))),
    profit: str(sum(costed.map((r) => r.sales.minus(r.cost!)))),
    other: str(income.minus(total)),
  };
}
