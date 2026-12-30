import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { allowed, need, Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, zDate, zId, zMoney, zName, Zod, zOptional, zText } from '../common/http';
import { dec, lineAmounts, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { addDays, Documents, zLines } from '../documents/documents';
import { env } from '../env';
import { Etims } from '../etims/etims';
import { ExpenseInput, Expenses } from '../expenses/expenses';
import { Mail } from '../mail/mail';

const schedule = {
  name: zName(120),
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
  startDate: zDate,
  endDate: zDate.nullable(),
  reference: zOptional(100),
  projectId: zId.nullish(),
  locationId: zId.nullish(),
};
const paper = {
  ...schedule,
  contactId: zId,
  dueDays: z.number().int().min(0).max(365),
  autoPost: z.boolean(),
  notes: zOptional(1000),
  lines: zLines,
};
/** What a schedule makes each time. One saved before there was a choice makes invoices. */
const Input = z.preprocess(
  (b) => (b && typeof b === 'object' && !Array.isArray(b) ? { kind: 'invoice', ...b } : b),
  z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('invoice'), ...paper, autoEmail: z.boolean() }),
      z.object({ kind: z.literal('bill'), ...paper }),
      z.object({
        kind: z.literal('expense'),
        ...schedule,
        payee: zText(160),
        description: zOptional(300),
        paidFromId: zId,
        accountId: zId,
        taxRateId: zId.nullable(),
        total: zMoney.refine((a) => Number(a) > 0, 'Must be more than zero'),
      }),
    ])
    .refine((r) => !r.endDate || r.endDate >= r.startDate, 'The end date cannot be before the first date')
    .refine((r) => r.kind !== 'invoice' || r.autoPost || !r.autoEmail, 'Only posted invoices can be emailed'),
);
type Input = z.infer<typeof Input>;
type Kind = Input['kind'];
const AREA = { invoice: 'sales', bill: 'purchases', expense: 'purchases' } as const;
const NAME = { invoice: 'recurring invoice', bill: 'recurring bill', expense: 'recurring expense' };

const STEP = `CASE frequency WHEN 'weekly' THEN make_interval(weeks => runs) WHEN 'monthly' THEN make_interval(months => runs)
              WHEN 'quarterly' THEN make_interval(months => 3 * runs) ELSE make_interval(years => runs) END`;

@Injectable()
export class Recurring implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Recurring');
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(
    private readonly db: Db,
    private readonly docs: Documents,
    private readonly expenses: Expenses,
    private readonly mail: Mail,
    private readonly etims: Etims,
  ) {}

  onApplicationBootstrap() {
    if (process.env.DISABLE_JOBS) return;
    const tick = () => this.runDue(new Date().toLocaleDateString('en-CA', { timeZone: env.timeZone })).catch((e) => this.log.error(e));
    void tick();
    this.timer = setInterval(tick, 15 * 60_000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Creates everything due by today, including any missed while the server was off. Safe to run on several servers. */
  async runDue(today: string): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let made = 0;
    try {
      for (const r of (await this.db.pool.query('SELECT * FROM recurring_due_on($1)', [today])).rows) {
        const ctx: Ctx = { userId: r.created_by, orgId: r.org_id, role: 'accountant' };
        for (let i = 0; i < 400; i++) {
          let result: { id: string; email: boolean } | null;
          try {
            result = await this.db.run(ctx, (tx) => this.runOne(tx, ctx, r.id, today));
          } catch (e: any) {
            // The whole attempt was undone. Keep the reason visible and try again next time.
            const known = e instanceof HttpException || String(e?.code).startsWith('HB');
            if (!known) this.log.error(e?.stack ?? e);
            await this.setError(ctx, r.id, known ? e.message : 'Something went wrong while creating it.');
            break;
          }
          if (!result) break;
          made++;
          if (result.email) await this.etims.send(ctx).catch((e) => this.log.error(e?.message)); // KRA first, so the emailed PDF is complete
          if (result.email)
            await this.mail
              .send(ctx, result.id)
              .catch((e) => this.setError(ctx, r.id, `The last invoice was posted, but not emailed: ${e.message}`));
        }
      }
    } finally {
      this.busy = false;
    }
    return made;
  }

  private setError(ctx: Ctx, id: string, message: string) {
    return this.db.run(ctx, (tx) => tx.query('UPDATE recurring_invoices SET last_error = $2 WHERE id = $1', [id, message.slice(0, 500)]));
  }

  private async runOne(tx: Tx, ctx: Ctx, id: string, today: string) {
    const r = (
      await tx.query('SELECT * FROM recurring_invoices WHERE id = $1 AND is_active AND next_date <= $2 FOR UPDATE SKIP LOCKED', [id, today])
    ).rows[0];
    if (!r) return null;
    let docId = '';
    if (r.kind === 'expense') {
      const b: ExpenseInput = {
        ...r.expense,
        date: r.next_date,
        reference: r.reference,
        projectId: r.project_id,
        locationId: r.location_id,
        fileIds: [],
      };
      // Above the owner's limit it waits for a second person, exactly as if whoever set it up had typed it in today.
      const owner = (
        await tx.query(`SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND role = 'owner'`, [ctx.orgId, ctx.userId])
      ).rowCount;
      const by: Ctx = owner ? { ...ctx, role: 'owner' } : ctx;
      await gate(
        tx,
        by,
        { kind: 'expense', area: 'purchases', amount: dec(b.total), summary: `Expense, ${b.payee} (${r.name})`, payload: b },
        () => this.expenses.create(tx, by, b),
      );
    } else {
      docId = await this.docs.save(tx, ctx, {
        kind: r.kind,
        contactId: r.contact_id,
        issueDate: r.next_date,
        dueDate: addDays(r.next_date, r.due_days),
        reference: r.reference,
        notes: r.notes,
        projectId: r.project_id,
        locationId: r.location_id,
        lines: r.lines,
      });
      if (r.auto_post) await this.docs.post(tx, ctx, docId);
    }
    // Counted from the first date, so a schedule starting on the 31st returns to the 31st after a short month.
    await tx.query('UPDATE recurring_invoices SET runs = runs + 1, last_error = NULL WHERE id = $1', [id]);
    await tx.query(`UPDATE recurring_invoices SET next_date = (start_date + ${STEP})::date WHERE id = $1`, [id]);
    await tx.query('UPDATE recurring_invoices SET is_active = false WHERE id = $1 AND end_date < next_date', [id]);
    return { id: docId, email: r.auto_email as boolean };
  }

  /** Tries it for real and rolls it back, so mistakes show up now and not on the first due date. */
  async check(tx: Tx, ctx: Ctx, b: Input) {
    if (b.kind === 'expense' && ctx.key)
      throw new ForbiddenException('An expense that records itself has to be set up by a person, not with an access key.');
    await tx.query('SAVEPOINT trial');
    if (b.kind === 'expense') await this.expenses.create(tx, ctx, { ...b, date: b.startDate, fileIds: [] });
    else
      await this.docs.save(tx, ctx, {
        kind: b.kind,
        contactId: b.contactId,
        issueDate: b.startDate,
        dueDate: addDays(b.startDate, b.dueDays),
        reference: b.reference,
        notes: b.notes,
        projectId: b.projectId,
        locationId: b.locationId,
        lines: b.lines,
      });
    await tx.query('ROLLBACK TO SAVEPOINT trial');
  }
}

/** The columns that depend on the kind, in the order both statements below use them. */
const columns = (b: Input) => [
  b.name,
  b.kind === 'expense' ? null : b.contactId,
  b.frequency,
  b.startDate,
  b.endDate,
  b.kind === 'expense' ? 0 : b.dueDays,
  b.kind === 'expense' || b.autoPost,
  b.kind === 'invoice' && b.autoEmail,
  b.reference,
  b.kind === 'expense' ? null : b.notes,
  JSON.stringify(b.kind === 'expense' ? [] : b.lines),
  b.kind === 'expense'
    ? JSON.stringify({
        payee: b.payee,
        description: b.description,
        paidFromId: b.paidFromId,
        accountId: b.accountId,
        taxRateId: b.taxRateId,
        total: b.total,
      })
    : null,
  b.projectId ?? null,
  b.locationId ?? null,
];

@Needs('sales', 'purchases')
@Controller('recurring')
export class RecurringController {
  constructor(
    private readonly db: Db,
    private readonly recurring: Recurring,
  ) {}

  /** Invoices for those who see sales, bills and expenses for those who see purchases. */
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const rates = new Map((await tx.query('SELECT id, rate FROM tax_rates')).rows.map((r) => [r.id, r.rate]));
      const rows = (
        await tx.query(
          `SELECT r.*, coalesce(c.name, r.expense->>'payee') AS contact FROM recurring_invoices r LEFT JOIN contacts c ON c.id = r.contact_id
           WHERE r.kind = ANY($1) ORDER BY r.is_active DESC, r.next_date, r.name`,
          [(Object.keys(AREA) as Kind[]).filter((k) => allowed(ctx, AREA[k]))],
        )
      ).rows;
      return rows.map((r) => ({
        ...r,
        total:
          r.kind === 'expense'
            ? str(dec(r.expense.total))
            : str(
                sum(
                  r.lines.map((l: any) => {
                    const a = lineAmounts(
                      l.quantity,
                      l.unitPrice,
                      l.taxRateId ? (rates.get(l.taxRateId) ?? '0') : '0',
                      l.discountPercent ?? '0',
                    );
                    return a.net.plus(a.tax);
                  }),
                ),
              ),
      }));
    });
  }

  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Input)) b: Input) {
    need(ctx, AREA[b.kind], 'edit');
    return this.db.run(ctx, async (tx) => {
      await this.recurring.check(tx, ctx, b);
      const {
        rows: [r],
      } = await tx.query(
        `INSERT INTO recurring_invoices (org_id, created_by, kind, next_date, name, contact_id, frequency, start_date, end_date, due_days, auto_post, auto_email, reference, notes, lines, expense, project_id, location_id)
         VALUES ($1,$2,$3,$7,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [ctx.orgId, ctx.userId, b.kind, ...columns(b)],
      );
      await audit(tx, ctx, 'created', NAME[b.kind], r.id, { number: b.name });
      return r;
    });
  }

  /** Changes apply to what is made from now on. The schedule itself (first date and frequency) is fixed once it has run. */
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Input)) b: Input) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, ctx, id);
      if (r.kind !== b.kind) throw new BadRequestException('What it makes cannot be changed. Stop it and create a new one.');
      if (r.runs > 0 && (r.start_date !== b.startDate || r.frequency !== b.frequency))
        throw new BadRequestException(
          'This schedule has already run, so its first date and frequency are fixed. Stop it and create a new one.',
        );
      if (b.endDate && r.runs > 0 && b.endDate < r.next_date) throw new BadRequestException('To end it now, stop it instead.');
      await this.recurring.check(tx, ctx, b);
      // An expense is recorded in the name of whoever last changed it. Otherwise someone could raise an owner's expense past the approval limit.
      await tx.query(
        `UPDATE recurring_invoices SET name=$2, contact_id=$3, frequency=$4, start_date=$5, next_date = CASE WHEN runs = 0 THEN $5 ELSE next_date END, end_date=$6,
           due_days=$7, auto_post=$8, auto_email=$9, reference=$10, notes=$11, lines=$12, expense=$13, project_id=$14, location_id=$15,
           created_by = CASE WHEN kind = 'expense' THEN $16 ELSE created_by END, last_error=NULL WHERE id=$1`,
        [id, ...columns(b), ctx.userId],
      );
      await audit(tx, ctx, 'updated', NAME[b.kind], id, { number: b.name });
      return { id };
    });
  }

  @Post(':id/stop')
  stop(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, ctx, id);
      await tx.query('UPDATE recurring_invoices SET is_active = false WHERE id = $1', [id]);
      await audit(tx, ctx, 'stopped', NAME[r.kind as Kind], id, { number: r.name });
      return { id };
    });
  }

  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, ctx, id);
      await tx.query('DELETE FROM recurring_invoices WHERE id = $1', [id]);
      await audit(tx, ctx, 'deleted', NAME[r.kind as Kind], id, { number: r.name });
    });
  }

  private async find(tx: Tx, ctx: Ctx, id: string) {
    const r = (await tx.query('SELECT * FROM recurring_invoices WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw new NotFoundException('Not found.');
    need(ctx, AREA[r.kind as Kind], 'edit');
    return r;
  }
}
