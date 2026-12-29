import { BadGatewayException } from '@nestjs/common';

/** Africa's Talking. The username "sandbox" belongs to their free test system, which sends nothing to real phones. */
const address = (username: string) =>
  `${process.env.SMS_BASE_URL ?? (username === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com')}/version1/messaging`;

/** Sends one text message. The phone number is like 254712345678. */
export async function sendSms(s: { username: string; apiKey: string; sender: string | null }, to: string, message: string) {
  const r = await fetch(address(s.username), {
    method: 'POST',
    headers: { apiKey: s.apiKey, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: s.username, to: `+${to}`, message, ...(s.sender ? { from: s.sender } : {}) }),
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  }).catch(() => null);
  if (!r) throw new BadGatewayException("Africa's Talking cannot be reached. Try again in a moment.");
  if (r.status === 401) throw new BadGatewayException("Africa's Talking did not accept the username or API key.");
  const b: any = await r.json().catch(() => null),
    one = b?.SMSMessageData?.Recipients?.[0];
  // 100 to 102 mean processed, sent and queued.
  if (!one || ![100, 101, 102].includes(Number(one.statusCode)))
    throw new BadGatewayException(
      `The message was not sent: ${String(one?.status ?? b?.SMSMessageData?.Message ?? `error ${r.status}`).slice(0, 200)}`,
    );
}
