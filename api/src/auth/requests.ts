import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Public, SignedIn, User, Zod, zName, zOptional, zPhone } from '../common/http';
import { Limits, network } from '../common/limits';
import { listFields, paging } from '../common/paging';
import { Db } from '../db/db.service';
import { Invites, zInviteEmail } from './invites';

const Ask = z
  .object({
    kind: z.enum(['access', 'message']),
    name: zName(100),
    email: zInviteEmail,
    phone: zPhone,
    business: zOptional(120),
    message: zOptional(2000),
    /** A box people never see. Only programs that fill in everything write in it. */
    website: z.string().max(200).optional(),
  })
  .refine((b) => b.kind !== 'access' || b.business, { message: 'Enter the name of your business' })
  .refine((b) => b.kind !== 'message' || b.message, { message: 'Write a message' });
const List = z.object({ page: listFields.page, size: listFields.size, state: z.enum(['new', 'done']).default('new') });
const zAnswer = z.enum(['approve', 'decline', 'done']);

/** The forms on the public pages. The answer is always the same, so it never tells a stranger who has an account. */
@Public()
@Controller('requests')
export class RequestsController {
  constructor(
    private readonly db: Db,
    private readonly limits: Limits,
  ) {}
  @Public()
  @Post()
  async send(@Req() req: Request, @Body(new Zod(Ask)) b: z.infer<typeof Ask>) {
    this.limits.use(`request:${network(req.ip)}`, 5, 3600, 'You have sent several already.');
    this.limits.use('request:all', 500, 86_400, 'Too many requests today.');
    if (!b.website)
      await this.db.run({}, (tx) =>
        tx.query('INSERT INTO requests (kind, name, email, phone, business, message) VALUES ($1,$2,$3,$4,$5,$6)', [
          b.kind,
          b.name,
          b.email,
          b.phone,
          b.business,
          b.message,
        ]),
      );
    return { ok: true };
  }
}

type AppUser = { id: string; name: string; operator: boolean };
/** Where the person who runs this server answers them. Nobody gets an account until one is approved here. */
@SignedIn()
@Controller('operator/requests')
export class OperatorRequestsController {
  constructor(
    private readonly db: Db,
    private readonly invites: Invites,
  ) {}
  private as(u: AppUser) {
    if (!u.operator) throw new ForbiddenException('Only the person who runs this server can do this.');
    return { userId: u.id, role: 'operator' as const };
  }
  @SignedIn()
  @Get()
  list(@User() u: AppUser, @Query(new Zod(List)) q: z.infer<typeof List>) {
    const p = paging(q.page, q.size);
    return this.db.run({ ...this.as(u), readOnly: true }, async (tx) => {
      const rows = await tx.query(
        `SELECT id, kind, name, email, phone, business, message, status, handled_at, created_at FROM requests WHERE (status = 'new') = $1
         ORDER BY coalesce(handled_at, created_at) DESC, id LIMIT ${p.limit} OFFSET ${p.offset}`,
        [q.state === 'new'],
      );
      const n = await tx.query(`SELECT count(*)::int AS n FROM requests WHERE (status = 'new') = $1`, [q.state === 'new']);
      return p.result(rows.rows, n.rows[0].n);
    });
  }
  /** Approving makes the same one-time invitation link as inviting someone by hand. The person chooses their own password when they open it. */
  @SignedIn()
  @HttpCode(200)
  @Post(':id/:answer')
  async answer(
    @User() u: AppUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('answer', new Zod(zAnswer)) answer: z.infer<typeof zAnswer>,
  ) {
    const who = this.as(u);
    if (answer === 'approve') this.invites.limit(u.id);
    const r = await this.db.run(who, async (tx) => {
      const status = { approve: 'approved', decline: 'declined', done: 'done' }[answer];
      // Only one that is still waiting can be answered, so pressing twice never makes two links.
      const row = (
        await tx.query(
          `UPDATE requests SET status = $2, handled_by = $3, handled_at = now() WHERE id = $1 AND status = 'new' AND kind = $4 RETURNING email`,
          [id, status, u.id, answer === 'done' ? 'message' : 'access'],
        )
      ).rows[0];
      if (!row) throw new BadRequestException('This has been answered already.');
      if (answer !== 'approve') return null;
      // Someone who asked twice is answered once.
      await tx.query(
        `UPDATE requests SET status = 'approved', handled_by = $2, handled_at = now() WHERE lower(email) = lower($1) AND status = 'new' AND kind = 'access'`,
        [row.email, u.id],
      );
      const has = await tx.query('UPDATE users SET may_create_business = true WHERE lower(email) = lower($1) RETURNING id', [row.email]);
      return { email: row.email as string, link: has.rowCount ? null : await this.invites.create(tx, u.id, row.email, null) };
    });
    if (!r) return { ok: true };
    return r.link ? { link: r.link, emailed: await this.invites.send(r.email, r.link, null, u.name) } : { already: true };
  }
  @SignedIn()
  @HttpCode(204)
  @Delete(':id')
  async remove(@User() u: AppUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.db.run(this.as(u), (tx) => tx.query('DELETE FROM requests WHERE id = $1', [id]));
  }
}
