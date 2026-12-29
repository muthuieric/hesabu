import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, zDate, zId, zMoney, zName, Zod, zOptional, zPercent } from '../common/http';
import { every, todayHere } from '../common/jobs';
import { dec, Decimal, round2, str, sum } from '../common/money';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { Ledger, Line } from '../ledger/ledger';

const Asset = z
  .object({
    name: zName(120),
    serial: zOptional(80),
    assetAccountId: zId,
    depreciationAccountId: zId,
    expenseAccountId: zId,
    locationId: zId.nullish(),
    boughtOn: zDate,
    cost: zMoney.refine((v) => Number(v) > 0, 'Must be more than zero'),
    residual: zMoney.default('0'),
    method: z.enum(['straight', 'reducing', 'none']),
    months: z.number().int().min(1).max(1200).nullish(),
    percent: zPercent.nullish(),
    starts: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12'),
    opening: zMoney.default('0'),
    /** Where the cost comes from, when the books do not have it yet: a bank account, or Opening Balances. */
    paidFromId: zId.nullish(),
  })
  .refine((a) => a.method !== 'straight' || a.months, 'Enter how many months it will last')
  .refine((a) => a.method !== 'reducing' || Number(a.percent) > 0, 'Enter the percentage a year')
  .refine(
    (a) => dec(a.residual).plus(a.opening).lessThanOrEqualTo(a.cost),
    'Its value at the end and what was already written off cannot be more than it cost',
  );
type AssetInput = z.infer<typeof Asset>;
const Sell = z.object({ date: zDate, amount: zMoney, accountId: zId.nullish() });

const month = (d: string, n: number) => {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
const monthEnd = (first: string) => {
  const [y, m] = first.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** The last month that has fully passed. */
export const lastMonth = (today: string) => month(today, -1);

/** One month's charge. Straight line spreads the cost evenly. Reducing balance takes a yearly percentage of what is left, a twelfth each month. */
export function charge(a: {
  cost: string;
  residual: string;
  opening: string;
  depreciated: string;
  method: string;
  months: number | null;
  percent: string | null;
}) {
  const left = dec(a.cost).minus(a.residual).minus(a.opening).minus(a.depreciated);
  if (!left.greaterThan(0) || a.method === 'none') return dec(0);
  const usual =
    a.method === 'straight'
      ? round2(dec(a.cost).minus(a.residual).div(a.months!))
      : round2(dec(a.cost).minus(a.opening).minus(a.depreciated).times(a.percent!).div(1200));
  return Decimal.min(left, Decimal.max(usual, '0.01'));
}

@Injectable()
export class Assets implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly db: Db,
    private readonly ledger: Ledger,
  ) {}
  onApplicationBootstrap() {
    this.timer = every(6 * 3600, 'Depreciation', () => this.runAll(todayHere()));
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async runAll(today: string) {
    const through = lastMonth(today);
    for (const o of (await this.db.pool.query('SELECT * FROM assets_due($1)', [through])).rows) {
      const ctx: Ctx = { userId: o.user_id, orgId: o.org_id, role: 'accountant' };
      await this.db.run(ctx, (tx) => this.depreciate(tx, ctx, through));
    }
  }

  /** Posts every month not posted yet, one entry a month for the whole business. If those books are closed, the entry goes on the first open day. */
  async depreciate(tx: Tx, ctx: Ctx, through: string, only?: string) {
    const list = (
      await tx.query(
        `SELECT * FROM assets WHERE status = 'active' AND method <> 'none' AND starts <= $1 AND coalesce(done_through, '-infinity') < $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY id FOR UPDATE`,
        [through, only ?? null],
      )
    ).rows;
    if (!list.length) return 0;
    const lock = (await tx.query('SELECT lock_date FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].lock_date as string | null;
    const from = (a: any) => (a.done_through ? month(a.done_through, 1) : (a.starts as string));
    let made = 0;
    for (let m = list.map(from).sort()[0]; m <= through; m = month(m, 1)) {
      const now = list.filter((a) => from(a) <= m).map((a) => ({ a, amount: charge(a) }));
      const due = now.filter((x) => x.amount.greaterThan(0));
      if (due.length) {
        const end = monthEnd(m),
          date = lock && end <= lock ? new Date(Date.parse(`${lock}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : end;
        const lines: Line[] = due.flatMap(({ a, amount }) => [
          { accountId: a.expense_account_id, debit: amount, description: `${a.number} ${a.name}`, locationId: a.location_id },
          { accountId: a.depreciation_account_id, credit: amount, description: `${a.number} ${a.name}`, locationId: a.location_id },
        ]);
        const entryId = await this.ledger.post(tx, ctx, { date, memo: `Depreciation for ${m.slice(0, 7)}`, sourceType: 'asset', lines });
        for (const { a, amount } of due) {
          await tx.query('INSERT INTO asset_depreciation (org_id, asset_id, month, amount, entry_id) VALUES ($1,$2,$3,$4,$5)', [
            ctx.orgId,
            a.id,
            m,
            str(amount),
            entryId,
          ]);
          a.depreciated = str(dec(a.depreciated).plus(amount));
        }
        made++;
      }
      for (const { a } of now) a.done_through = m;
    }
    for (const a of list)
      await tx.query('UPDATE assets SET depreciated = $2, done_through = $3 WHERE id = $1', [a.id, a.depreciated, a.done_through]);
    return made;
  }

  async check(tx: Tx, b: AssetInput) {
    await this.ledger.checkAccounts(
      tx,
      [...new Set([b.assetAccountId, b.depreciationAccountId])],
      (a) => a.type === 'asset' && a.subtype === 'fixed' && !a.system_key,
      'Choose fixed asset accounts for the cost and for its depreciation.',
    );
    await this.ledger.checkAccounts(tx, [b.expenseAccountId], (a) => a.type === 'expense' && !a.system_key, 'Choose an expense account.');
    if (b.locationId && !(await tx.query('SELECT 1 FROM locations WHERE id = $1', [b.locationId])).rowCount)
      throw new BadRequestException('Choose a branch.');
  }
  values = (b: AssetInput) => [
    b.name,
    b.serial,
    b.assetAccountId,
    b.depreciationAccountId,
    b.expenseAccountId,
    b.locationId ?? null,
    b.boughtOn,
    b.cost,
    b.residual,
    b.method,
    b.method === 'straight' ? b.months : null,
    b.method === 'reducing' ? b.percent : null,
    `${b.starts}-01`,
    b.opening,
  ];
  async add(tx: Tx, ctx: Ctx, b: AssetInput) {
    await this.check(tx, b);
    const number = `FA-${String(await nextNumber(tx, ctx.orgId, 'asset')).padStart(4, '0')}`;
    const {
      rows: [{ id }],
    } = await tx.query('SELECT gen_random_uuid() AS id');
    let entryId: string | null = null;
    if (b.paidFromId) {
      await this.ledger.checkAccounts(
        tx,
        [b.paidFromId],
        (a) => a.subtype === 'bank' || (!a.system_key && ['equity', 'liability'].includes(a.type)),
        'Choose what paid for it: a bank account, a loan, or Opening Balances.',
      );
      entryId = await this.ledger.post(tx, ctx, {
        date: b.boughtOn,
        memo: `Asset ${number}, ${b.name}`,
        sourceType: 'asset',
        sourceId: id,
        lines: [
          { accountId: b.assetAccountId, debit: dec(b.cost) },
          { accountId: b.depreciationAccountId, credit: dec(b.opening) },
          { accountId: b.paidFromId, credit: dec(b.cost).minus(b.opening) },
        ].map((l) => ({ ...l, locationId: b.locationId })),
      });
    }
    await tx.query(
      `INSERT INTO assets (id, org_id, number, entry_id, created_by, name, serial, asset_account_id, depreciation_account_id, expense_account_id, location_id, bought_on, cost, residual, method, months, percent, starts, opening)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [id, ctx.orgId, number, entryId, ctx.userId, ...this.values(b)],
    );
    await audit(tx, ctx, 'added', 'asset', id, { number: `${number} ${b.name}` });
    return { id, number };
  }
  async lock(tx: Tx, id: string) {
    const a = (await tx.query('SELECT * FROM assets WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!a) throw new NotFoundException('Asset not found.');
    return a;
  }

  /** Sold, lost or thrown away. The difference between what it fetched and what it was still worth is a gain or a loss. */
  async sell(tx: Tx, ctx: Ctx, id: string, b: z.infer<typeof Sell>) {
    let a = await this.lock(tx, id);
    if (a.status !== 'active') throw new ConflictException('This was already sold.');
    if (b.date < a.bought_on) throw new BadRequestException('The date is before it was bought.');
    await this.depreciate(tx, ctx, lastMonth(b.date), id);
    a = await this.lock(tx, id);
    if (a.done_through && month(a.done_through, 1) > b.date)
      throw new BadRequestException(`Depreciation is already posted up to ${a.done_through.slice(0, 7)}. Use a later date.`);
    const got = dec(b.amount);
    if (got.greaterThan(0)) {
      if (!b.accountId) throw new BadRequestException('Choose where the money went.');
      await this.ledger.checkAccounts(tx, [b.accountId], (x) => x.subtype === 'bank', 'Choose a bank, M-Pesa or cash account.');
    }
    const written = dec(a.opening).plus(a.depreciated),
      gain = got.minus(dec(a.cost).minus(written));
    const entryId = await this.ledger.post(tx, ctx, {
      date: b.date,
      memo: `Sale of asset ${a.number}, ${a.name}`,
      sourceType: 'asset',
      sourceId: id,
      lines: [
        ...(got.isZero() ? [] : [{ accountId: b.accountId!, debit: got }]),
        { accountId: a.depreciation_account_id, debit: written },
        { accountId: await this.ledger.systemAccount(tx, 'asset_gain'), [gain.isNegative() ? 'debit' : 'credit']: gain.abs() },
        { accountId: a.asset_account_id, credit: dec(a.cost) },
      ].map((l) => ({ ...l, locationId: a.location_id })),
    });
    await tx.query(`UPDATE assets SET status = 'sold', sold_on = $2, sold_for = $3, sold_entry_id = $4 WHERE id = $1`, [
      id,
      b.date,
      b.amount,
      entryId,
    ]);
    await audit(tx, ctx, 'sold', 'asset', id, { number: `${a.number} ${a.name}` });
    return { id, gain: str(gain) };
  }
  async unsell(tx: Tx, ctx: Ctx, id: string) {
    const a = await this.lock(tx, id);
    if (a.status !== 'sold') throw new ConflictException('This was not sold.');
    await this.ledger.reverse(tx, ctx, a.sold_entry_id, a.sold_on);
    await tx.query(`UPDATE assets SET status = 'active', sold_on = NULL, sold_for = NULL, sold_entry_id = NULL WHERE id = $1`, [id]);
    await audit(tx, ctx, 'undid the sale of', 'asset', id, { number: `${a.number} ${a.name}` });
    return { id };
  }
}

@Needs('accounting')
@Controller('assets')
export class AssetsController {
  constructor(
    private readonly db: Db,
    private readonly assets: Assets,
  ) {}
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const rows = (
        await tx.query(
          `SELECT a.*, l.name AS location, x.name AS account, (a.cost - a.opening - a.depreciated)::numeric(18,2) AS worth FROM assets a JOIN accounts x ON x.id = a.asset_account_id LEFT JOIN locations l ON l.id = a.location_id
           ORDER BY a.status, a.number`,
        )
      ).rows.map((a) => ({ ...a, next: a.status === 'active' ? str(charge(a)) : '0.00' }));
      const own = rows.filter((a) => a.status === 'active');
      return { rows, cost: str(sum(own.map((a) => a.cost))), worth: str(sum(own.map((a) => a.worth))) };
    });
  }
  @Get(':id')
  one(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const a = (await tx.query('SELECT * FROM assets WHERE id = $1', [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found.');
      const months = (
        await tx.query('SELECT month, amount, entry_id FROM asset_depreciation WHERE asset_id = $1 ORDER BY month DESC LIMIT 240', [id])
      ).rows;
      return { ...a, months };
    });
  }
  @Post()
  add(@Org() ctx: Ctx, @Body(new Zod(Asset as z.ZodType<AssetInput>)) b: AssetInput) {
    return this.db.run(ctx, (tx) => this.assets.add(tx, ctx, b));
  }
  /** The name can always change. The figures are fixed once depreciation or an entry depends on them. */
  @Put(':id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Asset as z.ZodType<AssetInput>)) b: AssetInput) {
    return this.db.run(ctx, async (tx) => {
      const a = await this.assets.lock(tx, id);
      if (a.done_through || a.entry_id || a.status !== 'active')
        await tx.query('UPDATE assets SET name = $2, serial = $3 WHERE id = $1', [id, b.name, b.serial]);
      else {
        await this.assets.check(tx, b);
        await tx.query(
          `UPDATE assets SET name=$2, serial=$3, asset_account_id=$4, depreciation_account_id=$5, expense_account_id=$6, location_id=$7, bought_on=$8, cost=$9, residual=$10, method=$11, months=$12, percent=$13, starts=$14, opening=$15 WHERE id=$1`,
          [id, ...this.assets.values(b)],
        );
      }
      await audit(tx, ctx, 'updated', 'asset', id, { number: a.number });
      return { id };
    });
  }
  /** Posts what is due up to the end of last month. The server also does this by itself. */
  @HttpCode(200)
  @Post('depreciate')
  depreciate(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => ({ months: await this.assets.depreciate(tx, ctx, lastMonth(todayHere())) }));
  }
  @HttpCode(200)
  @Post(':id/sell')
  sell(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Sell)) b: z.infer<typeof Sell>) {
    return this.db.run(ctx, (tx) => this.assets.sell(tx, ctx, id, b));
  }
  @HttpCode(200)
  @Post(':id/unsell')
  unsell(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, (tx) => this.assets.unsell(tx, ctx, id));
  }
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const a = await this.assets.lock(tx, id);
      if (a.depreciated !== '0.00' || a.entry_id || a.sold_entry_id || a.status !== 'active')
        throw new ConflictException('This is in the books, so it cannot be deleted. Record it as sold for nothing instead.');
      await tx.query('DELETE FROM assets WHERE id = $1', [id]);
      await audit(tx, ctx, 'deleted', 'asset', id, { number: `${a.number} ${a.name}` });
    });
  }
}
