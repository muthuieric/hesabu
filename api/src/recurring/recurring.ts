import {
  BadRequestException,
  Body,
  Controller,
  Delete,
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
import { Needs } from '../common/access';
import { Org, zDate, zId, zName, Zod, zOptional } from '../common/http';
import { lineAmounts, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { addDays, Documents, zLines } from '../documents/documents';
import { env } from '../env';
import { Etims } from '../etims/etims';
import { Mail } from '../mail/mail';

const Input = z
  .object({
    name: zName(120),
    contactId: zId,
    frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
    startDate: zDate,
    endDate: zDate.nullable(),
    dueDays: z.number().int().min(0).max(365),
    autoPost: z.boolean(),
    autoEmail: z.boolean(),
    reference: zOptional(100),
    notes: zOptional(1000),
    lines: zLines,
  })
  .refine((r) => !r.endDate || r.endDate >= r.startDate, 'The end date cannot be before the first invoice')
  .refine((r) => r.autoPost || !r.autoEmail, 'Only posted invoices can be emailed');
type Input = z.infer<typeof Input>;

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

  /** Creates every invoice due by today, including any missed while the server was off. Safe to run on several servers. */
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
            await this.setError(ctx, r.id, known ? e.message : 'Something went wrong while creating the invoice.');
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
    const docId = await this.docs.save(tx, ctx, {
      kind: 'invoice',
      contactId: r.contact_id,
      issueDate: r.next_date,
      dueDate: addDays(r.next_date, r.due_days),
      reference: r.reference,
      notes: r.notes,
      lines: r.lines,
    });
    if (r.auto_post) await this.docs.post(tx, ctx, docId);
    // Counted from the first date, so a schedule starting on the 31st returns to the 31st after a short month.
    await tx.query('UPDATE recurring_invoices SET runs = runs + 1, last_error = NULL WHERE id = $1', [id]);
    await tx.query(`UPDATE recurring_invoices SET next_date = (start_date + ${STEP})::date WHERE id = $1`, [id]);
    await tx.query('UPDATE recurring_invoices SET is_active = false WHERE id = $1 AND end_date < next_date', [id]);
    return { id: docId, email: r.auto_email as boolean };
  }

  /** Tries the invoice for real and rolls it back, so mistakes show up now and not on the first due date. */
  async check(tx: Tx, ctx: Ctx, b: Input) {
    await tx.query('SAVEPOINT trial');
    await this.docs.save(tx, ctx, {
      kind: 'invoice',
      contactId: b.contactId,
      issueDate: b.startDate,
      dueDate: addDays(b.startDate, b.dueDays),
      reference: b.reference,
      notes: b.notes,
      lines: b.lines,
    });
    await tx.query('ROLLBACK TO SAVEPOINT trial');
  }
}

@Needs('sales')
@Controller('recurring')
export class RecurringController {
  constructor(
    private readonly db: Db,
    private readonly recurring: Recurring,
  ) {}

  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => {
      const rates = new Map((await tx.query('SELECT id, rate FROM tax_rates')).rows.map((r) => [r.id, r.rate]));
      const rows = (
        await tx.query(
          'SELECT r.*, c.name AS contact FROM recurring_invoices r JOIN contacts c ON c.id = r.contact_id ORDER BY r.is_active DESC, r.next_date, r.name',
        )
      ).rows;
      return rows.map((r) => ({
        ...r,
        total: str(
          sum(
            r.lines.map((l: any) => {
              const a = lineAmounts(l.quantity, l.unitPrice, l.taxRateId ? (rates.get(l.taxRateId) ?? '0') : '0');
              return a.net.plus(a.tax);
            }),
          ),
        ),
      }));
    });
  }

  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Input)) b: Input) {
    return this.db.run(ctx, async (tx) => {
      await this.recurring.check(tx, ctx, b);
      const {
        rows: [r],
      } = await tx.query(
        `INSERT INTO recurring_invoices (org_id, created_by, next_date, name, contact_id, frequency, start_date, end_date, due_days, auto_post, auto_email, reference, notes, lines)
         VALUES ($1,$2,$6,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [
          ctx.orgId,
          ctx.userId,
          b.name,
          b.contactId,
          b.frequency,
          b.startDate,
          b.endDate,
          b.dueDays,
          b.autoPost,
          b.autoEmail,
          b.reference,
          b.notes,
          JSON.stringify(b.lines),
        ],
      );
      await audit(tx, ctx, 'created', 'recurring invoice', r.id, { number: b.name });
      return r;
    });
  }

  /** Changes apply to future invoices. The schedule itself (first date and frequency) is fixed once it has run. */
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Input)) b: Input) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, id);
      if (r.runs > 0 && (r.start_date !== b.startDate || r.frequency !== b.frequency))
        throw new BadRequestException(
          'This schedule has already run, so its first date and frequency are fixed. Stop it and create a new one.',
        );
      if (b.endDate && r.runs > 0 && b.endDate < r.next_date) throw new BadRequestException('To end it now, stop it instead.');
      await this.recurring.check(tx, ctx, b);
      await tx.query(
        `UPDATE recurring_invoices SET name=$2, contact_id=$3, frequency=$4, start_date=$5, next_date = CASE WHEN runs = 0 THEN $5 ELSE next_date END, end_date=$6,
           due_days=$7, auto_post=$8, auto_email=$9, reference=$10, notes=$11, lines=$12, last_error=NULL WHERE id=$1`,
        [
          id,
          b.name,
          b.contactId,
          b.frequency,
          b.startDate,
          b.endDate,
          b.dueDays,
          b.autoPost,
          b.autoEmail,
          b.reference,
          b.notes,
          JSON.stringify(b.lines),
        ],
      );
      await audit(tx, ctx, 'updated', 'recurring invoice', id, { number: b.name });
      return { id };
    });
  }

  @Post(':id/stop')
  stop(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, id);
      await tx.query('UPDATE recurring_invoices SET is_active = false WHERE id = $1', [id]);
      await audit(tx, ctx, 'stopped', 'recurring invoice', id, { number: r.name });
      return { id };
    });
  }

  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.find(tx, id);
      await tx.query('DELETE FROM recurring_invoices WHERE id = $1', [id]);
      await audit(tx, ctx, 'deleted', 'recurring invoice', id, { number: r.name });
    });
  }

  private async find(tx: Tx, id: string) {
    const r = (await tx.query('SELECT * FROM recurring_invoices WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw new NotFoundException('Not found.');
    return r;
  }
}
