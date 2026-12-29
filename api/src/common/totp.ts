import { createHmac, randomBytes } from 'node:crypto';

// Time-based codes as in RFC 6238: SHA-1, 6 digits, 30 seconds. This is what Google Authenticator, Authy, 1Password and the others expect.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newSecret = () => encode(randomBytes(20));
export function encode(b: Buffer) {
  let bits = '';
  for (const x of b) bits += x.toString(2).padStart(8, '0');
  return bits
    .match(/.{1,5}/g)!
    .map((g) => ALPHABET[Number.parseInt(g.padEnd(5, '0'), 2)])
    .join('');
}
function decode(s: string) {
  const bits = [...s].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map((g) => Number.parseInt(g, 2)));
}
export const stepAt = (ms = Date.now()) => Math.floor(ms / 30_000);
export function codeAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', decode(secret)).update(counter).digest(),
    at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** The step a code belongs to, or null. One step either side is allowed, because phone clocks drift. */
export function match(secret: string, code: string, after = 0) {
  const now = stepAt();
  return [now, now - 1, now + 1].find((s) => s > after && codeAt(secret, s) === code) ?? null;
}
export const uri = (secret: string, email: string) =>
  `otpauth://totp/${encodeURIComponent(`Hesabu:${email}`)}?secret=${secret}&issuer=Hesabu&algorithm=SHA1&digits=6&period=30`;
