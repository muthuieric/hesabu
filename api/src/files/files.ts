import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { Org, Zod, zId, zText } from '../common/http';
import { env } from '../env';
import { audit, Ctx, Db, Tx } from '../db/db.service';

/** Goes by what the file really is, not by what the browser says it is. */
export function kindOf(b: Buffer): string | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}
const Where = z
  .object({ name: zText(200), documentId: zId.optional(), contactId: zId.optional(), employeeId: zId.optional() })
  .refine((w) => [w.documentId, w.contactId, w.employeeId].filter(Boolean).length <= 1, 'Attach it to one thing');

/** Receipts and other papers. They live in the database, so one backup holds everything. */
@Needs('sales', 'purchases', 'payroll')
@Controller('files')
export class FilesController {
  constructor(private readonly db: Db) {}
  /** A file follows whatever it is attached to. One that is not attached yet is for an expense, and only the person who added it can use it. */
  private async mine(tx: Tx, ctx: Ctx, id: string, level: 'view' | 'edit') {
    const f = (
      await tx.query(
        'SELECT f.created_by, f.expense_id, f.employee_id, coalesce(d.kind, c.kind) AS kind FROM attachments f LEFT JOIN documents d ON d.id = f.document_id LEFT JOIN contacts c ON c.id = f.contact_id WHERE f.id = $1',
        [id],
      )
    ).rows[0];
    if (!f) throw new NotFoundException('File not found.');
    if (f.employee_id) return need(ctx, 'payroll', level);
    if (!f.kind && !f.expense_id && f.created_by !== ctx.userId) throw new NotFoundException('File not found.');
    need(ctx, f.kind ? areaOf(f.kind) : 'purchases', level);
  }

  @Post()
  add(@Org() ctx: Ctx, @Req() req: Request, @Query(new Zod(Where)) q: z.infer<typeof Where>) {
    const data = req.body;
    const mime = Buffer.isBuffer(data) ? kindOf(data) : null;
    if (!mime) throw new BadRequestException('Use a JPEG, PNG or WebP photo, or a PDF, up to 5 MB.');
    return this.db.run(ctx, async (tx) => {
      // Photos that were uploaded but never saved with anything.
      await tx.query(
        `DELETE FROM attachments WHERE document_id IS NULL AND expense_id IS NULL AND contact_id IS NULL AND employee_id IS NULL AND created_at < now() - interval '2 days'`,
      );
      const used = Number((await tx.query('SELECT coalesce(sum(size), 0) AS n FROM attachments')).rows[0].n);
      if (used + data.length > env.filesMb * 1_048_576)
        throw new BadRequestException(`This business has used all of its ${env.filesMb} MB for files. Remove some old ones first.`);
      const d = q.documentId && (await tx.query('SELECT kind FROM documents WHERE id = $1', [q.documentId])).rows[0];
      if (q.documentId && !d) throw new NotFoundException('Not found.');
      const c = q.contactId && (await tx.query('SELECT kind FROM contacts WHERE id = $1', [q.contactId])).rows[0];
      if (q.contactId && !c) throw new NotFoundException('Not found.');
      need(ctx, q.employeeId ? 'payroll' : d || c ? areaOf((d || c).kind) : 'purchases', 'edit');
      const e = q.employeeId && (await tx.query('SELECT name FROM employees WHERE id = $1', [q.employeeId])).rows[0];
      if (q.employeeId && !e) throw new NotFoundException('Employee not found.');
      const {
        rows: [f],
      } = await tx.query(
        'INSERT INTO attachments (org_id, filename, mime, size, data, document_id, created_by, contact_id, employee_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, filename, mime, size',
        [
          ctx.orgId,
          q.name.replace(/[^\p{L}\p{N}._ -]/gu, '_'),
          mime,
          data.length,
          data,
          q.documentId ?? null,
          ctx.userId,
          q.contactId ?? null,
          q.employeeId ?? null,
        ],
      );
      if (e) await audit(tx, ctx, 'added a file for', 'employee', q.employeeId!, { number: e.name });
      return f;
    });
  }
  @Get(':id')
  async get(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const f = await this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'view');
      return (await tx.query('SELECT * FROM attachments WHERE id = $1', [id])).rows[0];
    });
    if (!f) throw new NotFoundException('File not found.');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.send(f.data);
  }
  @HttpCode(204)
  @Delete(':id')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.run(ctx, async (tx) => {
      await this.mine(tx, ctx, id, 'edit');
      const r = await tx.query('DELETE FROM attachments WHERE id = $1 RETURNING filename', [id]);
      if (!r.rowCount) throw new NotFoundException('File not found.');
      await audit(tx, ctx, 'removed', 'file', id, { number: r.rows[0].filename });
    });
  }
}
