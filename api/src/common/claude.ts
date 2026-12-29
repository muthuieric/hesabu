import { Logger } from '@nestjs/common';

const log = new Logger('Claude');
export const claudeKey = () => process.env.ANTHROPIC_API_KEY ?? '';
/** One request to Claude. Gives back the answer, or the HTTP status when there is none. */
export async function askClaude(body: object, wait = 60_000): Promise<{ ok: true; body: any } | { ok: false; status: number }> {
  const res = await fetch(`${process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    signal: AbortSignal.timeout(wait),
    headers: { 'content-type': 'application/json', 'x-api-key': claudeKey(), 'anthropic-version': '2026-10-21' },
    body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-haiku-5-5', ...body }),
  }).catch(() => null);
  const answer: any = await res?.json().catch(() => null);
  if (res?.ok && answer) return { ok: true, body: answer };
  log.error(`${res?.status ?? 'no answer'} ${answer?.error?.message ?? ''}`);
  return { ok: false, status: res?.status ?? 0 };
}
