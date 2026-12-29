import { BadRequestException, Body, Controller, Get, Injectable, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Needs } from '../common/access';
import { gate } from '../common/gate';
import { Org, Zod, zDate, zId, zMoney, zOptional } from '../common/http';
import { dec, Decimal, str, sum } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';
import { Ledger } from '../ledger/ledger';

const KEYS = ['wages', 'paye', 'nssf', 'shif', 'ahl', 'nita', 'payroll_other', 'wht_payable', 'vat_wh_payable'] as const;
const Pay = z.object({
  key: z.enum([...KEYS, 'vat']),
  date: zDate,
  accountId: zId,
  amount: zMoney.refine((a) => Number(a) > 0, 'Must be more than zero').optional(),
  upTo: zDate.optional(),
  reference: zOptional(100),
});

/** Payroll is dated the last day of its month, but people are often paid a few days earlier. So what is owed always counts the whole month. */
const monthEnd = (d: string) => {
  const [y, m] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

@Injectable()
export class Taxes {
  constructor(private readonly ledger: Ledger) {}

  async owed(tx: Tx, keys: readonly string[], upTo: string) {
    return (
      await tx.query(
        `SELECT a.system_key AS key, a.id, a.name, coalesce(sum(l.credit - l.debit) FILTER (WHERE e.entry_date <= $2), 0)::numeric(18,2) AS balance
       FROM accounts a LEFT JOIN journal_lines l ON l.account_id = a.id LEFT JOIN journal_entries e ON e.id = l.entry_id
       WHERE a.system_key = ANY($1) GROUP BY a.id ORDER BY a.code`,
        [keys, upTo],
      )
    ).rows as { key: string; id: string; name: string; balance: string }[];
  }

  /** Wages and withheld taxes still to pay. Never more than is owed today, so something voided or paid later is not counted. */
  async due(tx: Tx, keys: readonly string[], date: string) {
    const [then, ever] = [await this.owed(tx, keys, monthEnd(date)), await this.owed(tx, keys, '9999-12-31')];
    return then.map((r, i) => ({ ...r, balance: str(Decimal.min(r.balance, ever[i].balance)) }));
  }

  async pay(tx: Tx, ctx: Ctx, b: z.infer<typeof Pay>) {
    await this.ledger.checkAccounts(
      tx,
      [b.accountId],
      (a) => a.subtype === 'bank',
      'Choose the bank, M-Pesa or cash account you paid from.',
    );
    const keys = b.key === 'vat' ? ['vat_output', 'vat_input', 'vat_wh_credit'] : [b.key];
    await tx.query('SELECT 1 FROM accounts WHERE system_key = ANY($1) ORDER BY id FOR NO KEY UPDATE', [keys]);
    let entryId: string, amount: string;
    if (b.key === 'vat') {
      // Clears VAT charged against VAT paid and VAT withheld, up to the end of the period being settled.
      if (!b.upTo || b.upTo > b.date) throw new BadRequestException('Choose the end of the VAT period you are paying.');
      const rows = await this.owed(tx, keys, b.upTo);
      const net = rows.reduce((a, r) => a.plus(r.balance), dec(0));
      if (!net.isPositive() || net.isZero())
        throw new BadRequestException('No VAT is owed for that period. Any credit carries forward by itself.');
      amount = str(net);
      entryId = await this.ledger.post(tx, ctx, {
        date: b.date,
        memo: ['VAT payment up to', b.upTo, b.reference].filter(Boolean).join(' '),
        sourceType: 'manual',
        lines: [
          ...rows.map((r) =>
            dec(r.balance).isPositive() ? { accountId: r.id, debit: dec(r.balance) } : { accountId: r.id, credit: dec(r.balance).abs() },
          ),
          { accountId: b.accountId, credit: net },
        ],
      });
    } else {
      if (!b.amount) throw new BadRequestException('Enter the amount you paid.');
      const [r] = await this.due(tx, keys, b.date);
      if (dec(r.balance).lessThan(b.amount)) throw new BadRequestException(`Only ${r.balance} is owed up to the end of that month.`);
      amount = b.amount;
      entryId = await this.ledger.post(tx, ctx, {
        date: b.date,
        memo: [`Payment of ${r.name.replace(/ Payable$/, '')}`, b.reference].filter(Boolean).join(', '),
        sourceType: 'manual',
        lines: [
          { accountId: r.id, debit: dec(b.amount) },
          { accountId: b.accountId, credit: dec(b.amount) },
        ],
      });
    }
    await audit(tx, ctx, 'paid', b.key.replace(/_/g, ' '), entryId, { amount });
    return { id: entryId, amount };
  }
}

@Needs('payroll')
@Controller('taxes')
export class TaxesController {
  constructor(
    private readonly db: Db,
    private readonly taxes: Taxes,
  ) {}

  @Get('owed')
  owed(@Org() ctx: Ctx, @Query(new Zod(z.object({ asOf: zDate, vatUpTo: zDate }))) q: { asOf: string; vatUpTo: string }) {
    return this.db.run(ctx, async (tx) => ({
      items: await this.taxes.due(tx, KEYS, q.asOf),
      vat: str(
        (await this.taxes.owed(tx, ['vat_output', 'vat_input', 'vat_wh_credit'], q.vatUpTo)).reduce((a, r) => a.plus(r.balance), dec(0)),
      ),
    }));
  }
  @Post('pay')
  pay(@Org() ctx: Ctx, @Body(new Zod(Pay as z.ZodType<z.infer<typeof Pay>>)) b: z.infer<typeof Pay>) {
    return this.db.run(ctx, async (tx) => {
      const keys = ['vat_output', 'vat_input', 'vat_wh_credit'];
      const amount =
        b.key === 'vat' ? (b.upTo ? sum((await this.taxes.owed(tx, keys, b.upTo)).map((r) => r.balance)) : dec(0)) : dec(b.amount ?? '0');
      return gate(
        tx,
        ctx,
        {
          kind: 'tax',
          area: 'payroll',
          amount,
          summary: `Payment of ${b.key === 'wages' ? 'wages' : b.key.replace(/_/g, ' ').toUpperCase()}`,
          payload: b,
        },
        () => this.taxes.pay(tx, ctx, b),
      );
    });
  }

  /** Who tax was withheld from (side=made), or who withheld it from you (side=received). */
  @Get('withheld')
  withheld(
    @Org() ctx: Ctx,
    @Query(new Zod(z.object({ side: z.enum(['made', 'received']), from: zDate, to: zDate }))) q: { side: string; from: string; to: string },
  ) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT p.id, p.number, p.payment_date, c.name AS contact, c.tax_pin, p.wht, p.vat_withheld, p.amount,
              (SELECT string_agg(d.number, ', ' ORDER BY d.number) FROM payment_allocations pa JOIN documents d ON d.id = pa.document_id WHERE pa.payment_id = p.id) AS documents
       FROM payments p JOIN contacts c ON c.id = p.contact_id
       WHERE p.kind = $1 AND p.status = 'posted' AND p.payment_date BETWEEN $2 AND $3 AND (p.wht > 0 OR p.vat_withheld > 0) ORDER BY p.payment_date, p.number`,
            [q.side, q.from, q.to],
          )
        ).rows,
    );
  }
}
