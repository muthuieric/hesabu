import { Logger } from '@nestjs/common';
import { env } from '../env';

export const todayHere = () => new Date().toLocaleDateString('en-CA', { timeZone: env.timeZone });
/** Runs work every few seconds, never overlapping itself. */
export function every(seconds: number, name: string, work: () => Promise<unknown>) {
  if (process.env.DISABLE_JOBS) return undefined;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await work();
    } catch (e: any) {
      new Logger(name).error(e?.stack ?? e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, seconds * 1000);
}
