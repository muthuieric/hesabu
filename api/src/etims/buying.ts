import { plain } from '../common/http';
import { dec, str } from '../common/money';
import { Ctx, Tx } from '../db/db.service';
import type { Step } from './goods';
import { Auth, call, check, clip, isPin, LATER, n, RATE, Rejected, SENDER, stamp, TYPES } from './kra';

const num = (v: unknown) => {
  const d = Number(v);
  return Number.isFinite(d) && Math.abs(d) < 1e13 ? dec(d) : dec(0);
};
const word = (v: unknown, max: number) =>
  plain(String(v ?? ''))
    .trim()
    .slice(0, max);
const taxType = (v: unknown) => (TYPES.includes(v as any) ? (v as string) : 'D');

/** Asks KRA for invoices that suppliers reported under this PIN. Nothing is accepted here. */
export async function fetchPurchases(tx: Tx, ctx: Ctx, s: any, auth: Auth) {
  const last = (await tx.query('SELECT fetched_at FROM etims_fetches WHERE environment = $1', [s.environment])).rows[0]?.fetched_at;
  // Asks again for the last two days, in case something reached KRA late. What is already here is skipped.
  const from = last ? new Date(new Date(last).getTime() - 2 * 86_400_000) : new Date(Date.now() - 365 * 86_400_000);
  const note = (sql: string, value: unknown) =>
    tx.query(
      `INSERT INTO etims_fetches (org_id, environment, ${sql}, tried_at) VALUES ($1,$2,$3,now()) ON CONFLICT (org_id, environment) DO UPDATE SET ${sql} = $3, tried_at = now()${sql === 'fetched_at' ? ', error = NULL' : ''}`,
      [ctx.orgId, s.environment, value],
    );
  const began = new Date();
  try {
    const r = await call(s.environment, '/selectTrnsPurchaseSalesList', { tin: s.tin, bhfId: s.branch, lastReqDt: stamp(from) }, auth);
    if (r.resultCd !== '001') check(r);
    let found = 0;
    for (const v of Array.isArray(r.data?.saleList) ? r.data.saleList : []) {
      const day = String(v.salesDt ?? '').match(/^(\d{4})(\d\d)(\d\d)$/),
        pin = String(v.spplrTin ?? '').toUpperCase(),
        no = String(v.spplrInvcNo ?? '');
      if (!isPin(pin) || !/^\d{1,38}$/.test(no) || !day || Number.isNaN(Date.parse(`${day[1]}-${day[2]}-${day[3]}`))) continue;
      // Only the parts Hesabu knows are kept, as plain text and numbers.
      const items = (Array.isArray(v.itemList) ? v.itemList.slice(0, 500) : []).map((i: any) => ({
        code: word(i.itemCd, 20) || null,
        cls: word(i.itemClsCd, 10),
        name: word(i.itemNm, 200) || 'Item',
        barcode: word(i.bcd, 20) || null,
        packUnit: word(i.pkgUnitCd, 5) || 'NT',
        packs: n(num(i.pkg ?? 1)),
        unit: word(i.qtyUnitCd, 5) || 'U',
        quantity: n(num(i.qty)),
        price: n(num(i.prc)),
        supply: n(num(i.splyAmt)),
        discountRate: n(num(i.dcRt)),
        discount: n(num(i.dcAmt)),
        taxType: taxType(i.taxTyCd),
        taxable: n(num(i.taxblAmt)),
        tax: n(num(i.taxAmt)),
        total: n(num(i.totAmt)),
      }));
      const totals = Object.fromEntries(
        TYPES.map((t) => [
          t,
          { taxable: n(num(v[`taxblAmt${t}`])), rate: n(num(v[`taxRt${t}`] ?? RATE[t])), tax: n(num(v[`taxAmt${t}`])) },
        ]),
      );
      const a = await tx.query(
        `INSERT INTO etims_purchases (org_id, environment, supplier_pin, supplier_branch, supplier, invoice_no, receipt_type, sale_date, total, tax, data)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
        [
          ctx.orgId,
          s.environment,
          pin,
          word(v.spplrBhfId, 2) || '00',
          word(v.spplrNm, 160) || pin,
          no,
          v.rcptTyCd === 'R' ? 'R' : 'S',
          `${day[1]}-${day[2]}-${day[3]}`,
          str(num(v.totAmt).abs()),
          str(num(v.totTaxAmt).abs()),
          JSON.stringify({ items, totals, taxable: n(num(v.totTaxblAmt)), payment: word(v.pmtTyCd, 5) || '02' }),
        ],
      );
      found += a.rowCount ?? 0;
    }
    await note('fetched_at', began);
    return { found };
  } catch (e: any) {
    const error = String(e?.message ?? e).slice(0, 500);
    await note('error', error);
    return { found: 0, error };
  }
}

/** Tells KRA about one invoice a person accepted, with the supplier's own figures. */
export async function sendAcceptance(tx: Tx, s: any, auth: Auth, log: (e: any) => void): Promise<Step> {
  const p = (
    await tx.query(
      `SELECT * FROM etims_purchases WHERE environment = $1 AND status = 'queued' AND next_try <= now() ORDER BY number LIMIT 1`,
      [s.environment],
    )
  ).rows[0];
  if (!p) return 'done';
  let body: any = null;
  try {
    body = await acceptance(tx, s, p);
    check(await call(s.environment, '/insertTrnsPurchase', body, auth), p.attempts > 0);
    await tx.query(`UPDATE etims_purchases SET status = 'accepted', attempts = attempts + 1, error = NULL, request = $2 WHERE id = $1`, [
      p.id,
      JSON.stringify(body),
    ]);
    return 'more';
  } catch (e: any) {
    const refused = e instanceof Rejected;
    if (!refused) log(e);
    await tx.query(
      `UPDATE etims_purchases SET status = $2, attempts = attempts + 1, error = $3, request = coalesce($4, request), next_try = ${LATER} WHERE id = $1`,
      [p.id, refused ? 'rejected' : 'queued', String(e?.message ?? e).slice(0, 500), body && JSON.stringify(body)],
    );
    return refused ? 'more' : 'later';
  }
}
async function acceptance(tx: Tx, s: any, p: any) {
  const d = p.data,
    back = p.receipt_type === 'R';
  const first = back
    ? (
        await tx.query('SELECT o.number FROM documents c JOIN etims_purchases o ON o.document_id = c.source_id WHERE c.id = $1', [
          p.document_id,
        ])
      ).rows[0]?.number
    : null;
  return {
    tin: s.tin,
    bhfId: s.branch,
    invcNo: p.number,
    orgInvcNo: first ?? 0,
    spplrTin: p.supplier_pin,
    spplrBhfId: p.supplier_branch,
    spplrNm: clip(p.supplier, 60),
    spplrInvcNo: Number(p.invoice_no),
    regTyCd: 'M',
    pchsTyCd: 'N',
    rcptTyCd: back ? 'R' : 'P',
    pmtTyCd: d.payment,
    pchsSttsCd: '02',
    cfmDt: stamp(),
    pchsDt: p.sale_date.replace(/-/g, ''),
    wrhsDt: '',
    cnclReqDt: '',
    cnclDt: '',
    rfdDt: '',
    totItemCnt: d.items.length,
    ...Object.fromEntries(
      TYPES.flatMap((t) => [
        [`taxblAmt${t}`, d.totals[t].taxable],
        [`taxRt${t}`, d.totals[t].rate],
        [`taxAmt${t}`, d.totals[t].tax],
      ]),
    ),
    totTaxblAmt: d.taxable,
    totTaxAmt: Number(p.tax),
    totAmt: Number(p.total),
    remark: null,
    ...SENDER,
    itemList: d.items.map((i: any, k: number) => ({
      itemSeq: k + 1,
      itemCd: i.code,
      itemClsCd: i.cls,
      itemNm: i.name,
      bcd: i.barcode ?? '',
      spplrItemClsCd: i.cls,
      spplrItemCd: i.code,
      spplrItemNm: i.name,
      pkgUnitCd: i.packUnit,
      pkg: i.packs,
      qtyUnitCd: i.unit,
      qty: i.quantity,
      prc: i.price,
      splyAmt: i.supply,
      dcRt: i.discountRate,
      dcAmt: i.discount,
      taxblAmt: i.taxable,
      taxTyCd: i.taxType,
      taxAmt: i.tax,
      totAmt: i.total,
      itemExprDt: null,
    })),
  };
}
