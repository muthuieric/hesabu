import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, Zod, zDate, zId, zMoney, zOptional, zText, zVoid } from '../common/http';
import { dec, splitInclusive, str } from '../common/money';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { release } from '../etims/accept';
import { pastChoice } from './history';
import { Ledger } from '../ledger/ledger';

const Input = z.object({
  date: zDate,
  payee: zText(160),
  description: zOptional(300),
  reference: zOptional(100),
  paidFromId: zId,
  accountId: zId,
  taxRateId: zId.nullable(),
  projectId: zId.nullish(),
  locationId: zId.nullish(),
  fileIds: z.array(zId).max(5).default([]),
  etimsNo: zOptional(60),
  supplierPin: zOptional(20),
  total: zMoney.refine((a) => Number(a) > 0, 'Must be more than zero'),
});
export type ExpenseInput = Omit<z.infer<typeof Input>, 'etimsNo' | 'supplierPin'> & {
  etimsNo?: string | null;
  supplierPin?: string | null;
};

/** Money spent on the spot, with no bill to pay later. */
@Injectable()
export class Expenses {
  constructor(private readonly ledger: Ledger) {}

  async create(tx: Tx, ctx: Ctx, b: ExpenseInput) {
    await this.ledger.checkAccounts(
      tx,
      [b.paidFromId],
      (a) => a.subtype === 'bank',
      'Choose the bank, M-Pesa or cash account you paid from.',
    );
    await this.ledger.checkAccounts(
      tx,
      [b.accountId],
      (a) => !a.system_key && (a.type === 'expense' || (a.type === 'asset' && a.subtype !== 'bank')),
      'Choose an active expense or asset account.',
    );
    if (b.projectId && !(await tx.query('SELECT 1 FROM projects WHERE id = $1 AND is_active', [b.projectId])).rowCount)
      throw new BadRequestException('Choose an active project.');
    if (b.locationId && !(await tx.query('SELECT 1 FROM locations WHERE id = $1 AND is_active', [b.locationId])).rowCount)
      throw new BadRequestException('Choose an active branch.');
    let rate = '0';
    if (b.taxRateId) {
      const r = (await tx.query('SELECT rate FROM tax_rates WHERE id = $1', [b.taxRateId])).rows[0];
      if (!r) throw new BadRequestException('Choose a valid tax rate.');
      rate = r.rate;
    }
    const { net, tax } = splitInclusive(b.total, rate);
    const number = `EXP-${String(await nextNumber(tx, ctx.orgId, 'expense')).padStart(5, '0')}`;
    const {
      rows: [{ id }],
    } = await tx.query('SELECT gen_random_uuid() AS id');
    const entryId = await this.ledger.post(tx, ctx, {
      date: b.date,
      memo: `Expense ${number}, ${b.payee}`,
      sourceType: 'expense',
      sourceId: id,
      lines: [
        { accountId: b.accountId, debit: net, description: b.description, projectId: b.projectId },
        { accountId: await this.ledger.systemAccount(tx, 'vat_input'), debit: tax },
        { accountId: b.paidFromId, credit: dec(b.total) },
      ].map((l) => ({ ...l, locationId: b.locationId })),
    });
    await tx.query(
      `INSERT INTO expenses (id, org_id, number, expense_date, payee, description, reference, paid_from_id, account_id, tax_rate_id, net, tax, total, entry_id, created_by, project_id, etims_no, supplier_pin, location_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
      [
        id,
        ctx.orgId,
        number,
        b.date,
        b.payee,
        b.description,
        b.reference,
        b.paidFromId,
        b.accountId,
        b.taxRateId,
        str(net),
        str(tax),
        b.total,
        entryId,
        ctx.userId,
        b.projectId ?? null,
        b.etimsNo ?? null,
        b.supplierPin ?? null,
        b.locationId ?? null,
      ],
    );
    if (b.fileIds.length) {
      const f = await tx.query('UPDATE attachments SET expense_id = $1 WHERE id = ANY($2) AND expense_id IS NULL AND document_id IS NULL AND contact_id IS NULL AND employee_id IS NULL', [
        id,
        b.fileIds,
      ]);
      if (f.rowCount !== new Set(b.fileIds).size) throw new BadRequestException('A photo is no longer available. Add it again.');
    }
    await audit(tx, ctx, 'recorded', 'expense', id, { number, total: b.total });
    return { id, number, entryId };
  }

  async void(tx: Tx, ctx: Ctx, id: string, date: string) {
    const e = (await tx.query('SELECT * FROM expenses WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!e) throw new NotFoundException('Expense not found.');
    if (e.status !== 'posted') throw new ConflictException('This expense is already void.');
    await release(tx, 'expense_id', id);
    await this.ledger.reverse(tx, ctx, e.entry_id, date);
    await tx.query(`UPDATE expenses SET status = 'void' WHERE id = $1`, [id]);
    await audit(tx, ctx, 'voided', 'expense', id, { number: e.number });
    return { id };
  }
}

const List = z.object({ ...listFields, accountId: zId.optional(), paidFromId: zId.optional() });
const SORT = {
  number: 'e.number',
  date: 'e.expense_date',
  payee: 'lower(e.payee)',
  account: 'lower(a.name)',
  from: 'lower(f.name)',
  tax: 'e.tax',
  total: 'e.total',
};

@Needs('purchases')
@Controller('expenses')
export class ExpensesController {
  constructor(
    private readonly db: Db,
    private readonly expenses: Expenses,
  ) {}
  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size),
      where = new Where()
        .search(q.q, ['e.number', 'e.payee', 'e.description', 'e.reference'], 'e.total')
        .dates('e.expense_date', q.from, q.to);
    if (q.accountId) where.add('e.account_id = ?', q.accountId);
    if (q.paidFromId) where.add('e.paid_from_id = ?', q.paidFromId);
    const from = `FROM expenses e JOIN accounts a ON a.id = e.account_id JOIN accounts f ON f.id = e.paid_from_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const rows = await tx.query(
        `SELECT e.id, e.number, e.status, e.expense_date, e.payee, e.etims_no, e.description, e.reference, e.net, e.tax, e.total, (SELECT name FROM projects WHERE id = e.project_id) AS project, (SELECT name FROM locations WHERE id = e.location_id) AS location,
                (SELECT json_agg(json_build_object('id', f.id, 'filename', f.filename)) FROM attachments f WHERE f.expense_id = e.id) AS files, a.name AS account, f.name AS paid_from
         ${from} ${orderBy(SORT, q, 'e.expense_date DESC, e.created_at DESC', 'e.created_at DESC, e.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return p.result(rows.rows, (await tx.query(`SELECT count(*)::int AS n ${from}`, where.args)).rows[0].n);
    });
  }
  @Get('before')
  before(@Org() ctx: Ctx, @Query(new Zod(z.object({ payee: zText(160) }))) q: { payee: string }) {
    return this.db.run(ctx, async (tx) => (await pastChoice(tx, [q.payee])).get(q.payee) ?? null);
  }
  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Input as z.ZodType<ExpenseInput>)) b: ExpenseInput) {
    return this.db.run(ctx, (tx) =>
      gate(tx, ctx, { kind: 'expense', area: 'purchases', amount: dec(b.total), summary: `Expense, ${b.payee}`, payload: b }, () =>
        this.expenses.create(tx, ctx, b),
      ),
    );
  }
  @Post(':id/void')
  void(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, (tx) => this.expenses.void(tx, ctx, id, b.date));
  }
}
