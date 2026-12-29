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
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, zDate, zId, zMoney, zName, Zod, zOptional, zVoid } from '../common/http';
import { dec, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Ledger } from '../ledger/ledger';

/** Money the business itself is owed by staff, as opposed to money it passes on to HELB or a SACCO. */
const OURS = ['advance', 'loan'];
const more = (s: string) => Number(s) > 0;
const New = z
  .object({
    employeeId: zId,
    kind: z.enum(['advance', 'loan', 'helb', 'sacco', 'other']),
    name: zName(80),
    reference: zOptional(60),
    total: zMoney.refine(more, 'Must be more than zero').nullish(),
    monthly: zMoney.refine(more, 'Must be more than zero'),
    starts: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12'),
    date: zDate.nullish(),
    paidFromId: zId.nullish(),
  })
  .refine((l) => !OURS.includes(l.kind) || (l.total && l.date && l.paidFromId), 'Enter the amount, the date and where the money came from');
type NewLoan = z.infer<typeof New>;
const Change = z.object({
  name: zName(80),
  reference: zOptional(60),
  monthly: zMoney.refine(more, 'Must be more than zero'),
  isActive: z.boolean(),
});
const Repay = z.object({ date: zDate, amount: zMoney.refine(more, 'Must be more than zero'), accountId: zId });

/** Advances and loans to staff, and regular deductions for HELB, a SACCO or anyone else. Each one goes onto payslips by itself until it is finished. */
@Injectable()
export class Loans {
  constructor(private readonly ledger: Ledger) {}

  async give(tx: Tx, ctx: Ctx, b: NewLoan) {
    const e = (await tx.query('SELECT name FROM employees WHERE id = $1', [b.employeeId])).rows[0];
    if (!e) throw new BadRequestException('Choose an employee.');
    const {
      rows: [{ id }],
    } = await tx.query('SELECT gen_random_uuid() AS id');
    let entryId: string | null = null;
    if (OURS.includes(b.kind)) {
      await this.ledger.checkAccounts(
        tx,
        [b.paidFromId!],
        (a) => a.subtype === 'bank' || (a.type === 'equity' && !a.system_key),
        'Choose the bank, M-Pesa or cash account it was paid from, or Opening Balances for one given earlier.',
      );
      entryId = await this.ledger.post(tx, ctx, {
        date: b.date!,
        memo: `${b.kind === 'advance' ? 'Salary advance' : 'Staff loan'} to ${e.name}`,
        sourceType: 'loan',
        sourceId: id,
        lines: [
          { accountId: await this.ledger.systemAccount(tx, 'staff_loans'), debit: dec(b.total!) },
          { accountId: b.paidFromId!, credit: dec(b.total!) },
        ],
      });
    }
    await tx.query(
      `INSERT INTO staff_loans (id, org_id, employee_id, kind, name, reference, total, balance, monthly, starts, entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11)`,
      [id, ctx.orgId, b.employeeId, b.kind, b.name, b.reference, b.total ?? null, b.monthly, `${b.starts}-01`, entryId, ctx.userId],
    );
    await audit(tx, ctx, 'added a deduction for', 'employee', id, { number: `${e.name}, ${b.name}` });
    return { id };
  }

  /** What to take this month. Never more than is left. */
  async due(tx: Tx, employeeId: string, period: string) {
    return (
      await tx.query(
        `SELECT id, name, least(monthly, coalesce(balance, monthly))::numeric(18,2) AS amount FROM staff_loans
         WHERE employee_id = $1 AND is_active AND starts <= $2 AND (balance IS NULL OR balance > 0) ORDER BY created_at`,
        [employeeId, period],
      )
    ).rows.map((l) => ({ kind: 'deduction' as const, name: l.name as string, amount: l.amount as string, loanId: l.id as string }));
  }

  /** Lowers balances when a payroll is posted, or puts them back when it is voided. Gives back how much of it was owed to the business itself. */
  async apply(tx: Tx, runId: string, sign: 1 | -1) {
    const taken = (
      await tx.query(
        `SELECT s.employee_id, s.employee->>'name' AS person, (i->>'loanId')::uuid AS id, sum((i->>'amount')::numeric) AS amount FROM payslips s, jsonb_array_elements(s.items) i
         WHERE s.run_id = $1 AND i ? 'loanId' GROUP BY 1, 2, 3 ORDER BY 3`,
        [runId],
      )
    ).rows;
    const ours: string[] = [];
    for (const t of taken) {
      const l = (await tx.query('SELECT * FROM staff_loans WHERE id = $1 AND employee_id = $2 FOR UPDATE', [t.id, t.employee_id])).rows[0];
      if (!l) throw new ConflictException(`A deduction of ${t.person} was removed. Start the payroll again from the employee records.`);
      if (l.balance !== null) {
        const left = dec(l.balance).minus(dec(t.amount).times(sign));
        if (left.isNegative()) throw new ConflictException(`${t.person} has only ${l.balance} left on ${l.name}. Lower it on the payslip.`);
        await tx.query('UPDATE staff_loans SET balance = $2 WHERE id = $1', [l.id, str(left)]);
      }
      if (OURS.includes(l.kind)) ours.push(t.amount);
    }
    return sum(ours);
  }

  /** Paid back outside payroll, or written off to an expense account. */
  async repay(tx: Tx, ctx: Ctx, id: string, b: z.infer<typeof Repay>) {
    const l = await this.lock(tx, id);
    if (!OURS.includes(l.kind)) throw new BadRequestException('This is not owed to your business.');
    if (dec(l.balance).lessThan(b.amount)) throw new BadRequestException(`Only ${l.balance} is left.`);
    await this.ledger.checkAccounts(
      tx,
      [b.accountId],
      (a) => a.subtype === 'bank' || (a.type === 'expense' && !a.system_key),
      'Choose where the money went, or an expense account to write it off.',
    );
    await this.ledger.post(tx, ctx, {
      date: b.date,
      memo: `Repayment of ${l.name}, ${l.person}`,
      sourceType: 'loan',
      sourceId: id,
      lines: [
        { accountId: b.accountId, debit: dec(b.amount) },
        { accountId: await this.ledger.systemAccount(tx, 'staff_loans'), credit: dec(b.amount) },
      ],
    });
    await tx.query('UPDATE staff_loans SET balance = balance - $2 WHERE id = $1', [id, b.amount]);
    await audit(tx, ctx, 'recorded a repayment by', 'employee', id, { number: `${l.person}, ${b.amount}` });
    return { id };
  }
  /** For one entered by mistake. Only before anything was paid back. */
  async cancel(tx: Tx, ctx: Ctx, id: string, date: string) {
    const l = await this.lock(tx, id);
    const used = await tx.query(
      `SELECT 1 FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE r.status = 'posted' AND s.items @> $1::jsonb LIMIT 1`,
      [JSON.stringify([{ loanId: id }])],
    );
    if (used.rowCount || (l.balance !== null && !dec(l.balance).equals(l.total)))
      throw new ConflictException('Something was already deducted or paid back. Stop it instead.');
    if (l.entry_id) await this.ledger.reverse(tx, ctx, l.entry_id, date);
    await tx.query('DELETE FROM staff_loans WHERE id = $1', [id]);
    await audit(tx, ctx, 'removed a deduction of', 'employee', id, { number: `${l.person}, ${l.name}` });
    return { id };
  }
  async lock(tx: Tx, id: string) {
    const l = (
      await tx.query(
        'SELECT l.*, e.name AS person FROM staff_loans l JOIN employees e ON e.id = l.employee_id WHERE l.id = $1 FOR UPDATE OF l',
        [id],
      )
    ).rows[0];
    if (!l) throw new NotFoundException('Not found.');
    return l;
  }
}

@Needs('payroll')
@Controller('payroll/loans')
export class LoansController {
  constructor(
    private readonly db: Db,
    private readonly loans: Loans,
  ) {}
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT l.id, l.employee_id, e.name AS employee, e.staff_no, l.kind, l.name, l.reference, l.total, l.balance, l.monthly, l.starts, l.is_active FROM staff_loans l JOIN employees e ON e.id = l.employee_id
             ORDER BY (l.is_active AND coalesce(l.balance, 1) > 0) DESC, e.staff_no, l.created_at`,
          )
        ).rows,
    );
  }
  @Post()
  give(@Org() ctx: Ctx, @Body(new Zod(New as z.ZodType<NewLoan>)) b: NewLoan) {
    return this.db.run(ctx, async (tx) => {
      const run = () => this.loans.give(tx, ctx, b);
      if (!OURS.includes(b.kind)) return run();
      const name = (await tx.query('SELECT name FROM employees WHERE id = $1', [b.employeeId])).rows[0]?.name;
      return gate(tx, ctx, { kind: 'loan', area: 'payroll', amount: dec(b.total!), summary: `${b.name} to ${name}`, payload: b }, run);
    });
  }
  @Put(':id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Change)) b: z.infer<typeof Change>) {
    return this.db.run(ctx, async (tx) => {
      const l = await this.loans.lock(tx, id);
      await tx.query('UPDATE staff_loans SET name = $2, reference = $3, monthly = $4, is_active = $5 WHERE id = $1', [
        id,
        b.name,
        b.reference,
        b.monthly,
        b.isActive,
      ]);
      await audit(tx, ctx, 'changed a deduction of', 'employee', id, { number: `${l.person}, ${b.name}` });
      return { id };
    });
  }
  @Post(':id/repay')
  repay(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Repay)) b: z.infer<typeof Repay>) {
    return this.db.run(ctx, (tx) => this.loans.repay(tx, ctx, id, b));
  }
  @Post(':id/cancel')
  cancel(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, (tx) => this.loans.cancel(tx, ctx, id, b.date));
  }
}
