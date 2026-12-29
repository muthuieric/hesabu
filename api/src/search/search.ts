import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { allowed, AnyMember } from '../common/access';
import { Org, Zod, zText } from '../common/http';
import { contains } from '../common/paging';
import { Ctx, Db } from '../db/db.service';

@AnyMember()
@Controller('search')
export class SearchController {
  constructor(private readonly db: Db) {}
  /** Finds documents by number, reference or name, and customers and suppliers by name, phone or PIN. */
  @Get()
  find(@Org() ctx: Ctx, @Query(new Zod(z.object({ q: zText(80) }))) { q }: { q: string }) {
    const like = contains(q),
      sales = allowed(ctx, 'sales'),
      buying = allowed(ctx, 'purchases');
    const kinds = [...(sales ? ['invoice', 'quote', 'credit_note'] : []), ...(buying ? ['bill', 'order', 'supplier_credit'] : [])],
      people = [...(sales ? ['customer'] : []), ...(buying ? ['supplier'] : [])];
    return this.db.run(ctx, async (tx) => ({
      documents: (
        await tx.query(
          `SELECT d.id, d.kind, d.number, d.status, d.total, d.currency, c.name AS contact FROM documents d JOIN contacts c ON c.id = d.contact_id
         WHERE d.kind = ANY($2) AND (d.number ILIKE $1 OR d.reference ILIKE $1 OR c.name ILIKE $1) ORDER BY (d.number ILIKE $1) DESC NULLS LAST, d.issue_date DESC, d.created_at DESC LIMIT 6`,
          [like, kinds],
        )
      ).rows,
      contacts: (
        await tx.query(
          'SELECT id, kind, name FROM contacts WHERE is_active AND kind = ANY($2) AND (name ILIKE $1 OR phone ILIKE $1 OR tax_pin ILIKE $1) ORDER BY name LIMIT 5',
          [like, people],
        )
      ).rows,
    }));
  }
}
