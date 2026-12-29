import { BadGatewayException, BadRequestException, Logger } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';

const log = new Logger('Cloudinary');
const API = () => process.env.CLOUDINARY_API ?? 'https://api.cloudinary.com';
export const CDN = () => process.env.CLOUDINARY_CDN ?? 'https://res.cloudinary.com';

/** CLOUDINARY_URL=cloudinary://key:secret@cloud-name, exactly as Cloudinary shows it. The secret stays on this server. */
function config() {
  const m = /^cloudinary:\/\/([^:/@\s<>]+):([^:/@\s<>]+)@([\w-]+)/.exec((process.env.CLOUDINARY_URL ?? '').trim());
  return m && { key: m[1], secret: m[2], cloud: m[3] };
}
export const canStoreImages = () => !!config();

/** Every field except the file and the key, in alphabetical order, followed by the secret. */
export const sign = (fields: Record<string, string>, secret: string) =>
  createHash('sha1')
    .update(
      Object.keys(fields)
        .sort()
        .map((k) => `${k}=${fields[k]}`)
        .join('&') + secret,
    )
    .digest('hex');

async function call(action: 'upload' | 'destroy', fields: Record<string, string>, file?: Blob) {
  const c = config();
  if (!c) throw new BadRequestException('Logos need Cloudinary. Add CLOUDINARY_URL to api/.env and restart.');
  const signed = { ...fields, timestamp: String(Math.floor(Date.now() / 1000)) },
    body = new FormData();
  for (const [k, v] of Object.entries(signed)) body.set(k, v);
  body.set('api_key', c.key);
  body.set('signature', sign(signed, c.secret));
  if (file) body.set('file', file, 'logo');
  let r: Response;
  try {
    r = await fetch(`${API()}/v1_1/${c.cloud}/image/${action}`, { method: 'POST', body, signal: AbortSignal.timeout(30_000) });
  } catch (e: any) {
    log.error(e?.message);
    throw new BadGatewayException('Cloudinary could not be reached. Try again in a moment.');
  }
  const data: any = await r.json().catch(() => null);
  if (!r.ok) {
    log.error(`${action}: ${r.status} ${data?.error?.message ?? ''}`);
    throw new BadGatewayException(
      r.status === 401 || r.status === 403 || r.status === 404
        ? 'Cloudinary did not accept the key. Check CLOUDINARY_URL in api/.env.'
        : r.status === 400
          ? 'Cloudinary could not read that picture. Try another file.'
          : 'Cloudinary returned an error. Try again in a moment.',
    );
  }
  return data;
}

/** The name is random, because anyone who has the address of a Cloudinary picture can open it. */
export async function storeLogo(data: Buffer, mime: string) {
  const id = `hesabu/logos/${randomBytes(16).toString('hex')}`;
  const r = await call(
    'upload',
    { public_id: id, transformation: 'c_limit,h_1200,w_1200' },
    new Blob([new Uint8Array(data)], { type: mime }),
  );
  return { id, version: Number(r.version) };
}
export const removeLogo = (id: string) =>
  call('destroy', { public_id: id, invalidate: 'true' }).catch((e) => log.warn(`An old logo was left behind: ${e?.message}`));

export interface HasLogo {
  logo_id?: string | null;
  logo_version?: string | number | null;
}
export function logoUrl(o: HasLogo, size = 'c_limit,h_160,w_480') {
  const c = config();
  return c && o.logo_id ? `${CDN()}/${c.cloud}/image/upload/${size}/v${o.logo_version}/${o.logo_id}.png` : null;
}

const kept = new Map<string, Buffer>();
/** The picture itself, for PDFs. If it cannot be fetched the PDF is still made, with the name alone. */
export async function logoFile(o: HasLogo): Promise<Buffer | null> {
  const url = logoUrl(o, 'c_limit,h_240,w_720');
  if (!url) return null;
  const hit = kept.get(url);
  if (hit) return hit;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' }),
      b = Buffer.from(await r.arrayBuffer());
    if (!r.ok || b.length > 2_000_000 || b.readUInt32BE(0) !== 0x89504e47) throw new Error(`status ${r.status}`);
    if (kept.size >= 100) kept.delete(kept.keys().next().value!);
    kept.set(url, b);
    return b;
  } catch (e: any) {
    log.warn(`Logo not available for a PDF: ${e?.message}`);
    return null;
  }
}
