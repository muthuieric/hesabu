import { dec, sum } from '../common/money';
import { Ctx, nextNumber, Tx } from '../db/db.service';
import { Auth, call, check, clip, isPin, LATER, n, priced, product, Rejected, SENDER } from './kra';

/** The result of one step: something was dealt with, there is nothing left, or KRA cannot be reached now. */
export type Step = 'more' | 'done' | 'later';

/**
 * Sends the oldest movement that is ready. KRA wants the invoice before the movement that belongs to it, so those wait for each other.
 * One that KRA refuses is set aside with the reason, and the rest carry on.
 */
export async function sendMovement(tx: Tx, ctx: Ctx, s: any, auth: Auth, log: (e: any) => void): Promise<Step> {
  const q = (
    await tx.query(
      `SELECT * FROM etims_stock q WHERE environment = $1 AND status = 'queued' AND next_try <= now()
         AND NOT EXISTS (SELECT 1 FROM etims_submissions x WHERE x.document_id = q.document_id AND x.status <> 'accepted') ORDER BY id LIMIT 1`,
      [s.environment],
    )
  ).rows[0];
  if (!q) return 'done';
  let body: any = null;
  try {
    body = await movement(tx, ctx, s, auth, q);
    if (body) check(await call(s.environment, '/insertStockIO', body, auth), q.attempts > 0);
    await tx.query(`UPDATE etims_stock SET status = 'accepted', attempts = attempts + 1, error = NULL, request = $2 WHERE id = $1`, [
      q.id,
      body && JSON.stringify(body),
    ]);
    return 'more';
  } catch (e: any) {
    const refused = e instanceof Rejected;
    if (!refused) log(e);
    // Only counts as sent when there was something to send, so a missing item class is never mistaken for an unanswered message.
    await tx.query(
      `UPDATE etims_stock SET status = $2, attempts = attempts + $5, error = $3, request = coalesce($4, request), next_try = ${LATER} WHERE id = $1`,
      [q.id, refused ? 'rejected' : 'queued', String(e?.message ?? e).slice(0, 500), body && JSON.stringify(body), body ? 1 : 0],
    );
    return refused ? 'more' : 'later';
  }
}

async function movement(tx: Tx, ctx: Ctx, s: any, auth: Auth, q: any) {
  // KRA counts to two decimals. Something smaller than that is not a movement to them.
  const lines = (
    await tx.query('SELECT * FROM etims_stock_lines WHERE record_id = $1 AND abs(round(quantity, 2)) > 0 ORDER BY item_id', [q.id])
  ).rows;
  if (!lines.length) return null;
  const items: any[] = [];
  for (const [i, l] of lines.entries()) {
    const p = await product(tx, ctx, s, auth, l.item_id),
      gross = dec(l.net).plus(l.tax),
      a = priced(gross, dec(l.quantity).abs());
    items.push({
      itemSeq: i + 1,
      itemCd: p.code,
      itemClsCd: p.cls,
      itemNm: clip(p.name, 200),
      bcd: null,
      pkgUnitCd: 'NT',
      pkg: n(a.qty),
      qtyUnitCd: 'U',
      qty: n(a.qty),
      itemExprDt: null,
      prc: n(a.price),
      splyAmt: n(a.supply),
      totDcAmt: n(a.discount),
      taxblAmt: n(s.taxable_includes_vat ? gross : dec(l.net)),
      taxTyCd: p.taxType,
      taxAmt: n(dec(l.tax)),
      totAmt: n(gross),
    });
  }
  const no = q.number ?? (await nextNumber(tx, ctx.orgId, `etims_stock_${s.environment}`));
  if (!q.number) await tx.query('UPDATE etims_stock SET number = $2 WHERE id = $1', [q.id, no]);
  const d = q.document_id
    ? (
        await tx.query(
          `SELECT c.name, c.tax_pin, (SELECT o.number FROM etims_stock o WHERE o.document_id = d.source_id AND o.environment = $2 AND o.number IS NOT NULL ORDER BY o.id LIMIT 1) AS first
           FROM documents d JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1`,
          [q.document_id, s.environment],
        )
      ).rows[0]
    : null;
  const add = (k: string) => n(sum(items.map((i) => i[k])));
  return {
    tin: s.tin,
    bhfId: s.branch,
    sarNo: no,
    // Goods coming back name the movement they left with. Everything else names itself, as in KRA's example.
    orgSarNo: ['03', '12'].includes(q.type) ? (d?.first ?? no) : no,
    regTyCd: 'M',
    custTin: isPin(d?.tax_pin) ? d.tax_pin.toUpperCase() : null,
    custNm: d ? clip(d.name, 100) : null,
    custBhfId: null,
    sarTyCd: q.type,
    ocrnDt: q.happened_on.replace(/-/g, ''),
    totItemCnt: items.length,
    totTaxblAmt: add('taxblAmt'),
    totTaxAmt: add('taxAmt'),
    totAmt: add('totAmt'),
    remark: clip(q.note, 400),
    ...SENDER,
    itemList: items,
  };
}

/** Tells KRA how many of one product are left, once every movement of it has arrived. */
export async function sendBalance(tx: Tx, s: any, auth: Auth, log: (e: any) => void): Promise<Step> {
  if (!s.is_active || !s.sends_stock) return 'done';
  const b = (
    await tx.query('SELECT * FROM etims_balances_due WHERE environment = $1 AND next_try <= now() ORDER BY item_code LIMIT 1', [
      s.environment,
    ])
  ).rows[0];
  if (!b) return 'done';
  const done = (sql: string, ...args: unknown[]) =>
    tx.query(`UPDATE etims_products SET ${sql} WHERE environment = $1 AND item_id = $2`, [s.environment, b.item_id, ...args]);
  try {
    check(
      await call(
        s.environment,
        '/saveStockMaster',
        { tin: s.tin, bhfId: s.branch, itemCd: b.item_code, rsdQty: Number(b.quantity), ...SENDER },
        auth,
      ),
    );
    await done('balance = $3, error = NULL, next_try = now()', b.quantity);
    return 'more';
  } catch (e: any) {
    const refused = e instanceof Rejected;
    if (!refused) log(e);
    await done(`error = $3, next_try = now() + make_interval(mins => $4)`, String(e?.message ?? e).slice(0, 500), refused ? 360 : 5);
    return refused ? 'more' : 'later';
  }
}
