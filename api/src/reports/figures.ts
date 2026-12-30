import type { Calendar } from '../taxes/calendar';
import { allowed } from '../common/access';
import { dec, str, sum } from '../common/money';
import { Ctx, Tx } from '../db/db.service';

/** The sums behind the reports, the Home screen and the assistant. Each is worked out in one place, so they can never disagree. */
interface Row {
  id: string;
  code: string;
  name: string;
  type: string;
  subtype: string;
  net: string;
}

/** Every report is added up from the ledger, so reports can never disagree with each other. */
export async function balances(
  tx: Tx,
  from: string | null,
  to: string,
  project: string | null = null,
  location: string | null = null,
): Promise<Row[]> {
  return (
    await tx.query(
      `SELECT a.id, a.code, a.name, a.type, a.subtype, sum(l.debit - l.credit) AS net
     FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
     WHERE e.entry_date <= $1 AND ($2::date IS NULL OR e.entry_date >= $2) AND ($3::uuid IS NULL OR l.project_id = $3)
       AND ($4::text IS NULL OR coalesce(l.location_id::text, 'main') = $4)
     GROUP BY a.id HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.code`,
      [to, from, project, location],
    )
  ).rows;
}

/** One section of a report. sign = 1 for debit-natured accounts, -1 for credit-natured. */
export function section(rows: Row[], pick: (r: Row) => boolean, sign: 1 | -1) {
  const list = rows.filter(pick).map((r) => ({ id: r.id, code: r.code, name: r.name, amount: str(dec(r.net).times(sign)) }));
  return { rows: list, total: str(sum(list.map((r) => r.amount))) };
}

export function profitAndLoss(rows: Row[]) {
  const income = section(rows, (r) => r.type === 'income' && r.subtype !== 'other', -1);
  const costOfSales = section(rows, (r) => r.type === 'expense' && r.subtype === 'cost-of-sales', 1);
  const expenses = section(rows, (r) => r.type === 'expense' && r.subtype !== 'cost-of-sales', 1);
  const otherIncome = section(rows, (r) => r.type === 'income' && r.subtype === 'other', -1);
  const gross = dec(income.total).minus(costOfSales.total);
  return {
    income,
    costOfSales,
    grossProfit: str(gross),
    expenses,
    otherIncome,
    netProfit: str(gross.minus(expenses.total).plus(otherIncome.total)),
  };
}

/**
 * VAT charged, paid and withheld between two dates, from invoices, bills, expenses and payments.
 * byHand is what journals typed by hand added to VAT to pay. It is not in the figures, so whoever reads them has to be told. Paying KRA is not counted.
 */
export async function vatTotals(tx: Tx, from: string, to: string) {
  const r = (
    await tx.query(
      `SELECT coalesce(sum(l.credit - l.debit) FILTER (WHERE a.system_key = 'vat_output' AND e.source_type <> 'manual'), 0)::numeric(18,2) AS output,
            coalesce(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'vat_input' AND e.source_type <> 'manual'), 0)::numeric(18,2) AS input,
            coalesce(sum(l.debit - l.credit) FILTER (WHERE a.system_key = 'vat_wh_credit' AND e.source_type <> 'manual'), 0)::numeric(18,2) AS withheld,
            coalesce(sum(l.credit - l.debit) FILTER (WHERE a.system_key IN ('vat_output','vat_input','vat_wh_credit') AND e.source_type = 'manual'), 0)::numeric(18,2) AS by_hand
     FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id LEFT JOIN journal_entries o ON o.id = e.reversal_of
     WHERE e.entry_date BETWEEN $1 AND $2 AND NOT (e.source_type = 'manual' AND coalesce(o.memo, e.memo) LIKE 'VAT payment up to %')`,
      [from, to],
    )
  ).rows[0];
  return {
    output: r.output,
    input: r.input,
    withheld: r.withheld,
    net: str(dec(r.output).minus(r.input).minus(r.withheld)),
    byHand: r.by_hand,
  };
}

/** Who owes what, and how late it is, as it stood on any date. */
export async function agedDebt(tx: Tx, side: 'receivable' | 'payable', asOf: string) {
  const rows = (
    await tx.query(
      `WITH docs AS (
       SELECT d.id, d.kind, d.number, d.contact_id, d.issue_date, d.due_date, d.base_total AS total FROM documents d
       LEFT JOIN journal_entries r ON r.reversal_of = d.entry_id
       WHERE d.kind = ANY($2) AND d.entry_id IS NOT NULL AND d.issue_date <= $1 AND (r.id IS NULL OR r.entry_date > $1)
     ), settled AS (
       SELECT pa.document_id AS id, pa.base_amount AS amount FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
       LEFT JOIN journal_entries r ON r.reversal_of = p.entry_id WHERE p.payment_date <= $1 AND (r.id IS NULL OR r.entry_date > $1)
       UNION ALL SELECT x.id, ca.base_amount FROM credit_applications ca CROSS JOIN LATERAL (VALUES (ca.credit_id), (ca.invoice_id)) x(id)
       WHERE ca.applied_on <= $1 AND (ca.removed_on IS NULL OR ca.removed_on > $1)
     )
     SELECT d.id, d.kind, d.number, d.issue_date, d.due_date, c.id AS contact_id, c.name AS contact, $1::date - d.due_date AS days_late,
            (d.total - coalesce(sum(s.amount), 0)) * CASE WHEN d.kind IN ('credit_note','supplier_credit') THEN -1 ELSE 1 END AS open
     FROM docs d JOIN contacts c ON c.id = d.contact_id LEFT JOIN settled s ON s.id = d.id
     GROUP BY d.id, d.kind, d.number, d.issue_date, d.due_date, d.total, c.id, c.name
     HAVING d.total <> coalesce(sum(s.amount), 0) ORDER BY c.name, c.id, d.due_date, d.number`,
      [asOf, side === 'receivable' ? ['invoice', 'credit_note'] : ['bill', 'supplier_credit']],
    )
  ).rows;
  const bucket = (r: { kind: string; days_late: number }) =>
    ['credit_note', 'supplier_credit'].includes(r.kind) || r.days_late <= 0
      ? 0
      : r.days_late <= 30
        ? 1
        : r.days_late <= 60
          ? 2
          : r.days_late <= 90
            ? 3
            : 4;
  const add = (list: typeof rows) => ({
    buckets: [0, 1, 2, 3, 4].map((b) => str(sum(list.filter((r) => bucket(r) === b).map((r) => r.open)))),
    total: str(sum(list.map((r) => r.open))),
  });
  const contacts = [...new Set(rows.map((r) => r.contact_id as string))].map((id) => {
    const list = rows.filter((r) => r.contact_id === id);
    return { id, name: list[0].contact as string, ...add(list), documents: list };
  });
  return { contacts, ...add(rows) };
}

/** What is in each bank, till and cash box. */
export async function cashNow(tx: Tx, today: string): Promise<{ id: string; name: string; balance: string }[]> {
  return (
    await tx.query(
      `SELECT a.id, a.name, coalesce(sum(l.debit - l.credit) FILTER (WHERE e.entry_date <= $1), 0)::numeric(18,2) AS balance
     FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id LEFT JOIN journal_entries e ON e.id = l.entry_id
     WHERE a.subtype = 'bank' AND a.is_active GROUP BY a.id ORDER BY a.code`,
      [today],
    )
  ).rows;
}

/** What is waiting for a person, leaving out what they may not see. Each of these is a link on Home, and a problem in the list of clients. */
export async function waiting(tx: Tx, ctx: Ctx, calendar: Calendar, today: string, days = 7) {
  const todo = (
    await tx.query(
      `SELECT (SELECT count(*)::int FROM bank_lines b WHERE NOT b.is_ignored AND NOT EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id)) AS bank,
            (SELECT b.account_id FROM bank_lines b WHERE NOT b.is_ignored AND NOT EXISTS (SELECT 1 FROM bank_cleared c WHERE c.bank_line_id = b.id) GROUP BY b.account_id ORDER BY count(*) DESC LIMIT 1) AS bank_account,
            (SELECT count(*)::int FROM documents WHERE kind = 'invoice' AND status = 'draft') AS draft_invoices,
            (SELECT count(*)::int FROM documents WHERE kind = 'bill' AND status = 'draft') AS draft_bills,
            (SELECT count(*)::int FROM mpesa_receipts WHERE payment_id IS NULL AND NOT is_dismissed) AS mpesa,
            (SELECT count(*)::int FROM card_payments WHERE status = 'paid' AND is_live AND payment_id IS NULL AND NOT is_dismissed) AS cards,
            (SELECT count(*)::int FROM etims_submissions WHERE status = 'rejected') AS kra,
            (SELECT count(*)::int FROM etims_stock WHERE status = 'rejected') AS kra_stock,
            (SELECT count(*)::int FROM etims_purchases p JOIN etims_settings s ON s.environment = p.environment AND s.is_active AND s.sends_purchases WHERE p.status = 'rejected' OR (p.status = 'new' AND p.document_id IS NULL)) AS kra_purchases,
            (SELECT count(*)::int FROM recurring_invoices WHERE is_active AND last_error IS NOT NULL AND kind = 'invoice') AS recurring,
            (SELECT count(*)::int FROM recurring_invoices WHERE is_active AND last_error IS NOT NULL AND kind <> 'invoice') AS recurring_costs,
            (SELECT count(*)::int FROM items WHERE kind = 'stock' AND is_active AND quantity <= reorder_level) AS stock,
            (SELECT count(*)::int FROM (SELECT 1 FROM stock_moves WHERE expires_on <= $1::date + 30 GROUP BY item_id, location_id, batch, expires_on HAVING sum(quantity) > 0) x) AS expiring,
            (SELECT count(*)::int FROM approval_requests WHERE status = 'waiting' AND requested_by <> $2
               AND ($3 OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = $2 AND m.org_id = $4 AND m.can_approve))) AS approvals,
            (SELECT count(*)::int FROM documents q WHERE q.kind = 'quote' AND q.status = 'accepted' AND NOT EXISTS (SELECT 1 FROM documents i WHERE i.source_id = q.id AND i.kind = 'invoice' AND i.status <> 'void')) AS quotes,
            (SELECT count(*)::int FROM contact_notes WHERE done_at IS NULL AND follow_up <= $1::date) AS follow_ups,
            (SELECT c.kind FROM contact_notes n JOIN contacts c ON c.id = n.contact_id WHERE n.done_at IS NULL AND n.follow_up <= $1::date ORDER BY n.follow_up LIMIT 1) AS follow_up_kind,
            (SELECT count(*)::int FROM leave_requests WHERE status = 'waiting' AND (created_by <> $2 OR $3)) AS leave`,
      [today, ctx.userId, ctx.role === 'owner', ctx.orgId],
    )
  ).rows[0];
  const may = (...areas: Parameters<typeof allowed>[1][]) => areas.some((a) => allowed(ctx, a));
  const mine = {
    bank: may('banking'),
    bank_account: may('banking'),
    draft_invoices: may('sales'),
    draft_bills: may('purchases'),
    mpesa: may('sales'),
    cards: may('sales'),
    kra: may('sales'),
    kra_stock: may('stock') && ctx.role === 'owner',
    kra_purchases: may('purchases'),
    recurring: may('sales'),
    recurring_costs: may('purchases'),
    stock: may('stock'),
    expiring: may('stock'),
    quotes: may('sales'),
    leave: allowed(ctx, 'payroll', 'edit'),
  };
  for (const [k, ok] of Object.entries(mine)) if (!ok) todo[k] = null;
  // Returns due soon, or late, and not marked as filed.
  const soon = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  todo.taxes = may('payroll')
    ? (await calendar.list(tx, ctx, today))
        .filter((d) => !d.filed_on && d.payBy <= soon)
        .map((d) => ({ name: d.name, label: d.label, due: d.due, payBy: d.payBy, amount: d.amount, late: d.due < today }))
    : [];
  return todo;
}

/** Everything on Home, leaving out what this person may not see. */
export async function dashboard(tx: Tx, ctx: Ctx, calendar: Calendar, today: string) {
  const cash = await cashNow(tx, today);
  const owed = (
    await tx.query(
      `SELECT kind, sum(base_total - base_paid) AS open, coalesce(sum(base_total - base_paid) FILTER (WHERE due_date < $1), 0) AS overdue,
            count(*) FILTER (WHERE due_date < $1)::int AS overdue_count
     FROM documents WHERE status = 'posted' AND amount_paid < total GROUP BY kind`,
      [today],
    )
  ).rows;
  const months = (
    await tx.query(
      `SELECT to_char(m, 'YYYY-MM') AS month,
            coalesce(sum(l.credit - l.debit) FILTER (WHERE a.type = 'income'), 0)::numeric(18,2) AS income,
            coalesce(sum(l.debit - l.credit) FILTER (WHERE a.type = 'expense'), 0)::numeric(18,2) AS expenses
     FROM generate_series(date_trunc('month', $1::date) - interval '5 months', date_trunc('month', $1::date), interval '1 month') m
     LEFT JOIN journal_entries e ON e.entry_date >= m::date AND e.entry_date < (m + interval '1 month')::date AND e.entry_date <= $1::date
     LEFT JOIN journal_lines l ON l.entry_id = e.id LEFT JOIN accounts a ON a.id = l.account_id
     GROUP BY m ORDER BY m`,
      [today],
    )
  ).rows;
  const pick = (k: string) => {
    const r = owed.find((o) => o.kind === k);
    const credit = owed.find((o) => o.kind === (k === 'invoice' ? 'credit_note' : 'supplier_credit'))?.open ?? 0;
    return { open: str(dec(r?.open ?? 0).minus(credit)), overdue: str(dec(r?.overdue ?? 0)), overdueCount: r?.overdue_count ?? 0 };
  };
  const todo = await waiting(tx, ctx, calendar, today);
  const started = (
    await tx.query(
      `SELECT EXISTS (SELECT 1 FROM contacts WHERE kind = 'customer') AS customer, EXISTS (SELECT 1 FROM documents WHERE kind = 'invoice' AND status <> 'draft') AS invoice,
            EXISTS (SELECT 1 FROM bank_lines) AS statement, (SELECT payment_details IS NOT NULL FROM organizations WHERE id = $1) AS details`,
      [ctx.orgId],
    )
  ).rows[0];
  const may = (...areas: Parameters<typeof allowed>[1][]) => areas.some((a) => allowed(ctx, a));
  // How late the money is, for the bars on Home. The same figures as the "Who owes you" report.
  const late = async (side: 'receivable' | 'payable') => (await agedDebt(tx, side, today)).buckets;
  const month = profitAndLoss(await balances(tx, `${today.slice(0, 7)}-01`, today));
  const money = may('banking', 'accounting', 'reports');
  return {
    todo,
    started,
    cash: money ? cash : null,
    cashTotal: money ? str(sum(cash.map((c) => c.balance))) : null,
    receivable: may('sales', 'reports') ? { ...pick('invoice'), buckets: await late('receivable') } : null,
    payable: may('purchases', 'reports') ? { ...pick('bill'), buckets: await late('payable') } : null,
    profit: may('reports') ? month.netProfit : null,
    months: may('reports') ? months : null,
  };
}
