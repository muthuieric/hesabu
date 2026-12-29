import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { dec, Decimal, round2, str } from '../common/money';
import { open } from '../common/secrets';
import { Ctx, Db, nextNumber, Tx } from '../db/db.service';

export interface Auth {
  tin: string;
  branch: string;
  key: string;
}
export interface Answer {
  resultCd: string;
  resultMsg: string;
  data: any;
}
/** KRA read it and said no. Sending the same thing again will not help until a person changes something. */
export class Rejected extends Error {}

export const TYPES = ['A', 'B', 'C', 'D', 'E'] as const;
export const RATE: Record<string, number> = { A: 0, B: 16, C: 0, D: 0, E: 8 };
export const SENDER = { regrId: 'hesabu', regrNm: 'Hesabu', modrId: 'hesabu', modrNm: 'Hesabu' };
export const n = (d: Decimal) => Number(str(d)); // KRA wants JSON numbers. Everything is already rounded to cents by now.
export const clip = (s: string, max: number) => s.slice(0, max);
export const isPin = (s: string | null | undefined) => /^[A-Z]\d{9}[A-Z]$/i.test(s ?? '');
/** A moment in Nairobi, as KRA writes it: 20261229113000. */
export const stamp = (at = new Date()) => new Date(at.getTime() + 3 * 3_600_000).toISOString().replace(/\D/g, '').slice(0, 14);

const apiHost = (e: string) =>
  process.env.ETIMS_BASE_URL ??
  (e === 'production' ? 'https://etims-api.kra.go.ke/etims-api' : 'https://etims-api-sbx.kra.go.ke/etims-api');
export const webHost = (e: string) => (e === 'production' ? 'https://etims.kra.go.ke' : 'https://etims-sbx.kra.go.ke');

export async function call(environment: string, path: string, body: object, auth?: Auth): Promise<Answer> {
  const r = await fetch(`${apiHost(environment)}${path}`, {
    method: 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', ...(auth ? { tin: auth.tin, bhfId: auth.branch, cmcKey: auth.key } : {}) },
  }).catch(() => null);
  const b: any = await r?.json().catch(() => null);
  if (!b || typeof b.resultCd !== 'string')
    throw new BadGatewayException(r ? `KRA gave an unexpected answer (${r.status}).` : 'KRA cannot be reached.');
  return b;
}
export const keyOf = (s: any): Auth => ({ tin: s.tin, branch: s.branch, key: open(s.cmc_key) });

export async function session(db: Db, ctx: Ctx) {
  const s = await db.run(ctx, async (tx) => (await tx.query('SELECT * FROM etims_settings')).rows[0]);
  if (!s) throw new BadRequestException('Connect eTIMS in Settings first.');
  return { s, auth: keyOf(s) };
}

/** One exchange with KRA at a time for each business, also when several servers run. Returns undefined when another one is busy. */
export async function alone(tx: Tx, ctx: Ctx) {
  return (await tx.query('SELECT pg_try_advisory_xact_lock(7203303, hashtext($1)) AS ok', [ctx.orgId])).rows[0].ok as boolean;
}
/** Seconds until the next try, longer each time and never more than an hour. */
export const LATER = 'now() + make_interval(secs => least(3600, 30 * power(2, least(attempts, 10)))::int)';

/** Reads KRA's answer to stock and purchases. `before` means it was sent before without an answer, so "I already have this" is good news. */
export function check(r: Answer, before = false) {
  if (r.resultCd === '000' || (before && r.resultCd === '994')) return;
  // 8xx, 90x and 99x are about the connection, the device or KRA itself, not about what was sent.
  if (/^(8\d\d|90\d|99[09])$/.test(r.resultCd)) throw new BadGatewayException(`KRA (${r.resultCd}): ${r.resultMsg}`);
  throw new Rejected(`KRA (${r.resultCd}): ${r.resultMsg}`);
}

/**
 * KRA checks that price times quantity equals the amount, with two decimals each, and that is often impossible.
 * So the price is rounded up and the few cents too many are given back as a discount. The quantity and the total stay true.
 */
export function priced(gross: Decimal, quantity: Decimal) {
  const qty = round2(quantity),
    price = gross.div(qty).toDecimalPlaces(2, Decimal.ROUND_UP),
    supply = round2(price.times(qty)),
    discount = supply.minus(gross);
  return { qty, price, supply, discount, rate: supply.isZero() ? dec(0) : round2(discount.div(supply).times(100)) };
}

/** What KRA is told when a new thing you sell is registered. */
export async function register(
  s: any,
  auth: Auth,
  i: { code: string; cls: string; goods: boolean; name: string; taxType: string; price?: Decimal; barcode?: string | null },
) {
  const price = n(round2(i.price ?? dec(0)));
  const r = await call(
    s.environment,
    '/saveItem',
    {
      tin: s.tin,
      bhfId: s.branch,
      itemCd: i.code,
      itemClsCd: i.cls,
      itemTyCd: i.goods ? '2' : '3',
      itemNm: clip(i.name, 200),
      itemStdNm: null,
      orgnNatCd: 'KE',
      pkgUnitCd: 'NT',
      qtyUnitCd: 'U',
      taxTyCd: i.taxType,
      btchNo: null,
      bcd: i.barcode ? clip(i.barcode, 20) : null,
      dftPrc: price,
      grpPrcL1: price,
      grpPrcL2: price,
      grpPrcL3: price,
      grpPrcL4: price,
      grpPrcL5: null,
      addInfo: null,
      sftyQty: null,
      isrcAplcbYn: 'N',
      useYn: 'Y',
      ...SENDER,
    },
    auth,
  );
  if (r.resultCd !== '000' && r.resultCd !== '994') {
    if (/^(8\d\d|90\d|99[09])$/.test(r.resultCd)) throw new BadGatewayException(`KRA (${r.resultCd}): ${r.resultMsg}`);
    throw new Rejected(`KRA did not accept the item "${i.name}" (${r.resultCd}): ${r.resultMsg}`);
  }
}
/** Code layout from the specification: country, item type (2 = goods, 3 = service), package unit, quantity unit, then a counter. */
export const newCode = async (tx: Tx, ctx: Ctx, environment: string, goods: boolean) =>
  `KE${goods ? 2 : 3}NTXU${String(await nextNumber(tx, ctx.orgId, `etims_item_${environment}`)).padStart(7, '0')}`;

/** The code of one product at KRA. Registers it first, and again when its name, class or VAT has changed. */
export async function product(
  tx: Tx,
  ctx: Ctx,
  s: any,
  auth: Auth,
  itemId: string,
): Promise<{ code: string; cls: string; taxType: string; name: string }> {
  const i = (
    await tx.query(
      `SELECT i.name, i.sale_price, i.barcode, coalesce(i.etims_class, a.etims_class) AS cls, CASE WHEN i.tax_rate_id IS NULL THEN 'D' ELSE t.etims_type END AS tax_type, t.name AS rate,
              p.item_code, p.registered AND p.class_code = coalesce(i.etims_class, a.etims_class) AND p.tax_type = CASE WHEN i.tax_rate_id IS NULL THEN 'D' ELSE t.etims_type END AND p.name = i.name AS known
       FROM items i JOIN accounts a ON a.id = i.income_account_id LEFT JOIN tax_rates t ON t.id = i.tax_rate_id
       LEFT JOIN etims_products p ON p.item_id = i.id AND p.environment = $2 WHERE i.id = $1`,
      [itemId, s.environment],
    )
  ).rows[0];
  if (!i.cls) throw new Rejected(`Give "${i.name}" a KRA item class. Edit the product, or set one for its income account.`);
  if (!i.tax_type) throw new Rejected(`"${i.rate}", the VAT of "${i.name}", has no matching KRA tax type.`);
  const got = { cls: i.cls as string, taxType: i.tax_type as string, name: i.name as string };
  if (i.known) return { ...got, code: i.item_code };
  const code = i.item_code ?? (await newCode(tx, ctx, s.environment, true));
  // The code is kept before asking, so if KRA does not answer, the next try uses the same one.
  await tx.query(
    `INSERT INTO etims_products (org_id, environment, item_id, item_code, class_code, tax_type, name) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (org_id, environment, item_id) DO UPDATE SET class_code = $5, tax_type = $6, name = $7, registered = false`,
    [ctx.orgId, s.environment, itemId, code, i.cls, i.tax_type, i.name],
  );
  await register(s, auth, {
    code,
    cls: i.cls,
    goods: true,
    name: i.name,
    taxType: i.tax_type,
    price: dec(i.sale_price),
    barcode: i.barcode,
  });
  await tx.query('UPDATE etims_products SET registered = true WHERE environment = $1 AND item_id = $2', [s.environment, itemId]);
  return { ...got, code };
}
