import { BadGatewayException, BadRequestException } from '@nestjs/common';

/** Talks to Paystack. Knows nothing about invoices or the ledger. Paystack counts money in cents. */
const host = () => process.env.PAYSTACK_BASE_URL ?? 'https://api.paystack.co';

async function call(key: string, method: string, path: string, body?: object) {
  const r = await fetch(`${host()}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!r || r.status >= 500) throw new BadGatewayException('Paystack cannot be reached. Try again shortly.');
  return { code: r.status, ok: r.ok, body: (await r.json().catch(() => null)) as any };
}

/** Refuses a mistyped key when it is saved, not when a customer is trying to pay. */
export async function checkKey(key: string) {
  const r = await call(key, 'GET', '/transaction?perPage=1');
  if (r.code === 401 || r.code === 403) throw new BadRequestException('Paystack did not accept this secret key.');
  if (!r.ok) throw new BadGatewayException('Paystack could not check the key. Try again shortly.');
}

/** Opens a payment and gives back the address of Paystack's own page, where the card is typed. */
export async function openPayment(key: string, o: { email: string; cents: number; reference: string; back: string }): Promise<string> {
  const r = await call(key, 'POST', '/transaction/initialize', {
    email: o.email,
    amount: String(o.cents),
    currency: 'KES',
    reference: o.reference,
    callback_url: o.back,
    channels: ['card'],
  });
  const url = String(r.body?.data?.authorization_url ?? '');
  if (!r.ok || !r.body?.status) throw new BadGatewayException(`Paystack did not open the payment: ${r.body?.message ?? 'no answer'}.`);
  // Customers are only ever sent to Paystack.
  let to: URL | null = null;
  try {
    to = new URL(url);
  } catch {
    /* refused below */
  }
  if (to?.protocol !== 'https:' || !/(^|\.)paystack\.(com|co)$/.test(to.hostname))
    throw new BadGatewayException('Paystack gave an address that was not expected.');
  return url;
}

export interface Outcome {
  /** 'unknown' means this Paystack account has no such payment. */
  state: string;
  paid: boolean;
  cents: number;
  feeCents: number;
  currency: string;
  live: boolean;
  paidAt: string | null;
  detail: string | null;
}
const whole = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
/** Asks Paystack how a payment stands. Only this answer is trusted. */
export async function outcome(key: string, reference: string): Promise<Outcome> {
  const r = await call(key, 'GET', `/transaction/verify/${encodeURIComponent(reference)}`),
    d = r.body?.data;
  const none = { paid: false, cents: 0, feeCents: 0, currency: '', live: false, paidAt: null, detail: null };
  if (r.code === 401 || r.code === 403) throw new BadGatewayException('Paystack no longer accepts the saved secret key.');
  if (r.code === 429) throw new BadGatewayException('Paystack is busy. Try again shortly.');
  if (!r.ok || !d || d.reference !== reference) return { ...none, state: 'unknown' };
  return {
    state: String(d.status),
    paid: d.status === 'success',
    cents: whole(d.amount),
    feeCents: whole(d.fees),
    currency: String(d.currency),
    live: d.domain === 'live',
    paidAt: typeof d.paid_at === 'string' ? d.paid_at : null,
    detail: typeof d.gateway_response === 'string' ? d.gateway_response.slice(0, 200) : null,
  };
}
