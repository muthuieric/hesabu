import { HttpException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** One home or office on IPv6 owns billions of addresses, so those are counted by the network part. */
export const network = (ip = '') => (ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') : ip);
@Injectable()
export class AddressGuard extends ThrottlerGuard {
  protected async getTracker(req: { ip?: string }) {
    return network(req.ip);
  }
}

export class TooMany extends HttpException {
  constructor(
    readonly wait: number,
    message = 'Too many requests.',
  ) {
    super(`${message} Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`, 429);
  }
}

/** Counts events per key in a fixed window. Kept in memory, so counts are per server and start again after a restart. */
@Injectable()
export class Limits implements OnModuleDestroy {
  private readonly seen = new Map<string, { n: number; ends: number }>();
  private readonly tidy = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of this.seen) if (v.ends <= now) this.seen.delete(k);
  }, 60_000).unref();
  onModuleDestroy() {
    clearInterval(this.tidy);
  }

  /** Seconds left to wait when the limit is already used up, otherwise 0. */
  waiting(key: string, limit: number) {
    const s = this.seen.get(key),
      now = Date.now();
    return s && s.ends > now && s.n >= limit ? Math.max(1, Math.ceil((s.ends - now) / 1000)) : 0;
  }
  add(key: string, seconds: number) {
    const s = this.seen.get(key),
      now = Date.now();
    if (s && s.ends > now) s.n++;
    else this.seen.set(key, { n: 1, ends: now + seconds * 1000 });
  }
  /** Counts one, or refuses. */
  use(key: string, limit: number, seconds: number, message?: string) {
    const wait = this.waiting(key, limit);
    if (wait) throw new TooMany(wait, message);
    this.add(key, seconds);
  }
  clear(key: string) {
    this.seen.delete(key);
  }
}
