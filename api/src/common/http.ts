import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  createParamDecorator,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  PipeTransform,
  SetMetadata,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { z, ZodType } from 'zod';
import type { AppUser } from '../auth/sessions';
import type { Ctx } from '../db/db.service';

export interface AppRequest extends Request {
  user?: AppUser;
  ctx?: Ctx;
}

/** No sign-in needed. */
export const Public = () => SetMetadata('access', 'public');
/** Sign-in needed, but no business chosen. */
export const SignedIn = () => SetMetadata('access', 'signed-in');
/** Works even when a subscription has ended, such as downloading your own data. */
export const EvenUnpaid = () => SetMetadata('even-unpaid', true);
/** Only the owner of the business. */
export const OwnerOnly = () => SetMetadata('ownerOnly', true);

export const Org = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<AppRequest>().ctx);
export const User = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<AppRequest>().user);

@Injectable()
export class Zod<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value);
    if (r.success) return r.data;
    const i = r.error.issues[0];
    throw new BadRequestException(i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message);
  }
}

const realDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const zDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-31')
  .refine(realDate, 'That date does not exist');
/** Money travels as text, never as a JSON number. */
export const zMoney = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'Enter an amount like "1500.00"');
export const zPrice = z.string().regex(/^\d{1,11}(\.\d{1,4})?$/, 'Enter a number like "1500.00"');
export const zPercent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage like "5"')
  .refine((p) => Number(p) <= 100, 'No more than 100');
/** How much of the business's own currency one unit of another is worth. */
export const zRate = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,6})?$/, 'Enter a rate like "129.25"')
  .refine((r) => Number(r) > 0, 'The rate must be more than zero');
/** Invisible control characters have no place in names or notes, and can break other programs that read them. */
export const plain = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .toWellFormed()
    .trim();
export const zText = (max = 200) => z.string().transform(plain).pipe(z.string().min(1, 'This is required').max(max));
export const zOptional = (max = 200) =>
  z
    .string()
    .transform(plain)
    .pipe(z.string().max(max))
    .nullish()
    .transform((v) => v || null);
/** A name, on one line. */
export const zName = (max = 100) => zText(max).transform((s) => s.replace(/\s+/g, ' '));
export const zId = z.uuid();
export const zVoid = z.object({ date: zDate });

/** Turns database rule violations into clear messages, and hides anything unexpected. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      this.log.error(e?.stack ?? e);
      return res.end();
    }
    if (typeof e?.wait === 'number') res.setHeader('Retry-After', e.wait);
    if (e instanceof HttpException) {
      const body = e.getResponse() as any;
      const m = typeof body === 'string' ? body : body.message;
      return res.status(e.getStatus()).json({ message: Array.isArray(m) ? m.join(', ') : m });
    }
    if (typeof e?.code === 'string' && e.code.startsWith('HB')) return res.status(409).json({ message: e.message });
    if (e?.code === '23505') return res.status(409).json({ message: 'That already exists.' });
    if (e?.code === '23503') return res.status(400).json({ message: 'Something this refers to was not found.' });
    if (e?.code === '23514') return res.status(400).json({ message: 'Those values are not allowed.' });
    if (e?.code === '40P01') return res.status(409).json({ message: 'Someone else was changing the same records. Please try again.' });
    if (['22021', '22P02', '22P05'].includes(e?.code))
      return res.status(400).json({ message: 'That text has characters that cannot be used here.' });
    if (e?.code === '22003') return res.status(400).json({ message: 'That amount is too large.' });
    if (e?.code === '57014') return res.status(503).json({ message: 'That took too long. Try a shorter period.' });
    if (
      ['ECONNREFUSED', 'ECONNRESET', '53300', '57P01', '57P03'].includes(e?.code) ||
      /timeout exceeded when trying to connect|Connection terminated/.test(e?.message ?? '')
    ) {
      this.log.error(e.message);
      return res.status(503).json({ message: 'The database cannot be reached right now. Please try again in a moment.' });
    }
    if (e?.type === 'entity.parse.failed') return res.status(400).json({ message: 'The request is not valid JSON.' });
    if (typeof e?.type === 'string' && e.status === 400) return res.status(400).json({ message: 'The request could not be read.' });
    if (e instanceof URIError) return res.status(400).json({ message: 'That address is not valid.' });
    if (e?.type === 'entity.too.large') return res.status(413).json({ message: 'That file is too big. The limit is 5 MB.' });
    this.log.error(e?.stack ?? e);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
}
