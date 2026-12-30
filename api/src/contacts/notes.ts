import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { Org, Zod, zDate, zName, zOptional, zPhone, zText } from '../common/http';
import { audit, Ctx, Db, Tx } from '../db/db.service';

const Person = z.object({
  name: zName(120),
  job: zOptional(80),
  phone: zPhone,
  email: z
    .union([z.literal(''), z.email()])
    .nullish()
    .transform((v) => v || null),
});
type Person = z.infer<typeof Person>;
const Note = z.object({ body: zText(2000), followUp: zDate.nullish() });
type Note = z.infer<typeof Note>;

/** Everything about one customer or supplier besides the money: who to talk to, what was said, when to call again, and their papers. */
@Needs('sales', 'purchases')
@Controller('contacts/:id')
export class NotesController {
  constructor(private readonly db: Db) {}
  private async contact(tx: Tx, ctx: Ctx, id: string, level: 'view' | 'edit') {
    const c = (
      await tx.query('SELECT id, kind, name, email, phone, tax_pin, address, credit_limit, no_reminders FROM contacts WHERE id = $1', [id])
    ).rows[0];
    if (!c) throw new NotFoundException('Not found.');
    need(ctx, areaOf(c.kind), level);
    return c;
  }

  @Get()
  one(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'view');
      const read = async (sql: string) => (await tx.query(sql, [id])).rows;
      return {
        ...c,
        link: (await read('SELECT created_at, seen_at FROM contact_links WHERE contact_id = $1'))[0] ?? null,
        people: await read('SELECT id, name, job, phone, email FROM contact_people WHERE contact_id = $1 ORDER BY lower(name)'),
        notes: await read(
          `SELECT n.id, n.body, n.follow_up, n.done_at, n.created_at, u.name AS person FROM contact_notes n JOIN users u ON u.id = n.created_by
           WHERE n.contact_id = $1 ORDER BY (n.follow_up IS NOT NULL AND n.done_at IS NULL) DESC, CASE WHEN n.done_at IS NULL THEN n.follow_up END, n.created_at DESC LIMIT 500`,
        ),
        files: await read('SELECT id, filename, size FROM attachments WHERE contact_id = $1 ORDER BY created_at'),
        documents: await read(
          `SELECT id, kind, number, status, issue_date, due_date, currency, total, amount_paid, total - amount_paid AS balance FROM documents
           WHERE contact_id = $1 ORDER BY issue_date DESC, created_at DESC LIMIT 1000`,
        ),
      };
    });
  }

  @Post('people')
  addPerson(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Person as z.ZodType<Person>)) b: Person) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      const r = await tx.query(
        'INSERT INTO contact_people (org_id, contact_id, name, job, phone, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [ctx.orgId, id, b.name, b.job, b.phone, b.email],
      );
      await audit(tx, ctx, 'added a person at', c.kind, id, { name: c.name });
      return r.rows[0];
    });
  }
  @Put('people/:person')
  changePerson(
    @Org() ctx: Ctx,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('person', ParseUUIDPipe) person: string,
    @Body(new Zod(Person as z.ZodType<Person>)) b: Person,
  ) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      const r = await tx.query('UPDATE contact_people SET name = $3, job = $4, phone = $5, email = $6 WHERE id = $2 AND contact_id = $1', [
        id,
        person,
        b.name,
        b.job,
        b.phone,
        b.email,
      ]);
      if (!r.rowCount) throw new NotFoundException('Not found.');
      await audit(tx, ctx, 'changed a person at', c.kind, id, { name: c.name });
      return { id: person };
    });
  }
  @HttpCode(204)
  @Delete('people/:person')
  removePerson(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('person', ParseUUIDPipe) person: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      if (!(await tx.query('DELETE FROM contact_people WHERE id = $2 AND contact_id = $1', [id, person])).rowCount)
        throw new NotFoundException('Not found.');
      await audit(tx, ctx, 'removed a person at', c.kind, id, { name: c.name });
    });
  }

  @Post('notes')
  addNote(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Note as z.ZodType<Note>)) b: Note) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      const r = await tx.query(
        'INSERT INTO contact_notes (org_id, contact_id, body, follow_up, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [ctx.orgId, id, b.body, b.followUp ?? null, ctx.userId],
      );
      await audit(tx, ctx, 'wrote a note about', c.kind, id, { name: c.name });
      return r.rows[0];
    });
  }
  /** Ticks off a follow-up. The note itself stays. */
  @HttpCode(200)
  @Post('notes/:note/done')
  done(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('note', ParseUUIDPipe) note: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      const r = await tx.query(
        'UPDATE contact_notes SET done_at = now() WHERE id = $2 AND contact_id = $1 AND follow_up IS NOT NULL AND done_at IS NULL',
        [id, note],
      );
      if (!r.rowCount) throw new NotFoundException('Not found.');
      await audit(tx, ctx, 'followed up with', c.kind, id, { name: c.name });
      return { id: note };
    });
  }
  @HttpCode(204)
  @Delete('notes/:note')
  removeNote(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Param('note', ParseUUIDPipe) note: string) {
    return this.db.run(ctx, async (tx) => {
      const c = await this.contact(tx, ctx, id, 'edit');
      if (!(await tx.query('DELETE FROM contact_notes WHERE id = $2 AND contact_id = $1', [id, note])).rowCount)
        throw new NotFoundException('Not found.');
      await audit(tx, ctx, 'removed a note about', c.kind, id, { name: c.name });
    });
  }
}
