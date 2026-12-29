import { BadRequestException } from '@nestjs/common';
import { todayHere } from '../common/jobs';
import { dec, Decimal, round2, str, sum } from '../common/money';
import { Ctx, nextNumber, Tx } from '../db/db.service';

/** Called while posting. Adds the document to the queue for KRA in the same transaction, or refuses with a reason that can be fixed now. */
export async function queueForKra(tx: Tx, ctx: Ctx, doc: { id: string; kind: string; source_id: string | null }) {
  if (doc.kind !== 'invoice' && doc.kind !== 'credit_note') return;
  const s = (await tx.query('SELECT environment, sends_stock FROM etims_settings WHERE is_active')).rows[0];
  if (!s) return;
  if (doc.kind === 'credit_note') {
    const o =
      doc.source_id &&
      (await tx.query('SELECT status FROM etims_submissions WHERE document_id = $1 AND environment = $2', [doc.source_id, s.environment]))
        .rows[0];
    if (!o)
      throw new BadRequestException(
        'KRA needs credit notes to name an invoice it already has. Open that invoice and choose Create credit note.',
      );
  }
  const bad = (
    await tx.query(
      `SELECT a.name AS account, CASE WHEN $2 AND i.kind = 'stock' THEN coalesce(i.etims_class, a.etims_class) ELSE a.etims_class END AS etims_class, CASE WHEN $2 AND i.kind = 'stock' THEN i.name END AS goods, t.name AS rate, l.tax_rate, coalesce(t.etims_type, CASE WHEN l.tax_rate_id IS NULL THEN 'D' END) AS type
     FROM document_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN tax_rates t ON t.id = l.tax_rate_id LEFT JOIN items i ON i.id = l.item_id WHERE l.document_id = $1`,
      [doc.id, s.sends_stock],
    )
  ).rows;
  for (const l of bad) {
    if (!l.etims_class)
      throw new BadRequestException(
        l.goods
          ? `Give "${l.goods}" a KRA item class before selling it. Edit the product to add one.`
          : `Give "${l.account}" a KRA item class in Settings before posting to it.`,
      );
    if (!l.type) throw new BadRequestException(`"${l.rate}" has no matching KRA tax type, so it cannot go on an eTIMS invoice.`);
  }
  const no = await nextNumber(tx, ctx.orgId, `etims_${s.environment}`);
  await tx.query('INSERT INTO etims_submissions (document_id, org_id, environment, invoice_no) VALUES ($1,$2,$3,$4)', [
    doc.id,
    ctx.orgId,
    s.environment,
    no,
  ]);
}

/** KRA's codes for why goods moved. */
export const MOVES = {
  bill: '02',
  credit_note: '03',
  found: '06',
  invoice: '11',
  supplier_credit: '12',
  discarded: '15',
  missing: '16',
} as const;
export type Reason = keyof typeof MOVES;
/** The same codes in words, for people. */
export const MOVE_NAMES: Record<string, string> = {
  '02': 'Bought',
  '03': 'Returned by a customer',
  '06': 'Added',
  '11': 'Sold',
  '12': 'Returned to a supplier',
  '15': 'Damaged, expired or lost',
  '16': 'Taken away',
};

/**
 * Called while stock moves, in the same transaction. Notes the movement for KRA, if the business sends stock.
 * Nothing is refused here: goods that came in did come in. What KRA still needs is asked for under Connections.
 */
export async function queueStock(
  tx: Tx,
  ctx: Ctx,
  moves: { itemId: string; quantity: Decimal; value: Decimal }[],
  o: { reason: Reason | 'correction'; date: string; note: string; documentId?: string },
) {
  if (!moves.length) return;
  const s = (await tx.query('SELECT environment FROM etims_settings WHERE is_active AND sends_stock')).rows[0];
  if (!s) return;
  const ids = [...new Set(moves.map((m) => m.itemId))];
  // What a document says the goods sold or cost for, with its VAT. An adjustment has no price, so it goes at cost, with the VAT that goods of that kind carry.
  const amounts = new Map(
    (
      await tx.query(
        `SELECT i.id, coalesce(t.rate, 0) AS rate, d.net, d.tax FROM items i LEFT JOIN tax_rates t ON t.id = i.tax_rate_id
         LEFT JOIN (SELECT item_id, sum(base_net) AS net, sum(base_tax) AS tax FROM document_lines WHERE document_id = $2 GROUP BY item_id) d ON d.item_id = i.id WHERE i.id = ANY($1)`,
        [ids, o.documentId ?? null],
      )
    ).rows.map((r) => [r.id as string, r]),
  );
  const lines = ids.map((id) => {
    const own = moves.filter((m) => m.itemId === id),
      quantity = sum(own.map((m) => m.quantity)),
      a = amounts.get(id)!,
      cost = sum(own.map((m) => m.value)).abs();
    return { id, quantity, net: dec(a.net ?? cost), tax: a.net === null ? round2(cost.times(a.rate).div(100)) : dec(a.tax) };
  });
  const type = MOVES[o.reason === 'correction' ? (lines[0].quantity.isNegative() ? 'missing' : 'found') : o.reason];
  await addRecord(tx, ctx, s.environment, { type, date: o.date, note: o.note, documentId: o.documentId, lines });
}
async function addRecord(
  tx: Tx,
  ctx: Ctx,
  environment: string,
  r: {
    type: string;
    date: string;
    note: string;
    documentId?: string;
    lines: { id: string; quantity: Decimal; net: Decimal; tax: Decimal }[];
  },
) {
  const {
    rows: [{ id }],
  } = await tx.query(
    'INSERT INTO etims_stock (org_id, environment, type, happened_on, note, document_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [ctx.orgId, environment, r.type, r.date, r.note, r.documentId ?? null],
  );
  for (const l of r.lines)
    await tx.query('INSERT INTO etims_stock_lines (org_id, record_id, item_id, quantity, net, tax) VALUES ($1,$2,$3,$4,$5,$6)', [
      ctx.orgId,
      id,
      l.id,
      l.quantity.toFixed(4),
      str(l.net),
      str(l.tax),
    ]);
}

/**
 * Tells KRA about stock it has not heard of: everything on the shelves the first time, and later whatever moved while sending was off.
 * The products are locked first, so a sale at the same moment is either counted here or sends its own movement, never both and never neither.
 */
export async function queueWhatIsMissing(tx: Tx, ctx: Ctx, environment: string) {
  await tx.query(`SELECT 1 FROM items WHERE kind = 'stock' ORDER BY id FOR NO KEY UPDATE`);
  const rows = (
    await tx.query(
      `SELECT * FROM (SELECT i.id, i.name, i.quantity - coalesce(k.known, 0) AS quantity, CASE WHEN i.quantity > 0 THEN i.value / i.quantity ELSE i.purchase_price END AS cost, coalesce(t.rate, 0) AS rate
       FROM items i LEFT JOIN tax_rates t ON t.id = i.tax_rate_id
       LEFT JOIN (SELECT l.item_id, sum(l.quantity) AS known FROM etims_stock_lines l JOIN etims_stock q ON q.id = l.record_id WHERE q.environment = $1 AND q.status <> 'left_out' GROUP BY l.item_id) k ON k.item_id = i.id
       WHERE i.kind = 'stock') x WHERE quantity <> 0 ORDER BY quantity < 0, name`,
      [environment],
    )
  ).rows;
  for (const type of [MOVES.found, MOVES.missing]) {
    const own = rows.filter((r) => dec(r.quantity).isNegative() === (type === MOVES.missing));
    for (let i = 0; i < own.length; i += 100)
      await addRecord(tx, ctx, environment, {
        type,
        date: todayHere(),
        note: type === MOVES.found ? 'Stock on hand when sending began' : 'Stock that left while sending was off',
        lines: own.slice(i, i + 100).map((r) => {
          const net = round2(dec(r.cost).times(r.quantity).abs());
          return { id: r.id, quantity: dec(r.quantity), net, tax: round2(net.times(r.rate).div(100)) };
        }),
      });
  }
  return rows.length;
}

/** Movements that never left because something was missing, such as an item class, go again as soon as someone fills in what was missing. */
export const tryUnsentAgain = (tx: Tx) =>
  tx.query(`UPDATE etims_stock SET status = 'queued', next_try = now() WHERE status = 'rejected' AND number IS NULL`);
