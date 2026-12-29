import { BadRequestException, Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { verifyPassword } from '../auth/passwords';
import { csv, sendFile, zip } from '../common/files';
import { EvenUnpaid, Org, OwnerOnly, Zod } from '../common/http';
import { Limits } from '../common/limits';
import { audit, Ctx, Db } from '../db/db.service';

/** One spreadsheet for each. Keys, codes and links that open things are left out on purpose. */
const SHEETS: Record<string, string> = {
  accounts: 'SELECT code, name, type, subtype, is_active, id FROM accounts ORDER BY code',
  customers_and_suppliers: 'SELECT kind, name, email, phone, tax_pin, address, id FROM contacts ORDER BY kind, name',
  journal: `SELECT e.entry_no, e.entry_date, e.memo, e.source_type, a.code AS account_code, a.name AS account, l.debit, l.credit, c.name AS contact, e.created_at FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id LEFT JOIN contacts c ON c.id = l.contact_id ORDER BY e.entry_no, l.line_no`,
  documents: `SELECT d.kind, d.number, d.status, c.name AS contact, d.issue_date, d.due_date, d.reference, d.currency, d.fx_rate, d.subtotal, d.tax_total, d.total, d.amount_paid, d.etims_no, d.notes, d.id FROM documents d JOIN contacts c ON c.id = d.contact_id ORDER BY d.kind, d.issue_date, d.number`,
  document_lines: `SELECT d.kind, d.number, l.line_no, l.description, l.quantity, l.unit_price, l.tax_rate, l.net, l.tax, a.code AS account_code, d.id AS document_id FROM document_lines l JOIN documents d ON d.id = l.document_id JOIN accounts a ON a.id = l.account_id ORDER BY d.kind, d.number, l.line_no`,
  payments: `SELECT p.kind, p.number, p.status, c.name AS contact, p.payment_date, p.method, p.reference, p.currency, p.amount, p.wht, p.vat_withheld FROM payments p JOIN contacts c ON c.id = p.contact_id ORDER BY p.payment_date, p.number`,
  expenses:
    'SELECT number, status, expense_date, payee, supplier_pin, description, reference, etims_no, net, tax, total FROM expenses ORDER BY expense_date, number',
  products: 'SELECT sku, name, kind, sale_price, purchase_price, quantity, value, reorder_level, is_active FROM items ORDER BY name',
  bank_lines: `SELECT a.name AS account, b.line_date, b.description, b.reference, b.amount FROM bank_lines b JOIN accounts a ON a.id = b.account_id ORDER BY a.name, b.line_date`,
  employees:
    'SELECT staff_no, name, id_number, kra_pin, nssf_no, sha_no, job_title, start_date, end_date, basic, pay_method, pay_details, leave_days FROM employees ORDER BY staff_no',
  payslips: `SELECT r.period, r.status, s.employee->>'staff_no' AS staff_no, s.employee->>'name' AS name, s.basic, s.gross, s.nssf, s.shif, s.ahl, s.pension, s.taxable, s.paye, s.deductions, s.reimbursed, s.net, s.employer_nssf, s.employer_ahl, s.nita FROM payslips s JOIN payroll_runs r ON r.id = s.run_id ORDER BY r.period, 3`,
  branches: 'SELECT name, address, is_active FROM locations ORDER BY name',
  stock_moves: `SELECT i.sku, i.name, m.move_date, m.quantity, m.value, m.note, coalesce(l.name, 'Main store') AS branch, m.batch, m.expires_on FROM stock_moves m JOIN items i ON i.id = m.item_id LEFT JOIN locations l ON l.id = m.location_id ORDER BY m.id`,
  assets:
    'SELECT number, name, serial, bought_on, cost, residual, method, months, percent, opening, depreciated, status, sold_on, sold_for FROM assets ORDER BY number',
  staff_loans:
    'SELECT e.staff_no, e.name AS employee, l.kind, l.name, l.reference, l.total, l.balance, l.monthly, l.starts, l.is_active FROM staff_loans l JOIN employees e ON e.id = l.employee_id ORDER BY e.staff_no, l.created_at',
  till_shifts:
    'SELECT t.name AS till, h.opened_at, h.closed_at, h.float, h.paid_out, h.expected, h.counted, h.note FROM till_shifts h JOIN tills t ON t.id = h.till_id ORDER BY h.opened_at',
  leave:
    'SELECT e.name, l.kind, l.starts, l.ends, l.days, l.note FROM leave_entries l JOIN employees e ON e.id = l.employee_id ORDER BY l.starts',
  leave_requests:
    'SELECT e.name, r.kind, r.starts, r.ends, r.days, r.note, r.status, r.answer, r.created_at FROM leave_requests r JOIN employees e ON e.id = r.employee_id ORDER BY r.created_at',
  projects:
    'SELECT p.name, c.name AS customer, p.status, p.priority, p.due_on, p.budget, p.hours_planned, p.hourly_rate, p.about FROM projects p LEFT JOIN contacts c ON c.id = p.contact_id ORDER BY p.name',
  hours:
    'SELECT p.name AS project, u.name AS person, t.worked_on, t.minutes, t.note, t.billable, d.number AS invoice FROM time_entries t JOIN projects p ON p.id = t.project_id JOIN users u ON u.id = t.user_id LEFT JOIN documents d ON d.id = t.document_id ORDER BY t.worked_on, t.created_at',
  people_to_contact:
    'SELECT c.kind, c.name AS contact, p.name, p.job, p.phone, p.email FROM contact_people p JOIN contacts c ON c.id = p.contact_id ORDER BY c.name, p.name',
  notes:
    'SELECT c.kind, c.name AS contact, n.created_at, u.name AS person, n.body, n.follow_up, n.done_at FROM contact_notes n JOIN contacts c ON c.id = n.contact_id JOIN users u ON u.id = n.created_by ORDER BY n.created_at',
  activity: 'SELECT a.at, u.name AS person, a.action, a.entity, a.details FROM audit_log a JOIN users u ON u.id = a.user_id ORDER BY a.id',
};

@OwnerOnly()
@Controller('export')
export class ExportController {
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
  ) {}
  /** Everything the business has, for its own safe keeping. The password is asked for again, because this is the whole business in one file. */
  @EvenUnpaid()
  @OwnerOnly()
  @Post()
  async all(@Org() ctx: Ctx, @Body(new Zod(z.object({ password: z.string().max(200) }))) b: { password: string }, @Res() res: Response) {
    this.limits.use(`change:${ctx.userId}`, 10, 900);
    this.limits.use(`export:${ctx.orgId}`, 6, 3600, 'This was downloaded several times already.');
    const u = (await this.db.pool.query('SELECT password_hash FROM users WHERE id = $1', [ctx.userId])).rows[0];
    if (!(await verifyPassword(b.password, u.password_hash))) throw new BadRequestException('Your password is not right.');
    const files = await this.db.run(ctx, async (tx) => {
      const out: Record<string, string> = {},
        plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v && typeof v === 'object' ? JSON.stringify(v) : v);
      for (const [name, sql] of Object.entries(SHEETS)) {
        const r = await tx.query(sql);
        out[`${name}.csv`] = csv([r.fields.map((f) => f.name), ...r.rows.map((x) => r.fields.map((f) => plain(x[f.name])))]);
      }
      out['README.txt'] =
        'Your business data from Hesabu. Each file opens in Excel or Google Sheets.\r\nReceipt photos and other files are not included. This file holds salaries and customer details, so keep it somewhere private.\r\n';
      await audit(tx, ctx, 'downloaded', 'all data', null);
      return out;
    });
    sendFile(res, `hesabu-${new Date().toISOString().slice(0, 10)}.zip`, zip(files));
  }
}
