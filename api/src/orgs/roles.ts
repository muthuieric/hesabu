import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { AREAS, Can, clean, ROLES } from '../common/access';
import { Org, OwnerOnly, zName, Zod } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

const Role = z
  .object({ name: zName(40), can: z.partialRecord(z.enum(AREAS), z.enum(['none', 'view', 'edit'])).transform(clean) })
  .refine((r) => Object.values(r.can).some((l) => l !== 'none'), 'Choose at least one area')
  .refine(
    (r) => !Object.values(ROLES).some((x) => x.name.toLowerCase() === r.name.toLowerCase()),
    'That name is already used by a ready-made role',
  );
type RoleInput = { name: string; can: Can };

@Controller('roles')
export class RolesController {
  constructor(private readonly db: Db) {}
  @OwnerOnly()
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(ctx, async (tx) => ({
      ready: Object.entries(ROLES).map(([id, r]) => ({ id, ...r })),
      own: (
        await tx.query(
          'SELECT r.id, r.name, r.can, (SELECT count(*)::int FROM memberships m WHERE m.org_id = r.org_id AND m.role_id = r.id) AS people FROM roles r WHERE r.org_id = $1 ORDER BY lower(r.name)',
          [ctx.orgId],
        )
      ).rows.map((r) => ({ ...r, can: clean(r.can) })),
    }));
  }
  @OwnerOnly()
  @Post()
  create(@Org() ctx: Ctx, @Body(new Zod(Role as unknown as z.ZodType<RoleInput>)) b: RoleInput) {
    return this.db.run(ctx, async (tx) => {
      if ((await tx.query('SELECT count(*)::int AS n FROM roles WHERE org_id = $1', [ctx.orgId])).rows[0].n >= 30)
        throw new BadRequestException('A business can have 30 roles of its own.');
      const {
        rows: [r],
      } = await tx.query('INSERT INTO roles (org_id, name, can) VALUES ($1,$2,$3) RETURNING id', [
        ctx.orgId,
        b.name,
        JSON.stringify(b.can),
      ]);
      await audit(tx, ctx, 'created', 'role', r.id, { number: b.name, can: b.can });
      return r;
    });
  }
  /** Takes effect on the next thing each person does, without signing in again. */
  @OwnerOnly()
  @Put(':id')
  update(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Role as unknown as z.ZodType<RoleInput>)) b: RoleInput) {
    return this.db.run(ctx, async (tx) => {
      if (!(await tx.query('UPDATE roles SET name = $2, can = $3 WHERE id = $1', [id, b.name, JSON.stringify(b.can)])).rowCount)
        throw new NotFoundException('Role not found.');
      await audit(tx, ctx, 'updated', 'role', id, { number: b.name, can: b.can });
      return { id };
    });
  }
  @OwnerOnly()
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      if ((await tx.query('SELECT 1 FROM memberships WHERE role_id = $1 AND org_id = $2', [id, ctx.orgId])).rowCount)
        throw new ConflictException('Someone still has this role. Give them another one first.');
      const r = await tx.query('DELETE FROM roles WHERE id = $1 RETURNING name', [id]);
      if (!r.rowCount) throw new NotFoundException('Role not found.');
      await audit(tx, ctx, 'removed', 'role', id, { number: r.rows[0].name });
    });
  }
}
