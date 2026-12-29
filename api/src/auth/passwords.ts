import { BadRequestException, Logger } from '@nestjs/common';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 32, COST)).toString('hex')}`;
}
// Compared against when the email is unknown, so both cases take the same time.
const nobody = hashPassword(randomBytes(12).toString('hex'));
export async function verifyPassword(password: string, stored?: string) {
  const [salt, hash] = (stored ?? (await nobody)).split(':');
  return timingSafeEqual(await scryptAsync(password, Buffer.from(salt, 'hex'), 32, COST), Buffer.from(hash, 'hex')) && !!stored;
}

const WORDS = [
  'password',
  'passw0rd',
  'qwerty',
  'qwertyuiop',
  'asdfghjkl',
  'letmein',
  'welcome',
  'iloveyou',
  'admin',
  'administrator',
  'changeme',
  'hesabu',
  'kenya',
  'nairobi',
  'mombasa',
  'safaricom',
  'mpesa',
  'football',
  'jesus',
  'jesuschrist',
  'secret',
];
const ROWS = '01234567890123456789 abcdefghijklmnopqrstuvwxyz qwertyuiopasdfghjklzxcvbnm 98765432109876543210';
const log = new Logger('Passwords');
/** Refuses passwords that are guessed first: common words with numbers on the end, rows of keys, and your own email. */
export async function checkNewPassword(password: string, email = '') {
  const p = password.toLowerCase(),
    word = p.replace(/[^a-z]+$|^[^a-z]+/g, ''),
    own = email.toLowerCase();
  if (
    WORDS.includes(word) ||
    WORDS.includes(word.slice(0, word.length / 2)) ||
    new Set(p).size < 5 ||
    ROWS.includes(p) ||
    (own && (p === own || p.replace(/[^a-z]/g, '') === own.split('@')[0].replace(/[^a-z]/g, '')))
  )
    throw new BadRequestException('That password is easy to guess. Try three or four unrelated words.');
  if (await leaked(password))
    throw new BadRequestException('That password has appeared in a data leak, so others may try it. Choose a different one.');
}
/**
 * Asks Have I Been Pwned, a free service, whether a password is in a known leak. Only the first 5 characters of its SHA-1 fingerprint are sent, which match hundreds
 * of passwords, so the service cannot tell which one was asked about. If it does not answer, the password is accepted.
 */
async function leaked(password: string) {
  const url = process.env.PASSWORD_LEAK_CHECK ?? 'https://api.pwnedpasswords.com/range/';
  if (url === 'off') return false;
  const h = createHash('sha1').update(password).digest('hex').toUpperCase();
  try {
    const r = await fetch(url + h.slice(0, 5), { headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(2500) });
    return (
      r.ok &&
      (await r.text()).split(/\r?\n/).some((l) => {
        const [rest, n] = l.split(':');
        return rest === h.slice(5) && Number(n) > 0;
      })
    );
  } catch (e: any) {
    log.warn(`The leak check did not answer: ${e?.message}`);
    return false;
  }
}
