import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';

/** Encrypts connection secrets before they reach the database, so a leaked backup does not leak them. */
const key = () => {
  const s = process.env.APP_SECRET ?? '';
  if (s.length < 32) throw new BadRequestException('Add APP_SECRET to api/.env first. Running "npm run setup" does this for you.');
  return createHash('sha256').update(s).digest();
};
export function seal(text: string) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function open(sealed: string) {
  const b = Buffer.from(sealed, 'base64');
  try {
    const d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException('The saved connection details cannot be read. APP_SECRET has changed, so enter them again.');
  }
}
