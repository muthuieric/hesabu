import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AnyMember } from '../common/access';
import { sendFile } from '../common/files';
import { Org, Zod, zDate } from '../common/http';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { balanceOf, checkDates, LeaveAsk } from './leave';
import { payslipPdf } from './payslip-pdf';

/** What someone on the payroll sees about themselves: payslips, days left, and leave they ask for. The database only ever returns their own. */
@AnyMember()
@Controller('mine')
export class MineController {
  constructor(private readonly db: Db) {}
  private async me(tx: Tx) {
    const e = (await tx.query('SELECT * FROM my_leave()')).rows[0];
    if (!e) throw new NotFoundException('You are not linked to an employee here. Ask whoever runs payroll.');
    return e;
  }
  @Get()
  all(@Org() ctx: Ctx, @Query(new Zod(z.object({ today: zDate }))) q: { today: string }) {
    return this.db.run(ctx, async (tx) => {
      const e = await this.me(tx),
        used = (await tx.query('SELECT features FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].features as string[];
      return {
        name: e.name,
        leave: used.includes('leave') ? balanceOf(e, q.today) : null,
        requests: (
          await tx.query(
            'SELECT id, kind, starts, ends, days, note, status, answer, created_at FROM leave_requests WHERE created_by = $1 ORDER BY created_at DESC LIMIT 200',
            [ctx.userId],
          )
        ).rows,
        payslips: (
          await tx.query(
            'SELECT m.period, s.id, s.gross, s.net FROM my_payslips() s JOIN my_payslip_months() m ON m.id = s.id ORDER BY m.period DESC',
          )
        ).rows,
      };
    });
  }
  @Get('payslips/:id')
  async payslip(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { slip, run, org } = await this.db.run(ctx, async (tx) => ({
      slip: (await tx.query('SELECT * FROM my_payslips() WHERE id = $1', [id])).rows[0],
      run: (await tx.query('SELECT period FROM my_payslip_months() WHERE id = $1', [id])).rows[0],
      org: (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0],
    }));
    if (!slip) throw new NotFoundException('Payslip not found.');
    sendFile(res, `payslip-${run.period.slice(0, 7)}.pdf`, await payslipPdf(org, { ...run, status: 'posted' }, slip));
  }
  @Post('leave')
  ask(@Org() ctx: Ctx, @Body(new Zod(LeaveAsk as z.ZodType<z.infer<typeof LeaveAsk>>)) b: z.infer<typeof LeaveAsk>) {
    return this.db.run(ctx, async (tx) => {
      const e = await this.me(tx);
      checkDates(e, b);
      const clash = await tx.query(
        `SELECT 1 FROM leave_requests WHERE created_by = $1 AND status IN ('waiting','approved') AND starts <= $3 AND ends >= $2`,
        [ctx.userId, b.starts, b.ends],
      );
      if (clash.rowCount) throw new BadRequestException('You have already asked for some of those days.');
      const r = await tx.query(
        'INSERT INTO leave_requests (org_id, employee_id, kind, starts, ends, days, note, created_by) VALUES ($1, my_employee(), $2,$3,$4,$5,$6,$7) RETURNING id',
        [ctx.orgId, b.kind, b.starts, b.ends, b.days, b.note, ctx.userId],
      );
      await audit(tx, ctx, 'asked for', 'leave', r.rows[0].id, { number: `${b.starts} to ${b.ends}` });
      return r.rows[0];
    });
  }
  @HttpCode(200)
  @Post('leave/:id/cancel')
  cancel(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        `UPDATE leave_requests SET status = 'cancelled', decided_at = now(), decided_by = $2 WHERE id = $1 AND created_by = $2 AND status = 'waiting'`,
        [id, ctx.userId],
      );
      if (!r.rowCount) throw new BadRequestException('This was answered already. Ask whoever runs payroll to change it.');
      await audit(tx, ctx, 'took back a request for', 'leave', id);
      return { id };
    });
  }
}
