import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { of, tap } from 'rxjs';
import { Db } from '../db/db.service';
import { env } from '../env';
import { rights } from './access';
import type { AppRequest } from './http';

/** Keeps the answer until something in the business changes. For reads that add up many rows, such as reports. */
export const Cached = () => SetMetadata('cached', true);
const MOST = 500;

/**
 * Answers are kept per business and set of permissions, together with the business's change number (see Db.run). Any write moves that number on, so an
 * old answer is never found again. The time limit only matters when something outside this server edits the database.
 * Access is checked before this runs, on every request.
 */
@Injectable()
export class CacheInterceptor implements NestInterceptor {
  private readonly kept = new Map<string, { version: number; until: number; value: unknown }>();
  constructor(
    private readonly db: Db,
    private readonly reflector: Reflector,
  ) {}

  intercept(c: ExecutionContext, next: CallHandler) {
    const http = c.switchToHttp(),
      req = http.getRequest<AppRequest>();
    if (
      !req.ctx ||
      req.method !== 'GET' ||
      !env.cacheSeconds ||
      !this.reflector.getAllAndOverride<boolean>('cached', [c.getHandler(), c.getClass()])
    )
      return next.handle();
    // The change number is read before the work starts. If a write lands meanwhile, this answer is stored under the old number and never used.
    const key = `${req.ctx.orgId}|${JSON.stringify(rights(req.ctx))}|${req.originalUrl}`,
      version = this.db.version(req.ctx.orgId),
      hit = this.kept.get(key);
    const found = !!hit && hit.version === version && hit.until > Date.now();
    http.getResponse<Response>().setHeader('X-Cache', found ? 'hit' : 'miss');
    if (found) return of(hit.value);
    return next.handle().pipe(
      tap((value) => {
        this.kept.delete(key);
        this.kept.set(key, { version, until: Date.now() + env.cacheSeconds * 1000, value });
        if (this.kept.size > MOST) this.kept.delete(this.kept.keys().next().value!);
      }),
    );
  }
}
