import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { AnyMember, allowed, Needs } from '../common/access';
import { Org, zName, Zod } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

const SUBTYPES: Record<string, string[]> = {
  asset: ['bank', 'current', 'fixed'],
  liability: ['current', 'long-term'],
  equity: ['equity'],
  income: ['operating', 'other'],
  expense: ['cost-of-sales', 'operating'],
};
const Create = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z-]{1,20}$/, 'Use letters and numbers only'),
    name: zName(120),
    type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']),
    subtype: z.string(),
  })
  .refine((a) => SUBTYPES[a.type].includes(a.subtype), 'That group does not belong to this type');
const Update = z.object({ name: zName(120), isActive: z.boolean() });
const Tax = z.object({ name: zName(60), rate: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage like "16"') });

@Needs('accounting')
@Controller()
export class AccountsController {
  constructor(private readonly db: Db) {}

  /** Every form needs the names. Balances are only for people who may see them. */
  @AnyMember()
  @Cached()
  @Get('accounts')
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) =>
      (
        await tx.query(
          `SELECT a.id, a.code, a.name, a.type, a.subtype, a.system_key, a.is_active,
              CASE WHEN a.type IN ('asset','expense') THEN coalesce(b.v,0) ELSE -coalesce(b.v,0) END::numeric(18,2) AS balance
       FROM accounts a LEFT JOIN (SELECT account_id, sum(debit - credit) AS v FROM journal_lines GROUP BY account_id) b ON b.account_id = a.id
       ORDER BY a.code`,
        )
      ).rows.map((a) => ((['accounting', 'banking', 'reports'] as const).some((x) => allowed(ctx, x)) ? a : { ...a, balance: null })),
    );
  }

  @Post('accounts')
  create(@Org() ctx: Ctx, @Body(new Zod(Create)) b: z.infer<typeof Create>) {
    return this.db.run(ctx, async (tx) => {
      const {
        rows: [a],
      } = await tx.query('INSERT INTO accounts (org_id, code, name, type, subtype) VALUES ($1,$2,$3,$4,$5) RETURNING id', [
        ctx.orgId,
        b.code,
        b.name,
        b.type,
        b.subtype,
      ]);
      await audit(tx, ctx, 'created', 'account', a.id, b);
      return a;
    });
  }

  @Patch('accounts/:id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Update)) b: z.infer<typeof Update>) {
    return this.db.run(ctx, async (tx) => {
      const a = (await tx.query('SELECT system_key FROM accounts WHERE id = $1', [id])).rows[0];
      if (!a) throw new NotFoundException('Account not found.');
      if (a.system_key && !b.isActive) throw new BadRequestException('The system needs this account, so it cannot be turned off.');
      await tx.query('UPDATE accounts SET name = $2, is_active = $3 WHERE id = $1', [id, b.name, b.isActive]);
      await audit(tx, ctx, 'updated', 'account', id, b);
      return { id };
    });
  }

  @AnyMember()
  @Get('tax-rates')
  rates(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) => (await tx.query('SELECT id, name, rate FROM tax_rates WHERE is_active ORDER BY rate DESC, name')).rows,
    );
  }

  @Post('tax-rates')
  addRate(@Org() ctx: Ctx, @Body(new Zod(Tax)) b: z.infer<typeof Tax>) {
    return this.db.run(ctx, async (tx) => {
      const {
        rows: [r],
      } = await tx.query('INSERT INTO tax_rates (org_id, name, rate, etims_type) VALUES ($1,$2,$3,$4) RETURNING id', [
        ctx.orgId,
        b.name,
        b.rate,
        Number(b.rate) === 16
          ? 'B'
          : Number(b.rate) === 8
            ? 'E'
            : Number(b.rate) === 0
              ? /zero/i.test(b.name)
                ? 'C'
                : /exempt/i.test(b.name)
                  ? 'A'
                  : 'D'
              : null,
      ]);
      await audit(tx, ctx, 'created', 'tax rate', r.id, b);
      return r;
    });
  }
}
