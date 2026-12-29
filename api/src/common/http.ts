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
import { randomBytes } from 'node:crypto';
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
    // One message for each field, in words, with the field's own name so that a program can place it too.
    const errors = r.error.issues
      .filter((i, n, all) => all.findIndex((x) => x.path.join('.') === i.path.join('.')) === n)
      .slice(0, 8)
      .map((i) => ({ field: i.path.join('.'), message: said(i) }));
    throw new BadRequestException({
      message: errors.map((e) => (e.field ? `${named(e.field)}: ${e.message}` : e.message)).join('\n'),
      errors,
    });
  }
}
const ROWS: Record<string, string> = { lines: 'Line', allocations: 'Row' };
/** lines.0.unitPrice as "Line 1, unit price", and contactId as "Contact". */
export const named = (path: string) => {
  const parts: string[] = [];
  for (const p of path.split('.')) {
    if (/^\d+$/.test(p)) {
      const of = parts.pop();
      parts.push(`${(of && ROWS[of]) ?? 'Row'} ${Number(p) + 1}`);
    } else parts.push(p);
  }
  const text = parts
    .map((p) => (/ /.test(p) ? p : p.replace(/(?<=.)Ids?$/, '').replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)))
    .join(', ');
  return (text[0].toUpperCase() + text.slice(1)).replace(/\bpin\b/gi, 'PIN').replace(/^Etims\b/, 'eTIMS');
};
/** What is wrong, in plain words. Messages written for a rule are kept, and only the library's own are replaced. */
function said(i: z.core.$ZodIssue): string {
  if (!/^(Invalid|Too (big|small)|Unrecognized)/.test(i.message)) return i.message;
  if (i.code === 'invalid_type')
    return i.input === undefined || /received (undefined|null)/.test(i.message)
      ? 'This is required'
      : 'This is not the kind of value expected';
  if (i.code === 'invalid_format')
    return i.format === 'email'
      ? 'Enter an email address like name@example.com'
      : i.format === 'uuid'
        ? 'Choose one from the list'
        : 'This is not written the right way';
  if (i.code === 'too_big')
    return i.origin === 'string'
      ? `Use at most ${i.maximum} characters`
      : i.origin === 'array'
        ? `At most ${i.maximum} are allowed`
        : `No more than ${i.maximum}`;
  if (i.code === 'too_small')
    return i.origin === 'string'
      ? Number(i.minimum) <= 1
        ? 'This is required'
        : `Use at least ${i.minimum} characters`
      : i.origin === 'array'
        ? `At least ${i.minimum} is needed`
        : `At least ${i.minimum}`;
  if (i.code === 'invalid_value') return 'Choose one of the options';
  if (i.code === 'invalid_union') return 'This is not written the right way';
  return i.message;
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
/** Empty is allowed, because many people and small suppliers give none. */
export const zPin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^([A-Z]\d{9}[A-Z])?$/, 'A KRA PIN looks like A123456789B')
  .nullish()
  .transform((v) => v || null);
export const zPhone = z
  .string()
  .trim()
  .max(40)
  .regex(/^(\+?[\d\s()./-]*)$/, 'Use digits only, like 0712 345 678')
  .refine((v) => !v || v.replace(/\D/g, '').length >= 7, 'That number is too short')
  .nullish()
  .transform((v) => v || null);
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
      return res
        .status(e.getStatus())
        .json({ message: Array.isArray(m) ? m.join(', ') : m, ...(Array.isArray(body?.errors) ? { errors: body.errors } : {}) });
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
    // The same reference is in the log, so a report from a person leads straight to what happened.
    const reference = randomBytes(4).toString('hex').toUpperCase();
    this.log.error(`[${reference}] ${e?.stack ?? e}`);
    res
      .status(500)
      .json({
        message: `Something went wrong. Please try again. If it keeps happening, give this reference: ${reference}.`,
        reference,
      });
  }
}
