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
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Needs } from '../common/access';
import { gate } from '../common/gate';
import { csv, sendFile } from '../common/files';
import { Org, zDate, zId, zMoney, zName, Zod, zOptional, zText, zVoid } from '../common/http';
import { dec, Decimal, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Ledger, Line } from '../ledger/ledger';
import { payslipPdf } from './payslip-pdf';
import { Loans } from './loans';
import { CHECKED_THROUGH, computePayslip, ratesFor, withOvertime } from './rates';

const zPin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([A-Z]\d{9}[A-Z])?$/, 'A KRA PIN looks like A123456789B')
  .nullish()
  .transform((v) => v || null);
const Items = z
  .array(
    z
      .object({
        kind: z.enum(['earning', 'absence', 'reimbursement', 'pension', 'deduction']),
        name: zName(80),
        amount: zMoney.default('0'),
        hours: zMoney.optional(),
        times: z.enum(['1.5', '2']).optional(),
        loanId: zId.optional(),
      })
      .refine((i) => !i.hours || i.kind === 'earning', 'Overtime is an earning')
      .refine((i) => !i.loanId || i.kind === 'deduction', 'A loan is a deduction'),
  )
  .max(50);
const Employee = z
  .object({
    staffNo: zText(20),
    name: zName(120),
    idNumber: zOptional(20),
    kraPin: zPin,
    nssfNo: zOptional(30),
    shaNo: zOptional(30),
    jobTitle: zOptional(80),
    startDate: zDate,
    endDate: zDate.nullable(),
    basic: zMoney,
    personalRelief: z.boolean(),
    paysNssf: z.boolean(),
    insurancePremium: zMoney,
    taxExempt: zMoney.default('0'),
    exemptCertificate: zOptional(60),
    exemptUntil: zDate.nullish(),
    payMethod: z.enum(['bank', 'mpesa', 'cash']),
    payDetails: zOptional(200),
    /** Their own sign-in, so they can see their payslips and ask for leave. Left alone when not sent. */
    userId: zId.nullish(),
    items: Items.refine((l) => l.every((i) => i.kind !== 'absence'), 'Add unpaid time to the month it happened in').refine(
      (l) => l.every((i) => !i.hours && !i.loanId),
      'Add overtime to the month it happened in, and loans under Loans and deductions',
    ),
  })
  .refine((e) => !e.endDate || e.endDate >= e.startDate, 'The last day cannot be before the first');
type EmployeeInput = z.infer<typeof Employee>;
const NewRun = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12'), wageAccountId: zId });
const Slip = z.object({ basic: zMoney, items: Items });

const FIELDS = [
  'gross',
  'nssf',
  'shif',
  'ahl',
  'pension',
  'exempt',
  'taxable',
  'tax',
  'relief',
  'paye',
  'deductions',
  'reimbursed',
  'net',
  'employer_nssf',
  'employer_ahl',
  'nita',
] as const;
const monthEnd = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

@Injectable()
export class Payroll {
  constructor(
    private readonly ledger: Ledger,
    private readonly loans: Loans,
  ) {}

  async lock(tx: Tx, id: string) {
    const r = (await tx.query('SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw new NotFoundException('Payroll not found.');
    return r;
  }
  async lockDraft(tx: Tx, id: string) {
    const r = await this.lock(tx, id);
    if (r.status !== 'draft') throw new ConflictException('This payroll is already posted.');
    return r;
  }

  private compute(e: any, basic: string, items: any[], period: string) {
    try {
      return computePayslip(
        {
          basic,
          items,
          personalRelief: e.personal_relief,
          paysNssf: e.pays_nssf,
          insurancePremium: e.insurance_premium,
          taxExempt: !e.exempt_until || e.exempt_until >= period ? (e.tax_exempt ?? '0') : '0',
        },
        ratesFor(period),
      );
    } catch (x: any) {
      throw new BadRequestException(`${e.name}: ${x.message}`);
    }
  }

  async fill(tx: Tx, ctx: Ctx, run: any) {
    const people = (
      await tx.query('SELECT * FROM employees WHERE start_date <= $2 AND (end_date IS NULL OR end_date >= $1) ORDER BY staff_no', [
        run.period,
        monthEnd(run.period),
      ])
    ).rows;
    if (!people.length) throw new BadRequestException('Nobody was employed in that month. Add employees first.');
    for (const e of people) {
      const { items: usual, created_at, org_id, user_id, ...copy } = e,
        items = [...usual, ...(await this.loans.due(tx, e.id, run.period))];
      const c = this.compute(e, e.basic, items, run.period);
      await tx.query(
        `INSERT INTO payslips (org_id, run_id, employee_id, employee, basic, items, ${FIELDS.join(', ')}) VALUES ($1,$2,$3,$4,$5,$6,${FIELDS.map((_, i) => `$${i + 7}`).join(',')})`,
        [ctx.orgId, run.id, e.id, JSON.stringify(copy), e.basic, JSON.stringify(items), ...FIELDS.map((f) => c[f])],
      );
    }
  }

  async edit(tx: Tx, ctx: Ctx, runId: string, slipId: string, b: z.infer<typeof Slip>) {
    const run = await this.lockDraft(tx, runId);
    const s = (await tx.query('SELECT * FROM payslips WHERE id = $1 AND run_id = $2', [slipId, runId])).rows[0];
    if (!s) throw new NotFoundException('Payslip not found.');
    const loans = new Set(b.items.flatMap((i) => i.loanId ?? []));
    if (loans.size) {
      const own = await tx.query('SELECT 1 FROM staff_loans WHERE id = ANY($1) AND employee_id = $2', [[...loans], s.employee_id]);
      if (own.rowCount !== loans.size) throw new BadRequestException('That loan belongs to someone else.');
    }
    const items = withOvertime(b.basic, b.items),
      c = this.compute(s.employee, b.basic, items, run.period);
    await tx.query(`UPDATE payslips SET basic = $2, items = $3, ${FIELDS.map((f, i) => `${f} = $${i + 4}`).join(', ')} WHERE id = $1`, [
      slipId,
      b.basic,
      JSON.stringify(items),
      ...FIELDS.map((f) => c[f]),
    ]);
    await audit(tx, ctx, 'edited', 'payslip', slipId, { number: s.employee.name });
  }

  async totals(tx: Tx, runId: string): Promise<Record<(typeof FIELDS)[number], Decimal>> {
    const t = (
      await tx.query(`SELECT ${FIELDS.map((f) => `coalesce(sum(${f}),0) AS ${f}`).join(', ')} FROM payslips WHERE run_id = $1`, [runId])
    ).rows[0];
    return Object.fromEntries(FIELDS.map((f) => [f, dec(t[f])])) as any;
  }

  async post(tx: Tx, ctx: Ctx, id: string) {
    const run = await this.lockDraft(tx, id);
    await this.ledger.checkAccounts(
      tx,
      [run.wage_account_id],
      (a) => a.type === 'expense' && !a.system_key,
      'Choose an active expense account for wages.',
    );
    const t = await this.totals(tx, id);
    if (t.gross.isZero()) throw new BadRequestException('There is no pay to post.');
    const own = await this.loans.apply(tx, id, 1);
    const key = (k: any) => this.ledger.systemAccount(tx, k);
    const lines: Line[] = [
      { accountId: run.wage_account_id, debit: t.gross.plus(t.reimbursed), description: 'Gross pay and refunds of expenses' },
      {
        accountId: await key('payroll_cost'),
        debit: t.employer_nssf.plus(t.employer_ahl).plus(t.nita),
        description: 'Employer NSSF, Housing Levy and NITA',
      },
      { accountId: await key('paye'), credit: t.paye },
      { accountId: await key('nssf'), credit: t.nssf.plus(t.employer_nssf) },
      { accountId: await key('shif'), credit: t.shif },
      { accountId: await key('ahl'), credit: t.ahl.plus(t.employer_ahl) },
      { accountId: await key('nita'), credit: t.nita },
      { accountId: await key('payroll_other'), credit: t.pension.plus(t.deductions).minus(own) },
      { accountId: await key('staff_loans'), credit: own },
      { accountId: await key('wages'), credit: t.net },
    ];
    const label = run.period.slice(0, 7);
    const entryId = await this.ledger.post(tx, ctx, {
      date: monthEnd(run.period),
      memo: `Payroll ${label}`,
      sourceType: 'payroll',
      sourceId: id,
      lines,
    });
    await tx.query(`UPDATE payroll_runs SET status = 'posted', entry_id = $2 WHERE id = $1`, [id, entryId]);
    await audit(tx, ctx, 'posted', 'payroll', id, { number: label });
    return { id };
  }

  async void(tx: Tx, ctx: Ctx, id: string, date: string) {
    const run = await this.lock(tx, id);
    if (run.status !== 'posted') throw new ConflictException('Only a posted payroll can be voided.');
    // Once wages or taxes from it are paid, cancelling it would leave the books saying you are owed money.
    const lines = (
      await tx.query(
        `SELECT l.account_id, l.credit, a.name FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = $1 AND a.type = 'liability' ORDER BY a.id`,
        [run.entry_id],
      )
    ).rows;
    await tx.query('SELECT 1 FROM accounts WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE', [lines.map((l) => l.account_id)]);
    for (const l of lines) {
      const owed = dec(
        (await tx.query('SELECT coalesce(sum(credit - debit),0) AS v FROM journal_lines WHERE account_id = $1', [l.account_id])).rows[0].v,
      );
      if (owed.lessThan(l.credit))
        throw new ConflictException(`Some of ${l.name} has been paid already. Reverse that payment in the journal first.`);
    }
    await this.loans.apply(tx, id, -1);
    await this.ledger.reverse(tx, ctx, run.entry_id, date);
    await tx.query(`UPDATE payroll_runs SET status = 'void' WHERE id = $1`, [id]);
    await audit(tx, ctx, 'voided', 'payroll', id, { number: run.period.slice(0, 7) });
    return { id };
  }
}

/** Salaries are private, so people with view-only access cannot see any of this. */
@Needs('payroll')
@Controller('payroll')
export class PayrollController {
  constructor(
    private readonly db: Db,
    private readonly payroll: Payroll,
  ) {}

  @Get('employees')
  employees(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT e.*, (SELECT json_agg(json_build_object('id', f.id, 'filename', f.filename) ORDER BY f.created_at) FROM attachments f WHERE f.employee_id = e.id) AS files
             FROM employees e ORDER BY e.end_date IS NOT NULL, e.staff_no`,
          )
        ).rows,
    );
  }
  /** Links an employee to someone who already has access to this business. */
  private async signIn(tx: Tx, ctx: Ctx, id: string, userId: string | null | undefined) {
    if (userId === undefined) return;
    if (userId && !(await tx.query('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2', [ctx.orgId, userId])).rowCount)
      throw new BadRequestException('Add that person under Settings, People first.');
    if (userId && (await tx.query('SELECT 1 FROM employees WHERE user_id = $1 AND id <> $2', [userId, id])).rowCount)
      throw new ConflictException('That sign-in already belongs to another employee.');
    await tx.query('UPDATE employees SET user_id = $2 WHERE id = $1', [id, userId]);
  }

  private values(b: EmployeeInput) {
    return [
      b.staffNo,
      b.name,
      b.idNumber,
      b.kraPin,
      b.nssfNo,
      b.shaNo,
      b.jobTitle,
      b.startDate,
      b.endDate,
      b.basic,
      b.personalRelief,
      b.paysNssf,
      b.insurancePremium,
      b.payMethod,
      b.payDetails,
      JSON.stringify(b.items),
      b.taxExempt,
      b.exemptCertificate,
      b.exemptUntil ?? null,
    ];
  }
  @Post('employees')
  add(@Org() ctx: Ctx, @Body(new Zod(Employee as z.ZodType<EmployeeInput>)) b: EmployeeInput) {
    return this.db.run(ctx, async (tx) => {
      const {
        rows: [e],
      } = await tx.query(
        `INSERT INTO employees (org_id, staff_no, name, id_number, kra_pin, nssf_no, sha_no, job_title, start_date, end_date, basic, personal_relief, pays_nssf, insurance_premium, pay_method, pay_details, items, tax_exempt, exempt_certificate, exempt_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [ctx.orgId, ...this.values(b)],
      );
      await this.signIn(tx, ctx, e.id, b.userId);
      await audit(tx, ctx, 'added', 'employee', e.id, { number: b.staffNo });
      return e;
    });
  }
  @Put('employees/:id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Employee as z.ZodType<EmployeeInput>)) b: EmployeeInput) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        `UPDATE employees SET staff_no=$2, name=$3, id_number=$4, kra_pin=$5, nssf_no=$6, sha_no=$7, job_title=$8, start_date=$9, end_date=$10, basic=$11, personal_relief=$12, pays_nssf=$13,
           insurance_premium=$14, pay_method=$15, pay_details=$16, items=$17, tax_exempt=$18, exempt_certificate=$19, exempt_until=$20 WHERE id=$1`,
        [id, ...this.values(b)],
      );
      if (!r.rowCount) throw new NotFoundException('Employee not found.');
      await this.signIn(tx, ctx, id, b.userId);
      await audit(tx, ctx, 'updated', 'employee', id, { number: b.staffNo });
      return { id };
    });
  }

  @Get('runs')
  runs(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT r.id, r.period, r.status, count(p.id)::int AS people, coalesce(sum(p.gross),0)::numeric(18,2) AS gross, coalesce(sum(p.paye),0)::numeric(18,2) AS paye, coalesce(sum(p.net),0)::numeric(18,2) AS net,
              coalesce(sum(p.gross + p.reimbursed + p.employer_nssf + p.employer_ahl + p.nita),0)::numeric(18,2) AS cost
       FROM payroll_runs r LEFT JOIN payslips p ON p.run_id = r.id GROUP BY r.id ORDER BY r.period DESC, r.created_at DESC LIMIT 120`,
          )
        ).rows,
    );
  }
  @Post('runs')
  start(@Org() ctx: Ctx, @Body(new Zod(NewRun)) b: z.infer<typeof NewRun>) {
    ratesFor(b.period);
    return this.db.run(ctx, async (tx) => {
      if ((await tx.query(`SELECT 1 FROM payroll_runs WHERE period = $1 AND status <> 'void'`, [`${b.period}-01`])).rowCount)
        throw new ConflictException('There is already a payroll for that month.');
      const {
        rows: [r],
      } = await tx.query('INSERT INTO payroll_runs (org_id, period, wage_account_id, created_by) VALUES ($1,$2,$3,$4) RETURNING *', [
        ctx.orgId,
        `${b.period}-01`,
        b.wageAccountId,
        ctx.userId,
      ]);
      await this.payroll.fill(tx, ctx, r);
      await audit(tx, ctx, 'started', 'payroll', r.id, { number: b.period });
      return { id: r.id };
    });
  }
  @Get('runs/:id')
  run(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = (await tx.query('SELECT * FROM payroll_runs WHERE id = $1', [id])).rows[0];
      if (!r) throw new NotFoundException('Payroll not found.');
      const slips = (await tx.query(`SELECT * FROM payslips WHERE run_id = $1 ORDER BY employee->>'staff_no'`, [id])).rows;
      const totals = Object.fromEntries(FIELDS.map((f) => [f, str(sum(slips.map((s) => s[f])))]));
      return { ...r, slips, totals, ratesNeedChecking: r.period.slice(0, 7) > CHECKED_THROUGH };
    });
  }
  @Put('runs/:id/payslips/:slip')
  edit(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('slip', ParseUUIDPipe) slip: string,
    @Body(new Zod(Slip as z.ZodType<z.infer<typeof Slip>>)) b: z.infer<typeof Slip>,
  ) {
    return this.db.run(ctx, async (tx) => {
      await this.payroll.edit(tx, ctx, id, slip, b);
      return { id: slip };
    });
  }
  /** Starts the draft again from the employee records, dropping any edits. */
  @Post('runs/:id/refresh')
  refresh(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.payroll.lockDraft(tx, id);
      await tx.query('DELETE FROM payslips WHERE run_id = $1', [id]);
      await this.payroll.fill(tx, ctx, r);
      return { id };
    });
  }
  @Post('runs/:id/post')
  post(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const run = await this.payroll.lockDraft(tx, id),
        amount = (await this.payroll.totals(tx, id)).net;
      if (
        (await tx.query(`SELECT 1 FROM approval_requests WHERE status = 'waiting' AND kind = 'payroll' AND payload->>'id' = $1`, [id]))
          .rowCount
      )
        throw new ConflictException('This payroll is already waiting for approval.');
      return gate(
        tx,
        ctx,
        { kind: 'payroll', area: 'payroll', amount, summary: `Payroll ${run.period.slice(0, 7)}, net pay`, payload: { id } },
        () => this.payroll.post(tx, ctx, id),
      );
    });
  }
  @Post('runs/:id/void')
  void(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, (tx) => this.payroll.void(tx, ctx, id, b.date));
  }
  @HttpCode(204)
  @Delete('runs/:id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await this.payroll.lockDraft(tx, id);
      await tx.query('DELETE FROM payroll_runs WHERE id = $1', [id]);
      await audit(tx, ctx, 'deleted draft', 'payroll', id, { number: r.period.slice(0, 7) });
    });
  }

  @Get('runs/:id/payslips/:slip/pdf')
  async pdf(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('slip', ParseUUIDPipe) slip: string, @Res() res: Response) {
    const d = await this.db.run(ctx, async (tx) => ({
      run: (await tx.query('SELECT * FROM payroll_runs WHERE id = $1', [id])).rows[0],
      slip: (await tx.query('SELECT * FROM payslips WHERE id = $1 AND run_id = $2', [slip, id])).rows[0],
      org: (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0],
    }));
    if (!d.run || !d.slip) throw new NotFoundException('Payslip not found.');
    const file = await payslipPdf(d.org, d.run, d.slip);
    sendFile(res, 'payslip.pdf', file);
  }

  /** All the figures needed to fill in the PAYE, NSSF and SHA returns. */
  @Get('runs/:id/csv')
  async csv(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const slips = await this.db.run(
      ctx,
      async (tx) => (await tx.query(`SELECT * FROM payslips WHERE run_id = $1 ORDER BY employee->>'staff_no'`, [id])).rows,
    );
    if (!slips.length) throw new NotFoundException('Payroll not found.');
    const head = [
      'Staff number',
      'Name',
      'ID number',
      'KRA PIN',
      'NSSF number',
      'SHA number',
      'Basic pay',
      'Gross pay',
      'NSSF employee',
      'NSSF employer',
      'SHIF',
      'Housing Levy employee',
      'Housing Levy employer',
      'Pension',
      'Tax-free part (disability)',
      'Taxable pay',
      'Tax before relief',
      'Relief',
      'PAYE',
      'Other deductions',
      'Expenses refunded',
      'NITA',
      'Net pay',
      'Pay method',
      'Pay details',
    ];
    const rows = slips.map((s) => [
      s.employee.staff_no,
      s.employee.name,
      s.employee.id_number,
      s.employee.kra_pin,
      s.employee.nssf_no,
      s.employee.sha_no,
      s.basic,
      s.gross,
      s.nssf,
      s.employer_nssf,
      s.shif,
      s.ahl,
      s.employer_ahl,
      s.pension,
      s.exempt,
      s.taxable,
      s.tax,
      s.relief,
      s.paye,
      s.deductions,
      s.reimbursed,
      s.nita,
      s.net,
      s.employee.pay_method,
      s.employee.pay_details,
    ]);
    sendFile(res, 'payroll.csv', csv([head, ...rows]));
  }
}
