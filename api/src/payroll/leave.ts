import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { Org, Zod, zDate, zId, zOptional } from '../common/http';
import { dec } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';

/**
 * Leave under the Employment Act 2007: at least 21 working days a year (1.75 a month), sick leave after two months of 7 days on full pay and 7 on half pay,
 * three months of maternity leave and two weeks of paternity leave. A contract can give more, so annual days are set for each person.
 */
export const LEAVE: Record<string, { name: string; usual: number | null }> = {
  annual: { name: 'Annual leave', usual: null },
  sick: { name: 'Sick leave', usual: 14 },
  maternity: { name: 'Maternity leave', usual: 90 },
  paternity: { name: 'Paternity leave', usual: 14 },
  compassionate: { name: 'Compassionate leave', usual: null },
  unpaid: { name: 'Unpaid leave', usual: null },
};
/** Whole months between two dates. */
export const months = (a: string, b: string) => {
  const [y, m, d] = a.split('-').map(Number),
    [Y, M, D] = b.split('-').map(Number);
  return Math.max(0, (Y - y) * 12 + M - m - (D < d ? 1 : 0));
};
const zDays = z
  .string()
  .trim()
  .regex(/^\d{1,3}(\.[05])?$/, 'Enter days like 5 or 2.5');
const days = {
    kind: z.enum(['annual', 'sick', 'maternity', 'paternity', 'compassionate', 'unpaid']),
    starts: zDate,
    ends: zDate,
    days: zDays.refine((d) => Number(d) > 0, 'Enter at least half a day'),
    note: zOptional(200),
  },
  inOrder = [(e: { starts: string; ends: string }) => e.ends >= e.starts, 'The last day cannot be before the first'] as const;
const Entry = z.object({ employeeId: zId, ...days }).refine(...inOrder);
export const LeaveAsk = z.object(days).refine(...inOrder);
type Entry = z.infer<typeof Entry>;
const Terms = z.object({
  days: z
    .string()
    .trim()
    .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Enter days like 21')
    .refine((d) => Number(d) <= 365, 'That is more than a year'),
  from: zDate,
  opening: z
    .string()
    .trim()
    .regex(/^-?\d{1,3}(\.\d{1,2})?$/, 'Enter days like 4.5'),
});

/** Days earned so far, taken and left. */
export function balanceOf(e: any, today: string) {
  const until = e.end_date && e.end_date < today ? e.end_date : today,
    earned = dec(e.leave_days).div(12).times(months(e.leave_from, until));
  return {
    year: e.leave_days as string,
    taken: e.taken as string,
    earned: earned.toDecimalPlaces(2).toFixed(2),
    balance: dec(e.leave_opening).plus(earned).minus(e.taken).toDecimalPlaces(2).toFixed(2),
  };
}
export function checkDates(
  e: { name: string; start_date: string; end_date: string | null },
  b: { starts: string; ends: string; days: string },
) {
  if (b.starts < e.start_date || (e.end_date && b.ends > e.end_date))
    throw new BadRequestException(`${e.name} was not employed on all of those days.`);
  if (Number(b.days) > (Date.parse(b.ends) - Date.parse(b.starts)) / 86_400_000 + 1)
    throw new BadRequestException('That is more days than there are between those dates.');
}

@Needs('payroll')
@Controller('leave')
export class LeaveController {
  constructor(private readonly db: Db) {}
  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(z.object({ today: zDate }))) q: { today: string }) {
    return this.db.run(ctx, async (tx) => {
      const people = (
        await tx.query(
          `SELECT e.id, e.staff_no, e.name, e.start_date, e.end_date, e.leave_days, coalesce(e.leave_from, e.start_date) AS leave_from, e.leave_opening,
                coalesce(sum(l.days) FILTER (WHERE l.kind = 'annual' AND l.starts >= coalesce(e.leave_from, e.start_date)), 0) AS taken,
                coalesce(sum(l.days) FILTER (WHERE l.kind = 'sick' AND l.starts > $1::date - interval '1 year'), 0) AS sick
         FROM employees e LEFT JOIN leave_entries l ON l.employee_id = e.id WHERE e.end_date IS NULL OR e.end_date > $1::date - interval '3 months' GROUP BY e.id ORDER BY e.staff_no`,
          [q.today],
        )
      ).rows.map((e) => {
        const { earned, balance } = balanceOf(e, q.today);
        return { ...e, earned, balance };
      });
      const entries = (
        await tx.query(
          'SELECT l.id, l.kind, l.starts, l.ends, l.days, l.note, e.name FROM leave_entries l JOIN employees e ON e.id = l.employee_id ORDER BY l.starts DESC, l.created_at DESC LIMIT 1000',
        )
      ).rows;
      const requests = (
        await tx.query(
          `SELECT r.id, r.employee_id, r.kind, r.starts, r.ends, r.days, r.note, r.created_at, r.created_by = $1 AS mine, e.name FROM leave_requests r JOIN employees e ON e.id = r.employee_id
           WHERE r.status = 'waiting' ORDER BY r.starts, r.created_at LIMIT 200`,
          [ctx.userId],
        )
      ).rows;
      return { people, entries, requests };
    });
  }
  @Post()
  add(@Org() ctx: Ctx, @Body(new Zod(Entry as z.ZodType<Entry>)) b: Entry) {
    return this.db.run(ctx, (tx) => this.record(tx, ctx, b));
  }
  private async record(tx: Tx, ctx: Ctx, b: Entry): Promise<{ id: string }> {
    const e = (await tx.query('SELECT name, start_date, end_date FROM employees WHERE id = $1 FOR UPDATE', [b.employeeId])).rows[0];
    if (!e) throw new NotFoundException('Employee not found.');
    checkDates(e, b);
    if (
      (
        await tx.query('SELECT 1 FROM leave_entries WHERE employee_id = $1 AND starts <= $3 AND ends >= $2', [
          b.employeeId,
          b.starts,
          b.ends,
        ])
      ).rowCount
    )
      throw new BadRequestException(`${e.name} already has leave on some of those days.`);
    const {
      rows: [r],
    } = await tx.query(
      'INSERT INTO leave_entries (org_id, employee_id, kind, starts, ends, days, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [ctx.orgId, b.employeeId, b.kind, b.starts, b.ends, b.days, b.note, ctx.userId],
    );
    await audit(tx, ctx, 'recorded leave for', 'employee', b.employeeId, { number: e.name });
    return r;
  }
  /** Answers someone who asked. Approving records the leave. Only an owner can approve their own. */
  @HttpCode(200)
  @Post('requests/:id/:answer')
  answer(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('answer', new Zod(z.enum(['approve', 'decline']))) answer: 'approve' | 'decline',
    @Body(new Zod(z.object({ note: zOptional(200) }))) b: { note: string | null },
  ) {
    return this.db.run(ctx, async (tx) => {
      const r = (await tx.query('SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!r) throw new NotFoundException('Request not found.');
      if (r.status !== 'waiting') throw new ConflictException('This has been answered already.');
      if (r.created_by === ctx.userId && ctx.role !== 'owner') throw new ConflictException('Someone else has to answer your own request.');
      const entry =
        answer === 'approve'
          ? await this.record(tx, ctx, {
              employeeId: r.employee_id,
              kind: r.kind,
              starts: r.starts,
              ends: r.ends,
              days: r.days,
              note: r.note,
            })
          : null;
      await tx.query(
        'UPDATE leave_requests SET status = $2, answer = $3, decided_by = $4, decided_at = now(), entry_id = $5 WHERE id = $1',
        [id, answer === 'approve' ? 'approved' : 'declined', b.note, ctx.userId, entry?.id ?? null],
      );
      await audit(tx, ctx, answer === 'approve' ? 'approved a request for' : 'declined a request for', 'leave', id, {
        number: `${r.starts} to ${r.ends}`,
      });
      return { id };
    });
  }
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await tx.query(`UPDATE leave_requests SET status = 'cancelled', decided_by = $2, decided_at = now() WHERE entry_id = $1`, [
        id,
        ctx.userId,
      ]);
      const r = await tx.query('DELETE FROM leave_entries WHERE id = $1 RETURNING employee_id', [id]);
      if (!r.rowCount) throw new NotFoundException('Leave not found.');
      await audit(tx, ctx, 'removed leave for', 'employee', r.rows[0].employee_id);
    });
  }
  /** Days a year, and what was already owed on the day you began keeping leave here. */
  @Put('terms/:employee')
  terms(@Org() ctx: Ctx, @Param('employee', ParseUUIDPipe) id: string, @Body(new Zod(Terms)) b: z.infer<typeof Terms>) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        'UPDATE employees SET leave_days = $2, leave_from = $3, leave_opening = $4 WHERE id = $1 AND start_date <= $3 RETURNING name',
        [id, b.days, b.from, b.opening],
      );
      if (!r.rowCount) throw new BadRequestException('Leave cannot be counted from before the person started.');
      await audit(tx, ctx, 'changed leave terms of', 'employee', id, { number: r.rows[0].name });
      return { id };
    });
  }
}
