import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { AnyMember } from '../common/access';
import { Org, OwnerOnly, zName, Zod, zOptional } from '../common/http';
import { audit, Ctx, Db } from '../db/db.service';

const Location = z.object({ name: zName(80), address: zOptional(200), isActive: z.boolean().default(true) });
type Location = z.infer<typeof Location>;

/** Branches and stores. Anything without one belongs to the main store. */
@AnyMember()
@Controller('locations')
export class LocationsController {
  constructor(private readonly db: Db) {}
  @Get()
  list(@Org() ctx: Ctx) {
    return this.db.run(
      ctx,
      async (tx) => (await tx.query('SELECT id, name, address, is_active FROM locations ORDER BY NOT is_active, name')).rows,
    );
  }
  @OwnerOnly()
  @Post()
  add(@Org() ctx: Ctx, @Body(new Zod(Location as z.ZodType<Location>)) b: Location) {
    return this.db.run(ctx, async (tx) => {
      const r = await tx.query('INSERT INTO locations (org_id, name, address, is_active) VALUES ($1,$2,$3,$4) RETURNING id', [
        ctx.orgId,
        b.name,
        b.address,
        b.isActive,
      ]);
      await audit(tx, ctx, 'added', 'branch', r.rows[0].id, { number: b.name });
      return r.rows[0];
    });
  }
  @OwnerOnly()
  @Put(':id')
  change(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(Location as z.ZodType<Location>)) b: Location) {
    return this.db.run(ctx, async (tx) => {
      if (!b.isActive) {
        const left = await tx.query('SELECT 1 FROM stock_moves WHERE location_id = $1 GROUP BY item_id HAVING sum(quantity) <> 0 LIMIT 1', [
          id,
        ]);
        if (left.rowCount) throw new BadRequestException('Move its stock to another branch first.');
      }
      const r = await tx.query('UPDATE locations SET name = $2, address = $3, is_active = $4 WHERE id = $1', [
        id,
        b.name,
        b.address,
        b.isActive,
      ]);
      if (!r.rowCount) throw new NotFoundException('Branch not found.');
      await audit(tx, ctx, 'updated', 'branch', id, { number: b.name });
      return { id };
    });
  }
}
