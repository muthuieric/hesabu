import { dec, str, sum } from '../common/money';
import { Tx } from '../db/db.service';

/**
 * Where cash came from and went between two dates, worked out backwards from profit (the indirect way).
 * Every account that is not cash belongs to exactly one line, so the lines always add up to the real change in the bank accounts.
 */
export async function cashFlow(tx: Tx, from: string, to: string) {
  const rows = (
    await tx.query(
      `WITH moved AS (
         SELECT l.account_id, (l.credit - l.debit) AS v,
                -- Writing an asset down moves no cash, so it is told apart from buying and selling one.
                a.subtype = 'fixed' AND EXISTS (SELECT 1 FROM journal_lines x JOIN accounts b ON b.id = x.account_id WHERE x.entry_id = e.id AND b.type = 'expense')
                  AND NOT EXISTS (SELECT 1 FROM journal_lines x JOIN accounts b ON b.id = x.account_id WHERE x.entry_id = e.id AND (b.subtype = 'bank' OR b.system_key IN ('payable','asset_gain'))) AS writing_down
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE e.entry_date BETWEEN $1 AND $2)
       SELECT a.id, a.code, a.name, a.type, a.subtype, a.system_key, m.writing_down, sum(m.v)::numeric(18,2) AS v
       FROM moved m JOIN accounts a ON a.id = m.account_id GROUP BY a.id, m.writing_down HAVING sum(m.v) <> 0 ORDER BY a.code`,
      [from, to],
    )
  ).rows;
  const line = (r: any) => ({ id: r.id as string, name: r.name as string, amount: r.v as string });
  const total = (list: { amount: string }[]) => str(sum(list.map((l) => l.amount)));
  const pl = rows.filter((r) => r.type === 'income' || r.type === 'expense');
  const profit = str(sum(pl.map((r) => r.v))),
    written = str(sum(rows.filter((r) => r.writing_down).map((r) => r.v))),
    gain = str(sum(rows.filter((r) => r.system_key === 'asset_gain').map((r) => r.v)));
  const flip = (v: string) => str(dec(v).negated());
  const operating = [
    { id: null, name: 'Profit for the period', amount: profit },
    ...(dec(written).isZero() ? [] : [{ id: null, name: 'Add back depreciation, which moves no cash', amount: written }]),
    ...(dec(gain).isZero() ? [] : [{ id: null, name: 'Take out gains and losses on assets sold', amount: flip(gain) }]),
    ...rows
      .filter((r) => (r.type === 'asset' && !['bank', 'fixed'].includes(r.subtype)) || (r.type === 'liability' && r.subtype === 'current'))
      .map(line),
  ];
  const investing = [
    ...rows.filter((r) => r.type === 'asset' && r.subtype === 'fixed' && !r.writing_down).map(line),
    ...(dec(gain).isZero() ? [] : [{ id: null, name: 'Gains and losses on assets sold', amount: gain }]),
  ];
  const financing = rows.filter((r) => r.type === 'equity' || (r.type === 'liability' && r.subtype !== 'current')).map(line);
  const opening = (
    await tx.query(
      `SELECT coalesce(sum(l.debit - l.credit), 0)::numeric(18,2) AS v FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id WHERE a.subtype = 'bank' AND e.entry_date < $1`,
      [from],
    )
  ).rows[0].v as string;
  const change = str(dec(total(operating)).plus(total(investing)).plus(total(financing)));
  return {
    operating: { rows: operating, total: total(operating) },
    investing: { rows: investing, total: total(investing) },
    financing: { rows: financing, total: total(financing) },
    opening,
    change,
    closing: str(dec(opening).plus(change)),
  };
}
