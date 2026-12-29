import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Cached } from '../common/cache';
import { areaOf, need, Needs } from '../common/access';
import { Org, zMoney, zName, Zod, zOptional } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

const zKind = z.enum(['customer', 'supplier']);
const Contact = z.object({
  name: zName(160),
  email: z
    .union([z.literal(''), z.email()])
    .nullish()
    .transform((v) => v || null),
  phone: zOptional(40),
  taxPin: zOptional(30),
  address: zOptional(300),
  creditLimit: zMoney.nullish(),
  noReminders: z.boolean().default(false),
});
type Contact = z.infer<typeof Contact>;
const Create = Contact.extend({ kind: zKind });

@Needs('sales', 'purchases')
@Controller('contacts')
export class ContactsController {
  constructor(private readonly db: Db) {}

  @Cached()
  @Get()
  list(@Org() ctx: Ctx, @Query('kind', new Zod(zKind)) kind: string) {
    need(ctx, areaOf(kind), 'view');
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            `SELECT c.id, c.name, c.email, c.phone, c.tax_pin, c.address, c.credit_limit, c.no_reminders, coalesce(d.open, 0)::numeric(18,2) AS balance,
              (SELECT min(n.follow_up) FROM contact_notes n WHERE n.contact_id = c.id AND n.done_at IS NULL) AS follow_up
       FROM contacts c
       LEFT JOIN (SELECT contact_id, sum(CASE WHEN kind IN ('credit_note','supplier_credit') THEN base_paid - base_total ELSE base_total - base_paid END) AS open FROM documents WHERE status = 'posted' GROUP BY contact_id) d ON d.contact_id = c.id
       WHERE c.kind = $1 AND c.is_active ORDER BY c.name`,
            [kind],
          )
        ).rows,
    );
  }

  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Create as z.ZodType<z.infer<typeof Create>>)) b: z.infer<typeof Create>) {
    need(ctx, areaOf(b.kind), 'edit');
    return this.db.run(ctx, async (tx) => {
      const {
        rows: [c],
      } = await tx.query(
        'INSERT INTO contacts (org_id, kind, name, email, phone, tax_pin, address, credit_limit, no_reminders) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
        [ctx.orgId, b.kind, b.name, b.email, b.phone, b.taxPin, b.address, b.creditLimit ?? null, b.noReminders],
      );
      await audit(tx, ctx, 'created', b.kind, c.id, { name: b.name });
      return c;
    });
  }

  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Contact as z.ZodType<Contact>)) b: Contact) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        'UPDATE contacts SET name=$2, email=$3, phone=$4, tax_pin=$5, address=$6, credit_limit=$7, no_reminders=$8 WHERE id=$1 RETURNING kind',
        [id, b.name, b.email, b.phone, b.taxPin, b.address, b.creditLimit ?? null, b.noReminders],
      );
      if (!r.rowCount) throw new NotFoundException('Contact not found.');
      need(ctx, areaOf(r.rows[0].kind), 'edit'); // undoes the change too
      await audit(tx, ctx, 'updated', r.rows[0].kind, id, { name: b.name });
      return { id };
    });
  }
}
