import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { allowed, AnyMember } from '../common/access';
import { Org, Zod, zDate, zId, zOptional } from '../common/http';
import { listFields, orderBy, paging, Where } from '../common/paging';
import { audit, Ctx, Db, Tx } from '../db/db.service';

const Entry = z.object({
  projectId: zId,
  date: zDate,
  minutes: z.number().int().min(1, 'Enter how long it took').max(1440, 'A day has 24 hours'),
  note: zOptional(300),
  billable: z.boolean().default(true),
});
type Entry = z.infer<typeof Entry>;
const List = z.object({
  ...listFields,
  projectId: zId.optional(),
  state: z.enum(['unbilled', 'billed', 'free']).optional(),
  whose: z.enum(['mine', 'all']).optional(),
});
const SORT = { date: 't.worked_on', project: 'lower(p.name)', person: 'lower(u.name)', time: 't.minutes' };

/** Hours worked on projects. Everyone logs their own. People with sales or accounting also see, and can correct, everyone's. */
@AnyMember()
@Controller('time')
export class TimeController {
  constructor(private readonly db: Db) {}
  private writes(ctx: Ctx) {
    if (ctx.role === 'viewer') throw new ForbiddenException('You have view-only access to this.');
  }
  private async mine(tx: Tx, ctx: Ctx, id: string) {
    const t = (await tx.query('SELECT user_id, document_id FROM time_entries WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!t) throw new NotFoundException('Not found.');
    if (t.user_id !== ctx.userId && !allowed(ctx, 'sales', 'edit') && !allowed(ctx, 'accounting', 'edit'))
      throw new ForbiddenException('You can only change your own hours.');
    if (t.document_id) throw new ConflictException('These hours are on an invoice. Delete the draft or void the invoice first.');
  }
  private async project(tx: Tx, id: string) {
    const p = (await tx.query('SELECT name FROM projects WHERE id = $1 AND is_active', [id])).rows[0];
    if (!p) throw new BadRequestException('Choose an active project.');
    return p.name as string;
  }

  @Get()
  list(@Org() ctx: Ctx, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size),
      where = new Where().search(q.q, ['t.note', 'p.name', 'u.name']).dates('t.worked_on', q.from, q.to);
    if (q.projectId) where.add('t.project_id = ?', q.projectId);
    if (q.whose === 'mine') where.add('t.user_id = ?', ctx.userId);
    if (q.state === 'unbilled') where.add('t.billable AND t.document_id IS NULL');
    if (q.state === 'billed') where.add('t.document_id IS NOT NULL');
    if (q.state === 'free') where.add('NOT t.billable');
    const from = `FROM time_entries t JOIN projects p ON p.id = t.project_id JOIN users u ON u.id = t.user_id LEFT JOIN documents d ON d.id = t.document_id ${where}`;
    return this.db.run(ctx, async (tx) => {
      const n = (await tx.query(`SELECT count(*)::int AS n, coalesce(sum(t.minutes), 0)::int AS minutes ${from}`, where.args)).rows[0];
      const rows = await tx.query(
        `SELECT t.id, t.project_id, p.name AS project, t.user_id = current_user_id() AS mine, u.name AS person, t.worked_on, t.minutes, t.note, t.billable, t.document_id, d.number AS invoice
         ${from} ${orderBy(SORT, q, 't.worked_on DESC, t.created_at DESC', 't.created_at DESC, t.id')} LIMIT ${p.limit} OFFSET ${p.offset}`,
        where.args,
      );
      return { ...p.result(rows.rows, n.n), minutes: n.minutes };
    });
  }
  @Post()
  add(@Org() ctx: Ctx, @Body(new Zod(Entry as z.ZodType<Entry>)) b: Entry) {
    this.writes(ctx);
    return this.db.run(ctx, async (tx) => {
      const name = await this.project(tx, b.projectId);
      const day = (
        await tx.query('SELECT coalesce(sum(minutes), 0)::int AS m FROM time_entries WHERE user_id = $1 AND worked_on = $2', [
          ctx.userId,
          b.date,
        ])
      ).rows[0].m;
      if (day + b.minutes > 1440) throw new BadRequestException('That is more than 24 hours in one day.');
      const {
        rows: [t],
      } = await tx.query(
        'INSERT INTO time_entries (org_id, project_id, user_id, worked_on, minutes, note, billable) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [ctx.orgId, b.projectId, ctx.userId, b.date, b.minutes, b.note, b.billable],
      );
      await audit(tx, ctx, 'logged hours on', 'project', b.projectId, { number: name, minutes: b.minutes });
      return t;
    });
  }
  @Put(':id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Entry as z.ZodType<Entry>)) b: Entry) {
    this.writes(ctx);
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id);
      const name = await this.project(tx, b.projectId);
      await tx.query('UPDATE time_entries SET project_id = $2, worked_on = $3, minutes = $4, note = $5, billable = $6 WHERE id = $1', [
        id,
        b.projectId,
        b.date,
        b.minutes,
        b.note,
        b.billable,
      ]);
      await audit(tx, ctx, 'changed hours on', 'project', b.projectId, { number: name, minutes: b.minutes });
      return { id };
    });
  }
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    this.writes(ctx);
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id);
      const r = await tx.query('DELETE FROM time_entries WHERE id = $1 RETURNING project_id, minutes', [id]);
      await audit(tx, ctx, 'removed hours from', 'project', r.rows[0].project_id, { minutes: r.rows[0].minutes });
    });
  }
}
