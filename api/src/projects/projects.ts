import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { AnyMember, allowed, need, Needs } from '../common/access';
import { Org, zDate, zId, zMoney, zName, Zod, zOptional } from '../common/http';
import { dec, str } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Documents } from '../documents/documents';

const STATUS = ['planned', 'active', 'on_hold', 'done'] as const;
const Project = z.object({
  name: zName(120),
  contactId: zId.nullable(),
  /** The older way to say it is finished. Software using access keys may still send only this. */
  isActive: z.boolean().optional(),
  status: z.enum(STATUS).optional(),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  dueOn: zDate.nullish(),
  budget: zMoney.nullish(),
  hoursPlanned: z
    .string()
    .regex(/^\d{1,7}(\.\d{1,2})?$/, 'Enter hours like 40')
    .nullish(),
  hourlyRate: zMoney.nullish(),
  about: zOptional(1000),
});
type Project = z.infer<typeof Project>;
const Bill = z
  .object({
    timeIds: z.array(zId).max(500).default([]),
    expenseIds: z.array(zId).max(200).default([]),
    rate: zMoney.nullish(),
    /** One line for all the hours, or one for each piece of work. */
    each: z.boolean().default(false),
    accountId: zId,
    taxRateId: zId.nullable(),
    date: zDate,
    dueDate: zDate,
  })
  .refine((b) => b.timeIds.length + b.expenseIds.length > 0, 'Choose at least one thing to bill');
const hours = (minutes: number) => dec(minutes).div(60);

@Needs('accounting', 'sales', 'purchases')
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly db: Db,
    private readonly docs: Documents,
  ) {}

  private async rows(tx: Tx, ctx: Ctx, q: { from?: string; to?: string; id?: string }) {
    const seesMoney = allowed(ctx, 'reports');
    return (
      await tx.query(
        `SELECT p.id, p.name, p.is_active, p.status, p.priority, p.due_on, p.budget, p.hours_planned, p.hourly_rate, p.about, p.contact_id, c.name AS contact,
            coalesce(x.income, 0)::numeric(18,2) AS income, coalesce(x.costs, 0)::numeric(18,2) AS costs, (coalesce(x.income, 0) - coalesce(x.costs, 0))::numeric(18,2) AS profit
       FROM projects p LEFT JOIN contacts c ON c.id = p.contact_id
       LEFT JOIN (SELECT l.project_id, sum(l.credit - l.debit) FILTER (WHERE a.type = 'income') AS income, sum(l.debit - l.credit) FILTER (WHERE a.type = 'expense') AS costs
                  FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
                  WHERE l.project_id IS NOT NULL AND ($1::date IS NULL OR e.entry_date >= $1) AND ($2::date IS NULL OR e.entry_date <= $2) GROUP BY l.project_id) x ON x.project_id = p.id
       WHERE $3::uuid IS NULL OR p.id = $3
       ORDER BY NOT p.is_active, p.name`,
        [q.from ?? null, q.to ?? null, q.id ?? null],
      )
    ).rows.map((p) => (seesMoney ? p : { ...p, income: null, costs: null, profit: null, budget: null }));
  }

  /** Every project with what it earned and cost in the dates given, straight from the ledger. */
  @AnyMember()
  @Cached()
  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(z.object({ from: zDate.optional(), to: zDate.optional() }))) q: { from?: string; to?: string }) {
    return this.db.run(ctx, (tx) => this.rows(tx, ctx, q));
  }

  /** One project: how it stands, the hours on it, and what the customer has not been billed for yet. */
  @Needs('accounting', 'sales', 'purchases', 'reports')
  @Get(':id')
  one(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const p = (await this.rows(tx, ctx, { id }))[0];
      if (!p) throw new NotFoundException('Project not found.');
      const t = (
        await tx.query(
          `SELECT coalesce(sum(minutes), 0)::int AS minutes, coalesce(sum(minutes) FILTER (WHERE billable), 0)::int AS billable,
                  coalesce(sum(minutes) FILTER (WHERE billable AND document_id IS NULL), 0)::int AS unbilled FROM time_entries WHERE project_id = $1`,
          [id],
        )
      ).rows[0];
      const time = (
        await tx.query(
          `SELECT t.id, t.worked_on, t.minutes, t.note, u.name AS person FROM time_entries t JOIN users u ON u.id = t.user_id
           WHERE t.project_id = $1 AND t.billable AND t.document_id IS NULL ORDER BY t.worked_on, t.created_at LIMIT 500`,
          [id],
        )
      ).rows;
      const expenses = allowed(ctx, 'purchases')
        ? (
            await tx.query(
              `SELECT e.id, e.number, e.expense_date, e.payee, e.description, e.net FROM expenses e JOIN accounts a ON a.id = e.account_id
               WHERE e.project_id = $1 AND e.status = 'posted' AND a.type = 'expense' AND NOT EXISTS (SELECT 1 FROM expenses_billed b WHERE b.expense_id = e.id)
               ORDER BY e.expense_date, e.number LIMIT 200`,
              [id],
            )
          ).rows
        : [];
      const invoices = allowed(ctx, 'sales')
        ? (
            await tx.query(
              `SELECT id, kind, number, status, issue_date, due_date, currency, total, amount_paid, total - amount_paid AS balance FROM documents
               WHERE project_id = $1 AND kind IN ('invoice','quote') ORDER BY issue_date DESC, created_at DESC LIMIT 100`,
              [id],
            )
          ).rows
        : [];
      return { ...p, minutes: t.minutes, minutes_billable: t.billable, minutes_unbilled: t.unbilled, time, expenses, invoices };
    });
  }

  private values(b: Project) {
    const status = b.status ?? (b.isActive === false ? 'done' : 'active');
    return [
      b.name,
      b.contactId,
      status !== 'done',
      status,
      b.priority,
      b.dueOn ?? null,
      b.budget ?? null,
      b.hoursPlanned ?? null,
      b.hourlyRate ?? null,
      b.about,
    ];
  }
  private async customer(tx: Tx, b: Project) {
    if (b.contactId && !(await tx.query(`SELECT 1 FROM contacts WHERE id = $1 AND kind = 'customer'`, [b.contactId])).rowCount)
      throw new BadRequestException('Choose a customer.');
  }
  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Project as z.ZodType<Project>)) b: Project) {
    return this.db.run(ctx, async (tx) => {
      await this.customer(tx, b);
      const {
        rows: [p],
      } = await tx.query(
        'INSERT INTO projects (org_id, name, contact_id, is_active, status, priority, due_on, budget, hours_planned, hourly_rate, about) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',
        [ctx.orgId, ...this.values(b)],
      );
      await audit(tx, ctx, 'created', 'project', p.id, { number: b.name });
      return p;
    });
  }
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Project as z.ZodType<Project>)) b: Project) {
    return this.db.run(ctx, async (tx) => {
      await this.customer(tx, b);
      // Someone who cannot see the budget does not wipe it by saving the rest.
      const r = await tx.query(
        `UPDATE projects SET name = $2, contact_id = $3, is_active = $4, status = $5, priority = $6, due_on = $7, budget = CASE WHEN $12 THEN $8 ELSE budget END,
           hours_planned = $9, hourly_rate = $10, about = $11 WHERE id = $1`,
        [id, ...this.values(b), allowed(ctx, 'reports')],
      );
      if (!r.rowCount) throw new NotFoundException('Project not found.');
      await audit(tx, ctx, 'updated', 'project', id, { number: b.name });
      return { id };
    });
  }

  /** Puts chosen hours and expenses on a draft invoice. They count as billed from then on, unless the draft is deleted or the invoice voided. */
  @Needs('sales')
  @Post(':id/bill')
  bill(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(Bill as z.ZodType<z.infer<typeof Bill>>)) b: z.infer<typeof Bill>,
  ) {
    if (b.expenseIds.length) need(ctx, 'purchases', 'view');
    return this.db.run(ctx, async (tx) => {
      const p = (await tx.query('SELECT name, contact_id, hourly_rate, is_active FROM projects WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!p) throw new NotFoundException('Project not found.');
      if (!p.contact_id) throw new BadRequestException('Choose the customer of this project first.');
      if (!p.is_active) throw new BadRequestException('This project is finished. Open it again to bill it.');
      const time = (
        await tx.query(
          `SELECT t.id, t.worked_on, t.minutes, t.note, u.name AS person FROM time_entries t JOIN users u ON u.id = t.user_id
           WHERE t.id = ANY($1) AND t.project_id = $2 AND t.billable AND t.document_id IS NULL ORDER BY t.worked_on, t.created_at FOR UPDATE OF t`,
          [b.timeIds, id],
        )
      ).rows;
      const spent = (
        await tx.query(
          `SELECT e.id, e.payee, e.description, e.net FROM expenses e JOIN accounts a ON a.id = e.account_id
           WHERE e.id = ANY($1) AND e.project_id = $2 AND e.status = 'posted' AND a.type = 'expense' AND NOT EXISTS (SELECT 1 FROM expenses_billed x WHERE x.expense_id = e.id)
           ORDER BY e.expense_date, e.number`,
          [b.expenseIds, id],
        )
      ).rows;
      if (time.length !== new Set(b.timeIds).size || spent.length !== new Set(b.expenseIds).size)
        throw new ConflictException('Some of this has been billed or changed since. Open the project again.');
      const rate = b.rate ?? p.hourly_rate;
      if (time.length && !(Number(rate) > 0)) throw new BadRequestException('Enter what an hour costs.');
      const line = (description: string, quantity: string, unitPrice: string) => ({
        description: description.slice(0, 300),
        quantity,
        unitPrice,
        accountId: b.accountId,
        taxRateId: b.taxRateId,
      });
      const qty = (m: number) => hours(m).toDecimalPlaces(4).toString();
      const work = !time.length
        ? []
        : b.each
          ? time.map((t) => line(`${t.note ?? p.name}, ${t.worked_on}`, qty(t.minutes), rate))
          : [line(`${p.name}, hours worked`, qty(time.reduce((a, t) => a + t.minutes, 0)), rate)];
      const lines = [
        ...work,
        ...spent.filter((e) => Number(e.net) > 0).map((e) => line(e.description ?? `Paid to ${e.payee}`, '1', e.net)),
      ];
      if (lines.length > 200) throw new BadRequestException('That is more than 200 lines. Put the hours on one line, or bill in parts.');
      const doc = await this.docs.save(tx, ctx, {
        kind: 'invoice',
        contactId: p.contact_id,
        issueDate: b.date,
        dueDate: b.dueDate < b.date ? b.date : b.dueDate,
        reference: null,
        notes: null,
        projectId: id,
        lines,
      });
      await tx.query('UPDATE time_entries SET document_id = $1 WHERE id = ANY($2)', [doc, b.timeIds]);
      for (const e of spent)
        await tx.query('INSERT INTO expenses_billed (expense_id, org_id, document_id) VALUES ($1,$2,$3)', [e.id, ctx.orgId, doc]);
      await audit(tx, ctx, 'billed work on', 'project', id, {
        number: p.name,
        hours: str(hours(time.reduce((a, t) => a + t.minutes, 0))),
        expenses: spent.length,
      });
      return { id: doc };
    });
  }
}
