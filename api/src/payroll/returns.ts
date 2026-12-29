import { BadRequestException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Needs } from '../common/access';
import { csv, sendFile, xlsx } from '../common/files';
import { Org, Zod } from '../common/http';
import { dec, Decimal, str, sum } from '../common/money';
import { Ctx, Db, Tx } from '../db/db.service';
import { p9Pdf } from '../mail/kenya-pdf';
import { ratesFor } from './rates';

/** The last word is taken as the surname. Forms want the two apart, but people type their name in one box. */
export const names = (n: string) => {
  const w = n.trim().split(/\s+/);
  return { surname: w.at(-1)!, others: w.slice(0, -1).join(' ') };
};
/** 0712 345 678, +254712345678 and 254712345678 all become 254712345678, which is what M-Pesa uses. */
export function phone(s: string | null) {
  const m = /(?:\+?254|0)?([17]\d{8})(?!\d)/.exec((s ?? '').replace(/[\s()-]/g, ''));
  return m ? `254${m[1]}` : null;
}
const zYear = z.object({ year: z.coerce.number().int().min(2025).max(2100) });
const KINDS = ['paye', 'nssf', 'sha', 'helb', 'bank', 'mpesa'] as const;

@Needs('payroll')
@Controller('payroll')
export class ReturnsController {
  constructor(private readonly db: Db) {}

  /**
   * Files for the monthly returns and for paying people.
   * HELB: who paid what, to copy into the template its employer portal gives you. NSSF: the eight columns of its payroll template. SHA: the details its employer portal asks for. PAYE: the fields of sheet B in KRA's simplified return, in its order.
   */
  @Get('runs/:id/files/:kind')
  async file(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind', new Zod(z.enum(KINDS))) kind: (typeof KINDS)[number],
    @Res() res: Response,
  ) {
    const { run, slips } = await this.db.run(ctx, async (tx) => ({
      run: (await tx.query('SELECT * FROM payroll_runs WHERE id = $1', [id])).rows[0],
      slips: (await tx.query(`SELECT * FROM payslips WHERE run_id = $1 ORDER BY employee->>'staff_no'`, [id])).rows,
    }));
    if (!run) throw new NotFoundException('Payroll not found.');
    if (run.status !== 'posted') throw new BadRequestException('Post the payroll first, so these files match your books.');
    const month = run.period.slice(0, 7),
      send = (name: string, body: Buffer | string) => sendFile(res, name, body);
    if (kind === 'nssf')
      return send(
        `nssf-${month}.xlsx`,
        xlsx('Sheet1', [
          ['Payroll Number', 'Surname', 'Other Names', 'ID Number', 'KRA PIN', 'NSSF Number', 'Gross Pay', 'Voluntary Contribution'],
          ...slips
            .filter((s) => s.employee.pays_nssf)
            .map((s) => {
              const n = names(s.employee.name),
                e = s.employee;
              return [e.staff_no, n.surname, n.others, e.id_number, e.kra_pin, e.nssf_no, Number(s.gross), 0];
            }),
        ]),
      );
    if (kind === 'sha')
      return send(
        `sha-${month}.xlsx`,
        xlsx('Sheet1', [
          ['Payroll Number', 'Surname', 'Other Names', 'ID Number', 'KRA PIN', 'SHA Number', 'Gross Pay', 'Contribution'],
          ...slips.map((s) => {
            const n = names(s.employee.name),
              e = s.employee;
            return [e.staff_no, n.surname, n.others, e.id_number, e.kra_pin, e.sha_no, Number(s.gross), Number(s.shif)];
          }),
        ]),
      );
    if (kind === 'paye')
      return send(
        `paye-sheet-b-${month}.csv`,
        csv([
          [
            'PIN of employee',
            'Name',
            'Residential status',
            'Person with disability',
            'Total cash pay',
            'Car benefit',
            'Meals',
            'Non-cash benefits',
            'Housing',
            'Other benefits',
            'SHIF',
            'NSSF and pension',
            'Post-retirement medical fund',
            'Mortgage interest',
            'Housing Levy',
            'Personal relief',
            'Insurance relief',
            'PAYE',
          ],
          ...slips.map((s) => {
            const c = card(s, run.period);
            return [
              s.employee.kra_pin ?? 'MISSING',
              s.employee.name,
              'Resident',
              dec(s.exempt).isZero() ? 'No' : 'Yes',
              s.gross,
              0,
              0,
              0,
              0,
              0,
              s.shif,
              c.E,
              0,
              0,
              s.ahl,
              c.M,
              c.N,
              s.paye,
            ];
          }),
        ]),
      );
    if (kind === 'helb') {
      const loans = new Map(
        (await this.db.run(ctx, (tx) => tx.query(`SELECT id, reference FROM staff_loans WHERE kind = 'helb'`))).rows.map((l) => [
          l.id,
          l.reference,
        ]),
      );
      const rows = slips.flatMap((s) =>
        s.items
          .filter((i: any) => loans.has(i.loanId))
          .map((i: any) => [s.employee.id_number, s.employee.name, s.employee.staff_no, loans.get(i.loanId), i.amount]),
      );
      if (!rows.length) throw new BadRequestException('Nobody on this payroll pays HELB.');
      return send(`helb-${month}.csv`, csv([['ID Number', 'Name', 'Staff Number', 'Loan Number', 'Amount'], ...rows]));
    }
    const paid = slips.filter((s) => s.employee.pay_method === kind && dec(s.net).greaterThan(0));
    if (!paid.length)
      throw new BadRequestException(
        kind === 'mpesa' ? 'Nobody on this payroll is paid by M-Pesa.' : 'Nobody on this payroll is paid by bank.',
      );
    if (kind === 'bank')
      return send(
        `salaries-bank-${month}.csv`,
        csv([
          ['Name', 'Bank details', 'Amount', 'Reference'],
          ...paid.map((s) => [s.employee.name, s.employee.pay_details, s.net, `Salary ${month}`]),
        ]),
      );
    const wrong = paid.filter((s) => !phone(s.employee.pay_details)).map((s) => s.employee.name);
    if (wrong.length) throw new BadRequestException(`Add a phone number under pay details for ${wrong.join(', ')}.`);
    return send(
      `salaries-mpesa-${month}.csv`,
      csv([
        ['Phone number', 'Name', 'Amount', 'Reference'],
        ...paid.map((s) => [phone(s.employee.pay_details), s.employee.name, s.net, `Salary ${month}`]),
      ]),
    );
  }

  private async cards(tx: Tx, year: number, employee?: string) {
    const slips = (
      await tx.query(
        `SELECT s.*, r.period FROM payslips s JOIN payroll_runs r ON r.id = s.run_id WHERE r.status = 'posted' AND r.period BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR s.employee_id = $3) ORDER BY r.period`,
        [`${year}-01-01`, `${year}-12-01`, employee ?? null],
      )
    ).rows;
    return [...new Set(slips.map((s) => s.employee_id as string))]
      .map((id) => {
        const own = slips.filter((s) => s.employee_id === id),
          e = own.at(-1).employee;
        const months = Array.from({ length: 12 }, (_, i) => {
          const p = `${year}-${String(i + 1).padStart(2, '0')}-01`,
            s = own.find((x) => x.period === p),
            name = new Date(`${p}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' });
          if (!s) return { name, cells: Array<string>(17).fill('') };
          const c = card(s, p);
          return { name, cells: [c.A, '0', '0', c.D, c.E1, c.E2, c.E3, c.F, c.G, '0', '0', c.J, c.K, c.L, c.M, c.N, c.O] };
        });
        const totals = Array.from({ length: 17 }, (_, i) => str(sum(months.map((m) => m.cells[i] || '0'))));
        return { id, staff_no: e.staff_no, name: e.name, kra_pin: e.kra_pin, ...names(e.name), months, totals, count: own.length };
      })
      .sort((a, b) => a.staff_no.localeCompare(b.staff_no, 'en', { numeric: true }));
  }
  @Get('p9')
  p9(@Org() ctx: Ctx, @Query(new Zod(zYear)) q: { year: number }) {
    return this.db.run(ctx, async (tx) =>
      (await this.cards(tx, q.year)).map(({ months: _, ...e }) => ({
        ...e,
        gross: e.totals[3],
        chargeable: e.totals[12],
        tax: e.totals[16],
      })),
    );
  }
  @Get('p9/:employee/pdf')
  async p9Pdf(
    @Org() ctx: Ctx,
    @Param('employee', ParseUUIDPipe) id: string,
    @Query(new Zod(zYear)) q: { year: number },
    @Res() res: Response,
  ) {
    const { org, e } = await this.db.run(ctx, async (tx) => ({
      org: (await tx.query('SELECT * FROM organizations WHERE id = $1', [ctx.orgId])).rows[0],
      e: (await this.cards(tx, q.year, id))[0],
    }));
    if (!e) throw new NotFoundException('There is no posted pay for this person in that year.');
    sendFile(res, `p9-${q.year}.pdf`, await p9Pdf(org, q.year, e));
  }
}

/** One payslip as a line of the P9 card. K and O always equal the payslip, because they are the same sums in another order. */
export function card(s: any, period: string) {
  const r = ratesFor(period),
    E1 = dec(s.gross).times('0.3').toDecimalPlaces(2),
    E2 = dec(s.nssf).plus(s.pension),
    E3 = dec(r.pensionMax),
    D = dec(s.gross),
    K = dec(s.taxable);
  const J = D.minus(K).minus(s.exempt ?? '0'), // the disability exemption comes off after J, before K
    E = J.minus(s.ahl).minus(s.shif),
    relief = dec(s.relief),
    M = Decimal.min(relief, s.employee.personal_relief ? r.personalRelief : 0);
  const f = (v: Decimal | string) => str(dec(v));
  return {
    A: f(D),
    D: f(D),
    E1: f(E1),
    E2: f(E2),
    E3: f(E3),
    E: f(E),
    F: f(s.ahl),
    G: f(s.shif),
    J: f(J),
    K: f(K),
    L: f(s.tax),
    M: f(M),
    N: f(relief.minus(M)),
    O: f(s.paye),
  };
}
