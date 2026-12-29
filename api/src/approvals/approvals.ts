import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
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
import { AnyMember, need } from '../common/access';
import { Org, OwnerOnly, zMoney, Zod, zOptional } from '../common/http';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Expenses } from '../expenses/expenses';
import { Ledger, postManual } from '../ledger/ledger';
import { Payments } from '../payments/payments';
import { Loans } from '../payroll/loans';
import { Payroll } from '../payroll/payroll';
import { Taxes } from '../taxes/taxes';

const Decide = z.object({ note: zOptional(300) });

/** Requests that wait for a second person. What was asked for is stored as it was, and runs through the same rules as if it were entered now. */
@AnyMember()
@Controller('approvals')
export class ApprovalsController {
  constructor(
    private readonly db: Db,
    private readonly payments: Payments,
    private readonly expenses: Expenses,
    private readonly taxes: Taxes,
    private readonly payroll: Payroll,
    private readonly ledger: Ledger,
    private readonly loans: Loans,
  ) {}

  private async mayApprove(tx: Tx, ctx: Ctx) {
    if (ctx.role === 'owner') return true;
    return !!(await tx.query('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND can_approve', [ctx.orgId, ctx.userId]))
      .rowCount;
  }

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(z.object({ done: z.literal('1').optional() }))) q: { done?: '1' }) {
    return this.db.run(ctx, async (tx) => ({
      mayApprove: await this.mayApprove(tx, ctx),
      limit: (await tx.query('SELECT approval_limit FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].approval_limit,
      rows: (
        await tx.query(
          `SELECT a.id, a.kind, a.area, a.summary, a.amount, a.status, a.note, a.requested_at, a.decided_at, r.name AS requested_by, a.requested_by = $1 AS mine, d.name AS decided_by
           FROM approval_requests a JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by
           WHERE (a.status = 'waiting') = $2 ORDER BY a.requested_at DESC LIMIT 1000`,
          [ctx.userId, !q.done],
        )
      ).rows,
    }));
  }

  /** Sets the amount from which a second person must agree, or turns approvals off. */
  @OwnerOnly()
  @Put('limit')
  limit(@Org() ctx: Ctx, @Body(new Zod(z.object({ limit: zMoney.nullable() }))) b: { limit: string | null }) {
    return this.db.run(ctx, async (tx) => {
      await tx.query('UPDATE organizations SET approval_limit = $2 WHERE id = $1', [ctx.orgId, b.limit]);
      await audit(tx, ctx, 'changed', 'approval limit', null, { number: b.limit ?? 'off' });
      return { ok: true };
    });
  }
  @OwnerOnly()
  @Put('people/:id')
  approver(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new Zod(z.object({ canApprove: z.boolean() }))) b: { canApprove: boolean },
  ) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('UPDATE memberships SET can_approve = $3 WHERE org_id = $1 AND user_id = $2', [ctx.orgId, id, b.canApprove]);
      if (!r.rowCount) throw new NotFoundException('That person is not in this business.');
      await audit(tx, ctx, b.canApprove ? 'allowed approvals for' : 'stopped approvals for', 'member', id);
      return { ok: true };
    });
  }

  private async lock(tx: Tx, id: string) {
    const a = (await tx.query('SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!a) throw new NotFoundException('Request not found.');
    if (a.status !== 'waiting') throw new ConflictException('This was already decided.');
    return a;
  }
  private async check(tx: Tx, ctx: Ctx, id: string) {
    const a = await this.lock(tx, id);
    if (ctx.key) throw new ForbiddenException('Only a person can approve.');
    if (a.requested_by === ctx.userId) throw new ForbiddenException('Someone else has to decide on your request.');
    if (!(await this.mayApprove(tx, ctx))) throw new ForbiddenException('The owner has not given you the right to approve.');
    need(ctx, a.area, 'edit');
    return a;
  }

  @HttpCode(200)
  @Post(':id/approve')
  approve(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Decide)) b: z.infer<typeof Decide>) {
    return this.db.run(ctx, async (tx) => {
      const a = await this.check(tx, ctx, id);
      if (a.kind === 'payment') await this.payments.create(tx, ctx, a.payload);
      else if (a.kind === 'expense') await this.expenses.create(tx, ctx, a.payload);
      else if (a.kind === 'tax') await this.taxes.pay(tx, ctx, a.payload);
      else if (a.kind === 'payroll') await this.payroll.post(tx, ctx, a.payload.id);
      else if (a.kind === 'journal') await postManual(this.ledger, tx, ctx, a.payload);
      else if (a.kind === 'loan') await this.loans.give(tx, ctx, a.payload);
      else throw new BadRequestException('Unknown request.');
      await this.decide(tx, ctx, a, 'approved', b.note);
      return { ok: true };
    });
  }
  @HttpCode(200)
  @Post(':id/decline')
  decline(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Decide)) b: z.infer<typeof Decide>) {
    return this.db.run(ctx, async (tx) => {
      await this.decide(tx, ctx, await this.check(tx, ctx, id), 'declined', b.note);
      return { ok: true };
    });
  }
  /** The person who asked can take the request back. */
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const a = await this.lock(tx, id);
      if (a.requested_by !== ctx.userId) throw new ForbiddenException('Only the person who asked can cancel this.');
      await tx.query(`UPDATE approval_requests SET status = 'cancelled', decided_at = now() WHERE id = $1`, [id]);
      await audit(tx, ctx, 'cancelled the request for', a.area === 'payroll' ? 'payroll' : a.kind, id, { number: a.summary.slice(0, 120) });
      return { ok: true };
    });
  }
  private async decide(tx: Tx, ctx: Ctx, a: any, status: 'approved' | 'declined', note: string | null) {
    await tx.query('UPDATE approval_requests SET status = $2, note = $3, decided_by = $4, decided_at = now() WHERE id = $1', [
      a.id,
      status,
      note,
      ctx.userId,
    ]);
    await audit(tx, ctx, status, a.area === 'payroll' ? 'payroll' : a.kind, a.id, { number: a.summary.slice(0, 120) });
  }
}
