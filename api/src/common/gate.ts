import { ForbiddenException } from '@nestjs/common';
import { Area } from './access';
import { dec, Decimal, str } from './money';
import { audit, Ctx, Tx } from '../db/db.service';

export interface Request {
  kind: 'payment' | 'expense' | 'tax' | 'payroll' | 'journal' | 'loan';
  area: Area;
  amount: Decimal;
  summary: string;
  payload: unknown;
}

/**
 * Money leaving the business above the limit the owner set waits for a second person. Owners act at once, and so does everyone when no limit is set.
 * The screen gets { waiting: true } instead of the usual answer.
 */
export async function gate<T>(tx: Tx, ctx: Ctx, r: Request, run: () => Promise<T>): Promise<T | { waiting: true; id: string }> {
  const limit = (await tx.query('SELECT approval_limit FROM organizations WHERE id = $1', [ctx.orgId])).rows[0].approval_limit;
  if (limit === null || ctx.role === 'owner' || r.amount.lessThan(limit) || r.amount.isZero()) return run();
  if (ctx.key) throw new ForbiddenException('This needs a second person to agree, so it cannot be done with an access key.');
  // Tried first and undone, so a request that could never work is refused now and not after someone has approved it.
  await tx.query('SAVEPOINT trial');
  await run();
  await tx.query('ROLLBACK TO SAVEPOINT trial');
  const {
    rows: [a],
  } = await tx.query(
    'INSERT INTO approval_requests (org_id, kind, area, summary, amount, payload, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [ctx.orgId, r.kind, r.area, r.summary.slice(0, 300), str(dec(r.amount)), JSON.stringify(r.payload), ctx.userId],
  );
  await audit(tx, ctx, 'asked for approval of', r.area === 'payroll' ? 'payroll' : r.kind, a.id, { number: r.summary.slice(0, 120) });
  return { waiting: true, id: a.id };
}
