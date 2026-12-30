import { BadRequestException, Body, Controller, HttpCode, HttpException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { Area, need, Needs } from '../common/access';
import { Org, Zod, zDate } from '../common/http';
import { dec, Decimal, str } from '../common/money';
import { audit, Ctx, Db, nextNumber, Tx } from '../db/db.service';
import { Documents } from '../documents/documents';
import { Ledger, Line } from '../ledger/ledger';
import { Stock } from '../stock/stock';

const KINDS = ['customers', 'suppliers', 'products', 'balances', 'invoices', 'bills'] as const;
type Kind = (typeof KINDS)[number];
const AREA: Record<Kind, Area[]> = {
  customers: ['sales'],
  suppliers: ['purchases'],
  products: ['stock', 'accounting'],
  balances: ['accounting'],
  invoices: ['sales', 'accounting'],
  bills: ['purchases', 'accounting'],
};
const Input = z.object({
  date: zDate,
  check: z.boolean(),
  rows: z
    .array(z.record(z.string().max(40), z.string().max(500)))
    .min(1, 'The file has no rows')
    .max(2000, 'Up to 2,000 rows at a time'),
});
const cell = (r: Record<string, string>, k: string, max = 160) => {
  const v = (r[k] ?? '')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (v.length > max) throw new BadRequestException(`"${v.slice(0, 20)}…" is too long.`);
  return v;
};
const must = (r: Record<string, string>, k: string, label: string, max?: number) => {
  const v = cell(r, k, max);
  if (!v) throw new BadRequestException(`${label} is missing.`);
  return v;
};
/** 1,500 and KES 1,500.00 are both fine. Anything else that is not a number is refused, never guessed. */
const amount = (r: Record<string, string>, k: string, label: string, places = 2) => {
  const v = cell(r, k)
    .replace(/^(kes|ksh|kshs)\.?\s*/i, '')
    .replace(/,/g, '')
    .replace(/\/=?-?$/, '');
  if (!v || v === '-') return null;
  if (/^(-|\().*\d/.test(v)) throw new BadRequestException(`${label} is below zero. Take this row out, and enter it by hand.`);
  if (!new RegExp(`^\\d{1,13}(\\.\\d{1,${places}})?0*$`).test(v))
    throw new BadRequestException(`${label} "${cell(r, k)}" is not an amount.`);
  return dec(v);
};
/** 31/12/2026 is read the Kenyan way, day first. */
const day = (r: Record<string, string>, k: string, label: string) => {
  const v = must(r, k, label),
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v),
    iso = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : v;
  if (!zDate.safeParse(iso).success) throw new BadRequestException(`${label} "${v}" is not a date. Write it like 31/12/2026.`);
  return iso;
};

/** Brings in what a business already has. Everything is checked first, and either all of it goes in or none of it does. */
@Needs('sales', 'purchases', 'stock', 'accounting')
@Controller('import')
export class ImportController {
  constructor(
    private readonly db: Db,
    private readonly ledger: Ledger,
    private readonly docs: Documents,
    private readonly stock: Stock,
  ) {}

  @HttpCode(200)
  @Post(':kind')
  run(@Org() ctx: Ctx, @Param('kind', new Zod(z.enum(KINDS))) kind: Kind, @Body(new Zod(Input)) b: z.infer<typeof Input>) {
    for (const a of AREA[kind]) need(ctx, a, 'edit');
    return this.db.run(ctx, async (tx) => {
      const problems: { row: number; message: string }[] = [];
      let added = 0,
        skipped = 0;
      await tx.query('SAVEPOINT everything');
      const opening = ['customers', 'suppliers'].includes(kind) ? '' : await this.opening(tx, ctx);
      const lines: Line[] = [];
      for (const [i, r] of b.rows.entries()) {
        await tx.query('SAVEPOINT one');
        try {
          const done =
            kind === 'customers' || kind === 'suppliers'
              ? await this.contact(tx, ctx, kind === 'customers' ? 'customer' : 'supplier', r)
              : kind === 'products'
                ? await this.product(tx, ctx, r, b.date, opening)
                : kind === 'balances'
                  ? await this.balance(tx, r, lines)
                  : await this.document(tx, ctx, kind === 'invoices' ? 'invoice' : 'bill', r, opening);
          if (done) added++;
          else skipped++;
          await tx.query('RELEASE SAVEPOINT one');
        } catch (e: any) {
          await tx.query('ROLLBACK TO SAVEPOINT one');
          const known = e instanceof HttpException || String(e?.code).startsWith('HB'),
            twice = e?.code === '23505';
          if (!known && !twice && !['23514', '22003'].includes(e?.code)) throw e;
          problems.push({
            row: i + 1,
            message: known ? e.message : twice ? 'This code or barcode is used twice.' : 'Those values are not allowed.',
          });
          if (problems.length >= 50) break;
        }
      }
      let left = dec(0);
      if (kind === 'balances' && !problems.length && lines.length) {
        left = lines.reduce((a, l) => a.plus(l.debit ?? 0).minus(l.credit ?? 0), dec(0));
        if (!left.isZero()) lines.push({ accountId: opening, [left.isNegative() ? 'debit' : 'credit']: left.abs() });
        await this.ledger.post(tx, ctx, { date: b.date, memo: 'Opening balances', sourceType: 'opening', lines });
      }
      if (b.check || problems.length) await tx.query('ROLLBACK TO SAVEPOINT everything');
      else await audit(tx, ctx, 'imported', kind, null, { number: `${added} added, ${skipped} already there` });
      return { done: !b.check && !problems.length, added, skipped, problems, left: str(left) };
    });
  }

  private async opening(tx: Tx, ctx: Ctx) {
    const a = (
      await tx.query(
        `SELECT id FROM accounts WHERE type = 'equity' AND is_active AND (code = '3900' OR lower(name) = 'opening balances') ORDER BY code = '3900' DESC LIMIT 1`,
      )
    ).rows[0];
    if (a) return a.id as string;
    return (
      await tx.query(
        `INSERT INTO accounts (org_id, code, name, type, subtype) VALUES ($1, '39' || (90 + (random() * 9)::int)::text, 'Opening Balances', 'equity', 'equity') RETURNING id`,
        [ctx.orgId],
      )
    ).rows[0].id as string;
  }

  private async contact(tx: Tx, ctx: Ctx, kind: 'customer' | 'supplier', r: Record<string, string>) {
    const name = must(r, 'name', 'The name'),
      email = cell(r, 'email', 200).toLowerCase();
    if (email && !z.email().safeParse(email).success) throw new BadRequestException(`"${email}" is not an email address.`);
    if ((await tx.query('SELECT 1 FROM contacts WHERE kind = $1 AND lower(name) = lower($2)', [kind, name])).rowCount) return false;
    await tx.query(
      'INSERT INTO contacts (org_id, kind, name, email, phone, tax_pin, address, credit_limit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [
        ctx.orgId,
        kind,
        name,
        email || null,
        cell(r, 'phone', 40) || null,
        cell(r, 'taxPin', 30).toUpperCase() || null,
        cell(r, 'address', 300) || null,
        kind === 'customer' ? (amount(r, 'creditLimit', 'The credit limit')?.toFixed(2) ?? null) : null,
      ],
    );
    return true;
  }

  private async product(tx: Tx, ctx: Ctx, r: Record<string, string>, date: string, opening: string) {
    const name = must(r, 'name', 'The name'),
      sku = cell(r, 'sku', 40);
    if (
      (
        await tx.query('SELECT 1 FROM items WHERE ($1 <> $3 AND lower(sku) = lower($1)) OR ($1 = $3 AND lower(name) = lower($2))', [
          sku,
          name,
          '',
        ])
      ).rowCount
    )
      return false;
    // QuickBooks has many types. Only what it counts is stock here.
    const service = /^(service|huduma|no|n|non-?\s?(inventory|stock)( part| item)?|other charge|discount|subtotal|bundle|group)$/i.test(
      cell(r, 'kind'),
    );
    const vat = cell(r, 'vat').toLowerCase().replace('%', ''),
      rate =
        !vat || vat === 'none' || vat === 'no'
          ? null
          : (
              await tx.query(
                `SELECT id FROM tax_rates WHERE CASE WHEN $1 ~ '^[0-9.]+$' AND $1::text <> '0' THEN rate = $1::numeric ELSE lower(name) LIKE $1 || '%' END ORDER BY rate DESC LIMIT 1`,
                [/^(0|zero|zero-rated|zero rated)$/.test(vat) ? 'zero' : vat],
              )
            ).rows[0]?.id;
    if (rate === undefined) throw new BadRequestException(`There is no VAT rate called "${cell(r, 'vat')}". Use 16, zero, exempt or none.`);
    const acc = async (type: string, subtype: string) => {
      const a = (
        await tx.query(
          'SELECT id FROM accounts WHERE type = $1 AND is_active AND system_key IS NULL ORDER BY subtype = $2 DESC, code LIMIT 1',
          [type, subtype],
        )
      ).rows[0];
      if (!a) throw new BadRequestException(`Add an ${type} account first.`);
      return a.id;
    };
    const cost = amount(r, 'purchasePrice', 'The cost', 4),
      quantity = amount(r, 'quantity', 'The quantity', 4);
    const id = (
      await tx.query(
        `INSERT INTO items (org_id, sku, name, kind, sale_price, purchase_price, income_account_id, expense_account_id, tax_rate_id, reorder_level, barcode) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [
          ctx.orgId,
          sku || `P-${String(await nextNumber(tx, ctx.orgId, 'sku')).padStart(5, '0')}`,
          name,
          service ? 'service' : 'stock',
          amount(r, 'salePrice', 'The price', 4)?.toFixed(4) ?? '0',
          cost?.toFixed(4) ?? '0',
          await acc('income', 'operating'),
          await acc('expense', 'cost-of-sales'),
          rate,
          amount(r, 'reorderLevel', 'The reorder level', 4)?.toFixed(4) ?? '0',
          cell(r, 'barcode', 60) || null,
        ],
      )
    ).rows[0].id;
    if (quantity?.greaterThan(0)) {
      if (service) throw new BadRequestException('A service has no stock. Leave the quantity empty.');
      if (!cost) throw new BadRequestException('Enter what each one cost, so the stock has a value.');
      await this.stock.adjust(tx, ctx, id, {
        date,
        quantity: quantity.toFixed(4),
        unitCost: cost.toFixed(4),
        accountId: opening,
        note: 'Opening stock',
      });
    }
    return true;
  }

  private async balance(tx: Tx, r: Record<string, string>, lines: Line[]) {
    const wanted = must(r, 'account', 'The account'),
      debit = amount(r, 'debit', 'The debit') ?? dec(0),
      credit = amount(r, 'credit', 'The credit') ?? dec(0);
    if (debit.isZero() && credit.isZero()) return false;
    if (!debit.isZero() && !credit.isZero()) throw new BadRequestException('A row has a debit or a credit, not both.');
    const a = (
      await tx.query(
        'SELECT id, name, system_key FROM accounts WHERE is_active AND (code = $1 OR lower(name) = lower($1) OR lower(code || $2 || name) = lower($1)) LIMIT 1',
        [wanted, ' '],
      )
    ).rows[0];
    if (!a) throw new BadRequestException(`There is no account "${wanted}". Add it under Accounting first, or use its code.`);
    const own: Record<string, string> = {
      receivable: 'Import unpaid invoices instead',
      payable: 'Import unpaid bills instead',
      stock: 'Import products with their quantities instead',
      staff_loans: 'Add loans under Payroll instead',
    };
    if (own[a.system_key])
      throw new BadRequestException(`${a.name} is made up of other records. ${own[a.system_key]}, and leave this row out.`);
    if (lines.some((l) => l.accountId === a.id)) throw new BadRequestException(`${a.name} is in the file twice.`);
    lines.push(debit.isZero() ? { accountId: a.id, credit } : { accountId: a.id, debit });
    return true;
  }

  private async document(tx: Tx, ctx: Ctx, kind: 'invoice' | 'bill', r: Record<string, string>, opening: string) {
    const name = must(r, 'name', kind === 'invoice' ? 'The customer' : 'The supplier'),
      side = kind === 'invoice' ? 'customer' : 'supplier',
      number = must(r, 'number', 'The number', 60),
      issued = day(r, 'date', 'The date');
    const owed: Decimal | null = amount(r, 'amount', 'The amount still owed');
    if (!owed?.greaterThan(0)) throw new BadRequestException('Enter how much is still owed.');
    const due = cell(r, 'due') ? day(r, 'due', 'The due date') : issued;
    if (due < issued) throw new BadRequestException('The due date is before the date.');
    let c = (await tx.query('SELECT id FROM contacts WHERE kind = $1 AND lower(name) = lower($2) LIMIT 1', [side, name])).rows[0];
    c ??= (await tx.query('INSERT INTO contacts (org_id, kind, name) VALUES ($1,$2,$3) RETURNING id', [ctx.orgId, side, name])).rows[0];
    if (
      (
        await tx.query(
          `SELECT 1 FROM documents WHERE kind = $1 AND contact_id = $2 AND lower(reference) = lower($3) AND status <> 'void'`,
          [kind, c.id, number],
        )
      ).rowCount
    )
      return false;
    await this.docs.opening(tx, ctx, { kind, contactId: c.id, issued, due, number, amount: str(owed), accountId: opening });
    return true;
  }
}
