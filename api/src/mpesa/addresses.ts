import { BlockList, isIP } from 'node:net';

/**
 * Where Safaricom's payment messages are widely reported to come from. Safaricom does not publish this list openly and may change it,
 * so MPESA_ADDRESSES replaces it. A message from anywhere else is kept for a person to check, never lost and never believed.
 */
const USUAL =
  '196.201.214.200,196.201.214.206,196.201.214.207,196.201.214.208,196.201.213.114,196.201.213.44,196.201.212.127,196.201.212.138,196.201.212.129,196.201.212.136,196.201.212.74,196.201.212.69';

const plain = (ip = '') => ip.replace(/^::ffff:(?=\d+\.)/i, '');

export function fromSafaricom(ip: string | undefined, setting = process.env.MPESA_ADDRESSES || USUAL) {
  const from = plain(ip),
    kind = isIP(from);
  if (!kind) return false;
  const list = new BlockList();
  for (const x of setting.split(',')) {
    const [address, bits] = x.trim().split('/'),
      v = isIP(address!);
    // A mistyped entry lets nobody in.
    if (!v || (bits !== undefined && !/^\d{1,3}$/.test(bits)) || Number(bits ?? 0) > (v === 4 ? 32 : 128)) continue;
    const family = v === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) list.addAddress(address!, family);
    else list.addSubnet(address!, Number(bits), family);
  }
  return list.check(from, kind === 4 ? 'ipv4' : 'ipv6');
}
