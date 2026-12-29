import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, OwnerOnly, Zod, zId, zText } from '../common/http';
import { every } from '../common/jobs';
import { dec, Decimal, round2, str, sum } from '../common/money';
import { seal } from '../common/secrets';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { sendBalance, sendMovement, Step } from './goods';
import {
  alone,
  Auth,
  call,
  clip,
  isPin,
  keyOf,
  LATER,
  n,
  newCode,
  priced,
  product,
  RATE,
  register,
  Rejected,
  SENDER,
  session,
  stamp,
  TYPES,
  webHost,
} from './kra';
import { fetchPurchases, sendAcceptance } from './buying';
import { MOVE_NAMES, queueWhatIsMissing, tryUnsentAgain } from './queue';

const Connect = z.object({
  environment: z.enum(['sandbox', 'production']),
  tin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]\d{9}[A-Z]$/, 'A KRA PIN looks like P123456789A'),
  branch: z
    .string()
    .trim()
    .regex(/^\d{2}$/, 'Two digits, usually 00'),
  deviceSerial: zText(100),
});
const Options = z.object({
  isActive: z.boolean(),
  taxableIncludesVat: z.boolean(),
  // Left as they are when not sent.
  sendsStock: z.boolean().optional(),
  sendsPurchases: z.boolean().optional(),
  classes: z
    .array(
      z.object({
        accountId: zId,
        code: z
          .string()
          .trim()
          .regex(/^(\d{8,10})?$/, 'A KRA item class has 8 to 10 digits'),
      }),
    )
    .max(300),
});
/**
 * KRA eTIMS through the Online Sales Control Unit (OSCU), following specification v2.0.
 * Not yet certified: KRA must approve this software before a business may use it in production.
 */
@Injectable()
export class Etims implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('eTIMS');
  private timer?: NodeJS.Timeout;
  private readonly classes = new Map<string, { code: string; name: string }[]>();
  constructor(private readonly db: Db) {}
  onApplicationBootstrap() {
    this.timer = every(30, 'eTIMS', () => this.sendAll());
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async searchClasses(ctx: Ctx, q: string) {
    const { s, auth } = await session(this.db, ctx);
    if (!this.classes.has(s.environment)) {
      const r = await call(s.environment, '/selectItemClsList', { tin: s.tin, bhfId: s.branch, lastReqDt: '20180101000000' }, auth);
      if (r.resultCd !== '000') throw new BadGatewayException(`KRA: ${r.resultMsg}`);
      this.classes.set(
        s.environment,
        (r.data?.itemClsList ?? []).map((c: any) => ({ code: String(c.itemClsCd), name: String(c.itemClsNm) })),
      );
    }
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return this.classes
      .get(s.environment)!
      .filter((c) => /^\d{8,10}$/.test(c.code) && words.every((w) => c.name.toLowerCase().includes(w) || c.code.startsWith(w)))
      .slice(0, 40);
  }

  async sendAll() {
    for (const o of (await this.db.pool.query('SELECT * FROM etims_due()')).rows)
      await this.send({ userId: o.user_id, orgId: o.org_id, role: 'accountant' }).catch((e) => this.log.error(e?.message));
  }

  /**
   * Sends everything that is waiting for one business. Movements that sales do not depend on go first, so KRA knows the goods before it hears they were sold.
   * Then the invoices, the movements that belong to them, what is left of each product, and the purchases that were accepted.
   */
  async send(ctx: Ctx): Promise<void> {
    const log = (e: any) => e instanceof BadGatewayException || this.log.error(e?.stack ?? e);
    const all = async (work: (tx: Tx, s: any, auth: Auth) => Promise<Step>) => {
      for (let i = 0; i < 500; i++) {
        const step = await this.db.run(ctx, async (tx) => {
          // The lock lasts for the whole exchange, so no other server can send the same thing at the same time.
          if (!(await alone(tx, ctx))) return 'later' as const;
          const s = (await tx.query('SELECT * FROM etims_settings')).rows[0];
          return s ? work(tx, s, keyOf(s)) : ('done' as const);
        });
        if (step !== 'more') return step === 'done';
      }
      return true;
    };
    const movements = () => all((tx, s, auth) => sendMovement(tx, ctx, s, auth, log));
    // When KRA cannot be reached there is no point in trying the next kind.
    if (!(await movements())) return;
    await all((tx, s, auth) => this.sendInvoice(tx, ctx, s, auth, log));
    if (!(await movements())) return;
    if (!(await all((tx, s, auth) => sendBalance(tx, s, auth, log)))) return;
    if (!(await all((tx, s, auth) => sendAcceptance(tx, s, auth, log)))) return;
    await this.fetchDue(ctx);
  }
  private async fetchDue(ctx: Ctx) {
    const due = await this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT 1 FROM etims_settings e WHERE is_active AND sends_purchases AND NOT EXISTS (SELECT 1 FROM etims_fetches f WHERE f.environment = e.environment AND f.tried_at > now() - interval '2 hours')`,
          )
        ).rowCount,
    );
    if (due) await this.fetchNow(ctx);
  }
  fetchNow(ctx: Ctx): Promise<{ found: number; error?: string }> {
    return this.db.run(ctx, async (tx) => {
      const s = (await tx.query('SELECT * FROM etims_settings WHERE is_active AND sends_purchases')).rows[0];
      if (!s) throw new BadRequestException('Turn on purchases under Connections, KRA eTIMS, first.');
      if (!(await alone(tx, ctx))) return { found: 0, error: 'Hesabu is talking to KRA right now. Try again in a minute.' };
      return fetchPurchases(tx, ctx, s, keyOf(s));
    });
  }

  /** Lowest number first. It stops at the first problem, because KRA expects invoice numbers in order. */
  private async sendInvoice(tx: Tx, ctx: Ctx, s: any, auth: Auth, log: (e: any) => void): Promise<Step> {
    const q = (
      await tx.query(`SELECT * FROM etims_submissions WHERE environment = $1 AND status <> 'accepted' ORDER BY invoice_no LIMIT 1`, [
        s.environment,
      ])
    ).rows[0];
    if (!q || q.status === 'rejected' || new Date(q.next_try) > new Date()) return 'done';
    let body: any = null;
    try {
      body = await this.build(tx, ctx, s, auth, q);
      const r = await call(s.environment, '/saveTrnsSalesOsdc', body, auth);
      if (r.resultCd !== '000')
        throw /^(89\d|99[09])$/.test(r.resultCd) ? new Error(`KRA: ${r.resultMsg}`) : new Rejected(`KRA (${r.resultCd}): ${r.resultMsg}`);
      const d = r.data ?? {};
      if (!d.rcptSign) throw new Rejected('KRA accepted this but sent no signature. Check it on the eTIMS portal.');
      await tx.query(
        `UPDATE etims_submissions SET status='accepted', attempts=attempts+1, error=NULL, request=$2, receipt_no=$3, internal_data=$4, signature=$5, signed_at=$6, scu_id=$7, qr_url=$8 WHERE document_id=$1`,
        [
          q.document_id,
          JSON.stringify(body),
          String(d.curRcptNo ?? ''),
          String(d.intrlData ?? ''),
          String(d.rcptSign),
          String(d.sdcDateTime ?? ''),
          s.scu_id,
          `${webHost(s.environment)}/common/link/etims/receipt/indexEtimsReceiptData?Data=${encodeURIComponent(`${s.tin}${s.branch}${d.rcptSign}`)}`,
        ],
      );
      return 'more';
    } catch (e: any) {
      const rejected = e instanceof Rejected;
      if (!rejected) log(e);
      // No answer: try again with the same number, waiting longer each time, up to an hour.
      await tx.query(
        `UPDATE etims_submissions SET status=$2, attempts=attempts+1, error=$3, request=coalesce($4, request), next_try=${LATER} WHERE document_id=$1`,
        [q.document_id, rejected ? 'rejected' : 'queued', String(e?.message ?? e).slice(0, 500), body && JSON.stringify(body)],
      );
      return 'later';
    }
  }

  private async build(tx: any, ctx: Ctx, s: any, auth: any, q: any) {
    const d = (
      await tx.query(
        'SELECT d.*, c.name AS contact, c.tax_pin, c.phone, o.name AS org_name, o.address AS org_address FROM documents d JOIN contacts c ON c.id = d.contact_id JOIN organizations o ON o.id = d.org_id WHERE d.id = $1',
        [q.document_id],
      )
    ).rows[0];
    const rows = (
      await tx.query(
        `SELECT l.*, a.name AS account, a.etims_class, coalesce(t.etims_type, 'D') AS type, i.kind = 'stock' AS goods FROM document_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN items i ON i.id = l.item_id LEFT JOIN tax_rates t ON t.id = l.tax_rate_id WHERE l.document_id = $1 ORDER BY l.line_no`,
        [q.document_id],
      )
    ).rows;
    let original = 0;
    if (d.kind === 'credit_note') {
      const o = (await tx.query(`SELECT invoice_no FROM etims_submissions WHERE document_id = $1 AND status = 'accepted'`, [d.source_id]))
        .rows[0];
      if (!o) throw new Rejected('The original invoice has not been accepted by KRA yet.');
      original = o.invoice_no;
    }
    const items: any[] = [];
    for (const [i, l] of rows.entries()) {
      const gross = dec(l.base_net).plus(l.base_tax),
        qty = dec(l.quantity),
        price = round2(gross.div(qty)),
        // Goods keep their real quantity, because KRA counts them. Any cents that do not fit are shown as a discount.
        goods =
          s.sends_stock && l.goods && !round2(qty).isZero()
            ? { p: await product(tx, ctx, s, auth, l.item_id), a: priced(gross, qty) }
            : null;
      // KRA checks that price times quantity equals the total, and allows two decimals. Where that cannot work, the line is sent as one unit with the quantity in its name.
      const exact = qty.decimalPlaces() <= 2 && round2(price.times(qty)).equals(gross);
      const item = goods ? goods.p.code : await this.item(tx, ctx, s, auth, l);
      items.push({
        itemSeq: i + 1,
        itemCd: item,
        itemClsCd: goods ? goods.p.cls : l.etims_class,
        itemNm: clip(exact || goods ? l.description : `${l.description} (quantity ${qty.toString()})`, 200),
        bcd: null,
        pkgUnitCd: 'NT',
        pkg: goods ? n(goods.a.qty) : 1,
        qtyUnitCd: 'U',
        qty: goods ? n(goods.a.qty) : exact ? qty.toNumber() : 1,
        prc: n(goods ? goods.a.price : exact ? price : gross),
        splyAmt: n(goods ? goods.a.supply : gross),
        dcRt: goods ? n(goods.a.rate) : 0,
        dcAmt: goods ? n(goods.a.discount) : 0,
        isrccCd: null,
        isrccNm: null,
        isrcRt: null,
        isrcAmt: null,
        taxTyCd: l.type,
        taxblAmt: n(s.taxable_includes_vat ? gross : dec(l.base_net)),
        taxAmt: n(dec(l.base_tax)),
        totAmt: n(gross),
      });
    }
    const add = (k: string, type?: string) => sum(items.filter((x) => !type || x.taxTyCd === type).map((x: any) => x[k]));
    const now = stamp();
    const pin = isPin(d.tax_pin) ? d.tax_pin.toUpperCase() : null;
    return {
      tin: s.tin,
      bhfId: s.branch,
      trdInvcNo: d.number,
      invcNo: q.invoice_no,
      orgInvcNo: original,
      custTin: pin,
      custNm: clip(d.contact, 60),
      salesTyCd: 'N',
      rcptTyCd: d.kind === 'credit_note' ? 'R' : 'S',
      pmtTyCd: '02',
      salesSttsCd: '02',
      cfmDt: now,
      salesDt: d.issue_date.replace(/-/g, ''),
      stockRlsDt: null,
      cnclReqDt: null,
      cnclDt: null,
      rfdDt: d.kind === 'credit_note' ? now : null,
      rfdRsnCd: d.kind === 'credit_note' ? '06' : null,
      totItemCnt: items.length,
      ...Object.fromEntries(
        TYPES.flatMap((t) => [
          [`taxblAmt${t}`, n(add('taxblAmt', t))],
          [`taxRt${t}`, RATE[t]],
          [`taxAmt${t}`, n(add('taxAmt', t))],
        ]),
      ),
      totTaxblAmt: n(add('taxblAmt')),
      totTaxAmt: n(add('taxAmt')),
      totAmt: n(add('totAmt')),
      prchrAcptcYn: 'N',
      remark: null,
      ...SENDER,
      receipt: {
        custTin: pin,
        custMblNo: null,
        rcptPbctDt: now,
        trdeNm: clip(d.org_name, 20),
        adrs: clip(d.org_address ?? '', 200) || null,
        topMsg: null,
        btmMsg: null,
        prchrAcptcYn: 'N',
      },
      itemList: items,
    };
  }

  private async item(tx: any, ctx: Ctx, s: any, auth: any, l: any): Promise<string> {
    let it = (
      await tx.query('SELECT * FROM etims_items WHERE environment = $1 AND account_id = $2 AND tax_type = $3', [
        s.environment,
        l.account_id,
        l.type,
      ])
    ).rows[0];
    if (it?.registered && it.class_code === l.etims_class) return it.item_code;
    const code = it?.item_code ?? (await newCode(tx, ctx, s.environment, false));
    // The code is kept before asking, so if KRA does not answer, the next try uses the same one.
    await tx.query(
      `INSERT INTO etims_items (org_id, environment, account_id, tax_type, class_code, item_code) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (org_id, environment, account_id, tax_type) DO UPDATE SET class_code = $5, registered = false`,
      [ctx.orgId, s.environment, l.account_id, l.type, l.etims_class, code],
    );
    await register(s, auth, { code, cls: l.etims_class, goods: false, name: l.account, taxType: l.type });
    await tx.query('UPDATE etims_items SET registered = true WHERE environment = $1 AND account_id = $2 AND tax_type = $3', [
      s.environment,
      l.account_id,
      l.type,
    ]);
    return code;
  }
}

@Needs('sales')
@Controller('etims')
export class EtimsController {
  constructor(
    private readonly db: Db,
    private readonly etims: Etims,
  ) {}

  @Get('settings')
  settings(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => ({
      settings:
        (
          await tx.query(
            'SELECT environment, tin, branch, device_serial, scu_id, taxable_includes_vat, is_active, sends_stock, sends_purchases FROM etims_settings',
          )
        ).rows[0] ?? null,
      accounts: (await tx.query(`SELECT id, code, name, etims_class FROM accounts WHERE type = 'income' AND is_active ORDER BY code`)).rows,
      problems: (
        await tx.query(
          `SELECT q.document_id, d.number, d.kind, q.status, q.error, q.attempts FROM etims_submissions q JOIN documents d ON d.id = q.document_id WHERE q.status <> 'accepted' ORDER BY q.invoice_no LIMIT 50`,
        )
      ).rows,
      stock: (
        await tx.query(
          `SELECT q.id::text AS id, q.type, q.happened_on, q.note, q.status, q.error, q.document_id, d.kind, d.number,
                  (SELECT string_agg(i.name, ', ' ORDER BY i.name) FROM (SELECT i.name FROM etims_stock_lines l JOIN items i ON i.id = l.item_id WHERE l.record_id = q.id ORDER BY i.name LIMIT 4) i) AS goods
           FROM etims_stock q JOIN etims_settings s ON s.environment = q.environment LEFT JOIN documents d ON d.id = q.document_id
           WHERE q.status IN ('queued','rejected') ORDER BY q.status DESC, q.id LIMIT 50`,
        )
      ).rows.map((r) => ({ ...r, what: MOVE_NAMES[r.type] })),
      stockWaiting: (await tx.query(`SELECT count(*)::int AS n FROM etims_stock WHERE status IN ('queued','rejected')`)).rows[0].n,
      balances: (
        await tx.query(
          `SELECT i.name, p.error FROM etims_products p JOIN etims_settings s ON s.environment = p.environment JOIN items i ON i.id = p.item_id WHERE p.error IS NOT NULL ORDER BY i.name LIMIT 20`,
        )
      ).rows,
    }));
  }

  /** Activates the device. KRA hands out its key only at this moment, so it is stored straight away. */
  @OwnerOnly()
  @Post('connect')
  async connect(@Org() ctx: Ctx, @Body(new Zod(Connect)) b: z.infer<typeof Connect>) {
    seal('check'); // make sure the key can be stored before asking for it
    await this.db.run(ctx, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM etims_submissions WHERE status <> 'accepted'`)).rowCount)
        throw new BadRequestException('Some invoices are still waiting for KRA. Finish those before changing the device.');
      if (
        (
          await tx.query(
            `SELECT 1 FROM etims_stock WHERE status IN ('queued','rejected') UNION ALL SELECT 1 FROM etims_purchases WHERE status IN ('queued','rejected')`,
          )
        ).rowCount
      )
        throw new BadRequestException('Some stock or purchases are still waiting for KRA. Finish those before changing the device.');
    });
    const r = await call(b.environment, '/selectInitOsdcInfo', { tin: b.tin, bhfId: b.branch, dvcSrlNo: b.deviceSerial });
    const info = r.data?.info ?? r.data;
    if (r.resultCd !== '000' || !info?.cmcKey)
      throw new BadRequestException(`KRA did not activate this device (${r.resultCd}): ${r.resultMsg}`);
    return this.db.run(ctx, async (tx) => {
      const old = (await tx.query('SELECT environment, tin, branch FROM etims_settings')).rows[0];
      if (old && old.environment === b.environment && (old.tin !== b.tin || old.branch !== b.branch)) {
        // Another PIN or branch knows none of these products or their stock, so they are sent again from the start.
        await tx.query('UPDATE etims_items SET registered = false WHERE environment = $1', [b.environment]);
        await tx.query('UPDATE etims_products SET registered = false, balance = NULL WHERE environment = $1', [b.environment]);
        await tx.query(`UPDATE etims_stock SET status = 'left_out' WHERE environment = $1`, [b.environment]);
        await tx.query('UPDATE etims_fetches SET fetched_at = NULL WHERE environment = $1', [b.environment]);
      }
      await tx.query(
        `INSERT INTO etims_settings (org_id, environment, tin, branch, device_serial, cmc_key, scu_id, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (org_id) DO UPDATE SET environment=$2, tin=$3, branch=$4, device_serial=$5, cmc_key=$6, scu_id=$7, updated_by=$8, is_active=false`,
        [
          ctx.orgId,
          b.environment,
          b.tin,
          b.branch,
          b.deviceSerial,
          seal(String(info.cmcKey)),
          info.sdcId ?? info.sdicId ?? null,
          ctx.userId,
        ],
      );
      await audit(tx, ctx, 'connected', 'eTIMS', null, { number: b.environment });
      return { ok: true };
    });
  }
  @OwnerOnly()
  @Put('settings')
  save(@Org() ctx: Ctx, @Body(new Zod(Options)) b: z.infer<typeof Options>) {
    return this.db.run(ctx, async (tx) => {
      for (const c of b.classes)
        await tx.query(`UPDATE accounts SET etims_class = $2 WHERE id = $1 AND type = 'income'`, [c.accountId, c.code || null]);
      const r = await tx.query(
        'UPDATE etims_settings SET is_active = $1, taxable_includes_vat = $2, updated_by = $3, sends_stock = coalesce($4, sends_stock), sends_purchases = coalesce($5, sends_purchases) RETURNING environment, sends_stock',
        [b.isActive, b.taxableIncludesVat, ctx.userId, b.sendsStock ?? null, b.sendsPurchases ?? null],
      );
      if (!r.rowCount) throw new BadRequestException('Connect a device first.');
      await tryUnsentAgain(tx);
      if (b.isActive && r.rows[0].sends_stock) await queueWhatIsMissing(tx, ctx, r.rows[0].environment);
      await audit(tx, ctx, b.isActive ? 'turned on' : 'turned off', 'eTIMS', null);
      return { ok: true };
    });
  }
  @OwnerOnly()
  @Get('classes')
  search(@Org() ctx: Ctx, @Query(new Zod(z.object({ q: zText(100) }))) q: { q: string }) {
    return this.etims.searchClasses(ctx, q.q);
  }

  /** Movements KRA refused: send one again once the reason is dealt with, or leave it out. */
  @OwnerOnly()
  @HttpCode(200)
  @Post('stock/:id/:what')
  async stock(
    @Org() ctx: Ctx,
    @Param('id', new Zod(z.string().regex(/^\d{1,18}$/))) id: string,
    @Param('what', new Zod(z.enum(['retry', 'leave-out']))) what: 'retry' | 'leave-out',
  ) {
    await this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        what === 'retry'
          ? `UPDATE etims_stock SET status = 'queued', next_try = now() WHERE id = $1 AND status IN ('queued','rejected')`
          : `UPDATE etims_stock SET status = 'left_out' WHERE id = $1 AND status = 'rejected'`,
        [id],
      );
      if (!r.rowCount) throw new NotFoundException('Nothing to send.');
      if (what === 'leave-out') await audit(tx, ctx, 'left out of eTIMS', 'stock', null, { number: `movement ${id}` });
    });
    await this.etims.send(ctx);
    return this.db.run(ctx, async (tx) => (await tx.query('SELECT status, error FROM etims_stock WHERE id = $1', [id])).rows[0]);
  }

  @HttpCode(200)
  @Post('documents/:id/retry')
  async retry(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        `UPDATE etims_submissions SET status = 'queued', next_try = now() WHERE document_id = $1 AND status <> 'accepted'`,
        [id],
      );
      if (!r.rowCount) throw new NotFoundException('Nothing to send.');
    });
    await this.etims.send(ctx);
    return this.db.run(
      ctx,
      async (tx) => (await tx.query('SELECT status, error FROM etims_submissions WHERE document_id = $1', [id])).rows[0],
    );
  }
}
