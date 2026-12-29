import { BadGatewayException } from '@nestjs/common';
import { env } from '../env';

/** Talks to Safaricom's Daraja API. Knows nothing about invoices or the ledger. */
export interface DarajaConfig {
  environment: string;
  kind: string;
  shortcode: string;
  till: string | null;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
}
const host = (c: DarajaConfig) =>
  process.env.DARAJA_BASE_URL ?? (c.environment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke');
const tokens = new Map<string, { value: string; until: number }>();

async function token(c: DarajaConfig): Promise<string> {
  const key = `${c.environment}:${c.consumerKey}:${c.consumerSecret}`,
    hit = tokens.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const r = await fetch(`${host(c)}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { authorization: `Basic ${Buffer.from(`${c.consumerKey}:${c.consumerSecret}`).toString('base64')}` },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const b: any = await r?.json().catch(() => null);
  if (!r?.ok || !b?.access_token)
    throw new BadGatewayException(
      r ? 'Safaricom did not accept the consumer key and secret.' : 'Safaricom cannot be reached. Try again shortly.',
    );
  tokens.set(key, { value: b.access_token, until: Date.now() + (Number(b.expires_in) - 60) * 1000 });
  return b.access_token;
}
async function call(c: DarajaConfig, path: string, body: object) {
  const t = await token(c);
  const r = await fetch(`${host(c)}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return { ok: !!r?.ok, reached: !!r, body: (await r?.json().catch(() => null)) as any };
}
const stamp = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts()
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
};
const signed = (c: DarajaConfig) => {
  const t = stamp();
  return { BusinessShortCode: c.shortcode, Password: Buffer.from(`${c.shortcode}${c.passkey}${t}`).toString('base64'), Timestamp: t };
};

export async function pushPrompt(
  c: DarajaConfig,
  o: { phone: string; amount: number; reference: string; callback: string },
): Promise<string> {
  const r = await call(c, '/mpesa/stkpush/v1/processrequest', {
    ...signed(c),
    TransactionType: c.kind === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
    Amount: o.amount,
    PartyA: o.phone,
    PartyB: c.kind === 'till' ? c.till : c.shortcode,
    PhoneNumber: o.phone,
    CallBackURL: o.callback,
    AccountReference: o.reference.slice(0, 12),
    TransactionDesc: 'Invoice',
  });
  if (!r.ok || r.body?.ResponseCode !== '0' || !r.body?.CheckoutRequestID)
    throw new BadGatewayException(
      `Safaricom did not send the prompt: ${r.body?.errorMessage ?? r.body?.ResponseDescription ?? 'no answer'}.`,
    );
  return r.body.CheckoutRequestID;
}

/** Asks Safaricom directly how a prompt ended. Only this answer is trusted, never the callback by itself. */
export async function promptResult(
  c: DarajaConfig,
  checkoutId: string,
): Promise<{ state: 'pending' | 'paid' | 'failed'; detail?: string }> {
  const r = await call(c, '/mpesa/stkpushquery/v1/query', { ...signed(c), CheckoutRequestID: checkoutId });
  const code = r.ok ? String(r.body?.ResultCode ?? '') : '';
  if (code === '0') return { state: 'paid' };
  if (!code || code === '4999') return { state: 'pending', detail: r.body?.errorMessage };
  const known: Record<string, string> = {
    '1': 'Not enough money in the account.',
    '1032': 'The customer cancelled.',
    '1037': 'The phone could not be reached.',
    '1019': 'The request expired.',
    '2001': 'Wrong M-Pesa PIN.',
  };
  return { state: 'failed', detail: known[code] ?? String(r.body?.ResultDesc ?? 'The payment did not go through.').slice(0, 200) };
}

export async function registerUrls(c: DarajaConfig, base: string) {
  const r = await call(c, '/mpesa/c2b/v2/registerurl', {
    ShortCode: c.shortcode,
    ResponseType: 'Completed',
    ConfirmationURL: `${base}/confirm`,
    ValidationURL: `${base}/validate`,
  });
  if (!r.ok || !['0', '00000000'].includes(String(r.body?.ResponseCode)))
    throw new BadGatewayException(
      `Safaricom did not register the addresses: ${r.body?.errorMessage ?? r.body?.ResponseDescription ?? 'no answer'}.`,
    );
}
export const hookBase = (tokenValue: string) => `${env.publicUrl}/api/hooks/${tokenValue}`;
