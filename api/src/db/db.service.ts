import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';
import { Can, rights, Role } from '../common/access';
import { env } from '../env';

// DATE columns stay as 'YYYY-MM-DD' text, so time zones can never shift them.
// NUMERIC already arrives as text, so money never becomes a JavaScript number.
types.setTypeParser(1082, (v) => v);

export type Tx = PoolClient;
/** Who is asking, and what they may do. Background jobs act as an accountant of the business they work for. */
export interface Ctx {
  userId: string;
  orgId: string;
  role: Role;
  can?: Can;
  readOnly?: boolean;
  /** Set when other software is asking, with an access key. */
  key?: string;
}

@Injectable()
export class Db implements OnModuleDestroy {
  // A query that runs away is stopped, and a full pool answers quickly instead of leaving people waiting.
  readonly pool = new Pool({
    connectionString: env.databaseUrl,
    max: Number(process.env.DB_CONNECTIONS ?? 10),
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
  });
  private readonly versions = new Map<string, number>();
  constructor() {
    this.pool.on('error', (e) => new Logger('Database').error(e.message));
  }

  /** Goes up every time something in the business changes. Kept reports depend on it. */
  version(orgId: string) {
    return this.versions.get(orgId) ?? 0;
  }

  /** Runs work in one transaction, limited by row-level security to this user and business. */
  async run<T>(
    who: { userId?: string; orgId?: string; role?: Role | 'operator'; can?: Can; readOnly?: boolean },
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const tx = await this.pool.connect();
    try {
      // Reading requests cannot write at all: PostgreSQL refuses it, whatever the code tries.
      await tx.query(who.readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
      await tx.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true), set_config('app.role', $3, true), set_config('app.can', $4, true)`,
        [
          who.userId ?? '',
          who.orgId ?? '',
          who.role ?? '',
          who.role && who.role !== 'operator' ? JSON.stringify(rights({ role: who.role, can: who.can })) : '',
        ],
      );
      const result = await work(tx);
      // PostgreSQL only gives a transaction a number when it writes, so this knows about every change without anyone having to report it.
      const done = (await tx.query('SELECT pg_current_xact_id_if_assigned() IS NOT NULL AS wrote; COMMIT')) as unknown as {
        rows: { wrote: boolean }[];
      }[];
      if (who.orgId && done[0].rows[0].wrote) this.versions.set(who.orgId, this.version(who.orgId) + 1);
      return result;
    } catch (e) {
      await tx.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      tx.release();
    }
  }

  onModuleDestroy() {
    return this.pool.end();
  }
}

export async function audit(tx: Tx, ctx: Ctx, action: string, entity: string, entityId: string | null, details?: unknown) {
  await tx.query('INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)', [
    ctx.orgId,
    ctx.userId,
    action,
    entity,
    entityId,
    details ? JSON.stringify(details) : null,
  ]);
}

/** Next number in a gap-free series. The row lock makes parallel requests wait their turn. */
export async function nextNumber(tx: Tx, orgId: string, name: string): Promise<number> {
  const r = await tx.query(
    `INSERT INTO counters (org_id, name, value) VALUES ($1,$2,1)
     ON CONFLICT (org_id, name) DO UPDATE SET value = counters.value + 1 RETURNING value`,
    [orgId, name],
  );
  return r.rows[0].value;
}
