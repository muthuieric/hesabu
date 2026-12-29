import { z } from 'zod';
import { zDate } from './http';

const SIZE = 50;
export function paging(page?: string, size = SIZE) {
  const n = Math.min(Math.max(Number.parseInt(page ?? '1', 10) || 1, 1), 100_000);
  return {
    limit: size,
    offset: (n - 1) * size,
    result: <T>(rows: T[], total: number) => ({ rows, total, page: n, pages: Math.max(1, Math.ceil(total / size)) }),
  };
}

/** What every list accepts: a page, words to look for, a date range and a column to sort by. */
export const listFields = {
  page: z.string().max(10).optional(),
  size: z.coerce.number().int().min(1).max(100).optional(),
  q: z.string().trim().max(80).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  sort: z.string().max(20).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
};
export const contains = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

/** Builds a WHERE clause. Values always travel separately from the SQL, never inside it. */
export class Where {
  readonly args: unknown[] = [];
  private readonly parts: string[] = [];
  /** Each ? stands for the next value. */
  add(sql: string, ...values: unknown[]) {
    let i = 0;
    this.parts.push(sql.replace(/\?/g, () => `$${this.args.push(values[i++])}`));
    return this;
  }
  /** Text in any of the columns, or an exact amount such as 1,500. */
  search(q: string | undefined, columns: string[], amount?: string) {
    if (!q) return this;
    const text = this.args.push(contains(q)),
      any = columns.map((c) => `${c} ILIKE $${text}`);
    if (amount && /^\d[\d,]{0,15}(\.\d{1,2})?$/.test(q)) any.push(`${amount} = $${this.args.push(q.replace(/,/g, ''))}::numeric`);
    this.parts.push(`(${any.join(' OR ')})`);
    return this;
  }
  dates(column: string, from?: string, to?: string) {
    if (from) this.add(`${column} >= ?`, from);
    if (to) this.add(`${column} <= ?`, to);
    return this;
  }
  toString() {
    return this.parts.length ? `WHERE ${this.parts.join(' AND ')}` : '';
  }
}

/** Only the columns named here can be sorted by. Anything else gets the usual order, so a request can never add SQL. */
export function orderBy(columns: Record<string, string>, q: { sort?: string; dir?: 'asc' | 'desc' }, usual: string, tie: string) {
  if (!q.sort || !Object.hasOwn(columns, q.sort)) return `ORDER BY ${usual}`;
  return `ORDER BY ${columns[q.sort]} ${q.dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, ${tie}`;
}
