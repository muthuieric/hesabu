/**
 * What the till keeps on this device so selling goes on without internet: names and prices of products, and sales not sent yet.
 * No costs, customers or balances are kept.
 */
export interface Item {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  kind: string;
  sale_price: string;
  tax_rate: string;
  quantity: string;
}
export interface Sale {
  id: string;
  shiftId: string;
  method: 'cash' | 'mpesa' | 'card';
  tendered: string | null;
  reference: string;
  soldAt: string;
  total: string;
  lines: { itemId: string; quantity: string; unitPrice: string; discountPercent: string | null }[];
}
export interface Kept {
  org: { id: string; name: string; tax_pin: string | null; phone: string | null; address: string | null; currency: string };
  person: string;
  till: { id: string; name: string; shift_id: string; mpesa: boolean; card: boolean };
  items: Item[];
  at: string;
}
export type Waiting = Sale & { error?: string };

const read = <T>(k: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null') as T | null;
  } catch {
    return null;
  }
};
const write = (k: string, v: unknown) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
};
export const kept = () => read<Kept>('till');
export const keep = (k: Kept | null) => write('till', k);
/** Kept per business, so a sale can never be sent to the wrong one. */
export const queued = (org: string) => read<Waiting[]>(`till-sales-${org}`) ?? [];
export const queue = (org: string, l: Waiting[]) => write(`till-sales-${org}`, l.length ? l : null);
