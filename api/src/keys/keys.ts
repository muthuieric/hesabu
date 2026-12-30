import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Confirm, zPassword } from '../auth/confirm';
import { AREAS, clean } from '../common/access';
import { Org, OwnerOnly, zDate, zName, Zod } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

export const hashKey = (k: string) => createHash('sha256').update(k).digest('hex');
const New = z.object({
  name: zName(80),
  can: z
    .partialRecord(z.enum(AREAS), z.enum(['none', 'view', 'edit']))
    .refine((c) => Object.values(c).some((l) => l !== 'none'), 'Give the key access to at least one thing'),
  expiresOn: zDate.nullish(),
  password: zPassword,
});

/** Keys that let other software use the business, with rights of their own. They never reach settings, people or connections. */
@OwnerOnly()
@Controller('keys')
export class KeysController {
  constructor(
    private readonly db: Db,
    private readonly confirm: Confirm,
  ) {}
  @OwnerOnly()
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) =>
        (
          await tx.query(
            'SELECT k.id, k.name, k.hint, k.can, k.created_at, k.expires_on, k.last_used, u.name AS created_by FROM api_keys k JOIN users u ON u.id = k.created_by ORDER BY k.created_at DESC',
          )
        ).rows,
    );
  }
  /** The key is shown once. Only its fingerprint is kept, so nobody can read it back, not even from a copy of the database. */
  @OwnerOnly()
  @Post()
  async add(@Org() ctx: Ctx, @Body(new Zod(New)) b: z.infer<typeof New>) {
    await this.confirm.password(ctx.userId, b.password);
    const key = `hk_${randomBytes(32).toString('base64url')}`;
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query(
        'INSERT INTO api_keys (org_id, name, hash, hint, can, created_by, expires_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [
          ctx.orgId,
          b.name,
          hashKey(key),
          `${key.slice(0, 7)}…${key.slice(-4)}`,
          JSON.stringify(clean(b.can)),
          ctx.userId,
          b.expiresOn ?? null,
        ],
      );
      await audit(tx, ctx, 'made', 'access key', r.rows[0].id, { number: b.name });
      return { id: r.rows[0].id, key };
    });
  }
  @OwnerOnly()
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('DELETE FROM api_keys WHERE id = $1 RETURNING name', [id]);
      if (!r.rowCount) throw new NotFoundException('Key not found.');
      await audit(tx, ctx, 'removed', 'access key', id, { number: r.rows[0].name });
    });
  }
}
