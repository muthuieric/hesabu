import { Tx } from '../db/db.service';

/** Reduces a payee or statement line to the words that identify it, so "Fuel station 0412" matches "FUEL STATION 0387". */
export const essence = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .join(' ');

/** What was chosen last time for the same payee. This is plain memory, not AI, so it works offline and never guesses. */
export async function pastChoice(tx: Tx, names: string[]) {
  const rows = (
    await tx.query(
      `SELECT e.payee, e.account_id, e.tax_rate_id, a.name FROM expenses e JOIN accounts a ON a.id = e.account_id AND a.is_active WHERE e.status = 'posted' ORDER BY e.created_at DESC, e.number DESC LIMIT 3000`,
    )
  ).rows;
  const seen = new Map<string, { accountId: string; taxRateId: string | null; name: string }>();
  for (const r of rows) {
    const k = essence(r.payee);
    if (k && !seen.has(k)) seen.set(k, { accountId: r.account_id, taxRateId: r.tax_rate_id, name: r.name });
  }
  return new Map(
    names.flatMap((n) => {
      const hit = seen.get(essence(n));
      return hit ? [[n, hit] as const] : [];
    }),
  );
}
