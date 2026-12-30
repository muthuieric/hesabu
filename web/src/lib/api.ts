import { keepPreviousData, QueryCache, QueryClient, useMutation, useQuery } from '@tanstack/react-query';
import Decimal from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** One for each field the server refused, when it said which. */
    public errors: { field: string; message: string }[] = [],
  ) {
    super(message);
  }
}
/** For answers that carry no message of their own, such as those of a proxy in front of the server. */
const PLAIN: Record<number, string> = {
  401: 'You were signed out. Sign in again.',
  403: 'You do not have the rights for this.',
  404: 'This was not found. It may have been removed.',
  413: 'That is too large to send.',
  429: 'Too many requests. Wait a minute and try again.',
  502: 'The server is restarting. Try again in a moment.',
  503: 'The server is busy. Try again in a moment.',
  504: 'The server took too long. Try again.',
};
let orgId = '';
export const setOrg = (id: string) => {
  orgId = id;
};

export async function api<T = any>(method: string, path: string, body?: unknown, org = orgId): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, {
      method,
      signal: AbortSignal.timeout(90_000),
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(org ? { 'x-org-id': org } : {}) },
    });
  } catch (e) {
    if ((e as Error)?.name === 'TimeoutError')
      throw new ApiError(
        0,
        method === 'GET' ? 'This took too long. Try again.' : 'No answer came in time. Check whether it was saved before you try again.',
      );
    throw new ApiError(
      0,
      navigator.onLine ? 'Cannot reach the server. Try again in a moment.' : 'You are offline. Connect to the internet and try again.',
    );
  }
  const text = await r.text().catch(() => '');
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: a proxy error page */
  }
  if (!r.ok) throw new ApiError(r.status, data?.message ?? PLAIN[r.status] ?? `The server returned an error (${r.status}).`, data?.errors);
  return data;
}

/** Downloads a file that needs the business header, which a plain link cannot send. */
export async function download(path: string, name: string) {
  const r = await fetch(`/api${path}`, { headers: { 'x-org-id': orgId } });
  if (!r.ok) throw new ApiError(r.status, (await r.json().catch(() => null))?.message ?? 'The download failed.');
  saveBlob(await r.blob(), name);
}
export function saveBlob(data: Blob, name: string) {
  const url = URL.createObjectURL(data),
    a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** What a file is attached to. A file with none of these is a receipt waiting for its expense. */
export interface FileOf {
  documentId?: string;
  contactId?: string;
  employeeId?: string;
}
export async function upload(file: Blob, name: string, of: FileOf = {}): Promise<{ id: string; filename: string }> {
  const type = file.type || (/\.pdf$/i.test(name) ? 'application/pdf' : 'image/jpeg');
  const r = await fetch(
    `/api/files?name=${encodeURIComponent(name.slice(0, 200))}${Object.entries(of)
      .map(([k, v]) => `&${k}=${v}`)
      .join('')}`,
    {
      method: 'POST',
      body: file,
      headers: { 'content-type': type, 'x-org-id': orgId },
    },
  ).catch(() => {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
  });
  const b = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, b?.message ?? 'The file could not be added.');
  return b;
}
/** Phone photos are often 5 to 10 MB. This makes them small enough to send over mobile data while staying readable. */
export async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file;
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' }),
      scale = Math.min(1, 1800 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error())), 'image/jpeg', 0.85));
  } catch {
    return file;
  }
}

export const queryClient: QueryClient = new QueryClient({
  // When a session ends while the app is open, this brings up the sign-in page instead of errors.
  queryCache: new QueryCache({
    onError: (e, q) => {
      if (e instanceof ApiError && e.status === 401 && q.queryKey[0] !== '/auth/me')
        void queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
    },
  }),
  defaultOptions: {
    queries: {
      retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
      refetchOnWindowFocus: false,
      // Going back to a screen within 20 seconds shows it at once. Saving anything reloads everything, so your own changes are always there.
      staleTime: 20_000,
    },
  },
});
/** Answers are stored per business, so one business's figures can never appear under another's name. */
export const useGet = <T = any>(path: string | null, list = false) => {
  const org = path === '/auth/me' ? '' : orgId;
  return useQuery<T>({
    queryKey: [path, org],
    queryFn: () => api<T>('GET', path!, undefined, org),
    enabled: path !== null,
    placeholderData: list ? keepPreviousData : undefined, // a list stays on screen while the next page or order loads
    staleTime: path === '/tax-rates' ? 300_000 : undefined,
  });
};

/** An action above the owner's limit gives this back instead of being done. The app then says so at the top of the page. */
export const isWaiting = (r: unknown) => (r as { waiting?: boolean } | null)?.waiting === true;

/** A short confirmation at the edge of the screen, for things whose result is not plain to see. */
export const tell = (text: string) => window.dispatchEvent(new CustomEvent('hesabu:tell', { detail: text }));
/** Whole days from today until a date. Below zero means it has passed. */
export const daysTo = (s: string) => Math.round((Date.parse(s.slice(0, 10)) - Date.parse(today())) / 86_400_000);

/** What was just deleted, so that the page showing it does not ask for it again on its way out. */
const gone = new Set<unknown>();
export const forget = (path: string) => gone.add(path);
/** Any change can affect many screens (balances, reports), so everything reloads after one. */
export const useSend = <V, R = any>(send: (v: V) => Promise<R>, done?: (r: R) => void) =>
  useMutation({
    mutationFn: send,
    onSuccess: async (r) => {
      if (isWaiting(r)) window.dispatchEvent(new Event('hesabu:waiting'));
      done?.(r);
      await queryClient.invalidateQueries({ predicate: (q) => !gone.has(q.queryKey[0]) });
    },
  });

/** Formats money text without ever converting it to a number. */
export function money(v: string | null | undefined): string {
  if (v == null) return '';
  const [whole, cents = ''] = v.replace('-', '').split('.');
  const s = `${whole.replace(/\B(?=(\d{3})+$)/g, ',')}.${cents.padEnd(2, '0').slice(0, 2)}`;
  return v.startsWith('-') && /[1-9]/.test(v) ? `(${s})` : s;
}
export const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);
/** 90 minutes as 1:30. */
export const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
/** "1:30", "1.5" or "2" as minutes, or null when it is none of these. */
export const toMinutes = (v: string) => {
  const t = v.trim(),
    c = /^(\d{1,2}):([0-5]\d)$/.exec(t);
  if (c) return Number(c[1]) * 60 + Number(c[2]);
  return /^\d{1,2}([.,]\d{1,2})?$/.test(t) ? Math.round(Number(t.replace(',', '.')) * 60) : null;
};
export const isNumber = (v: string) => /^\d+(\.\d+)?$/.test(v.trim());

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => iso(new Date());
export const addDays = (s: string, n: number) => {
  const [y, m, d] = s.split('-').map(Number);
  return iso(new Date(y, m - 1, d + n));
};
export const monthRange = (offset: number) => {
  const n = new Date();
  return {
    from: iso(new Date(n.getFullYear(), n.getMonth() + offset, 1)),
    to: iso(new Date(n.getFullYear(), n.getMonth() + offset + 1, 0)),
  };
};
export const date = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

export interface OrgInfo {
  id: string;
  name: string;
  tax_pin: string | null;
  currency: string;
  fiscal_start_month: number;
  lock_date: string | null;
  role: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  payment_details: string | null;
  features: string[];
  taxes: string[];
  operator: boolean;
  mayCreate: boolean;
  canEmail: boolean;
  /** Whether this person keeps the books of more than one business. */
  looksAfter: boolean;
  can: Record<string, 'none' | 'view' | 'edit'>;
  role_name: string;
  require_mfa: boolean;
  logo: string | null;
  approval_limit: string | null;
  /** Whether this person is linked to an employee here, and so has payslips and leave of their own. */
  on_payroll: boolean;
  /** What is sent to KRA besides invoices: 'stock', 'purchases'. */
  kra: string[];
}
export interface Account {
  id: string;
  code: string;
  name: string;
  type: string;
  subtype: string;
  system_key: string | null;
  is_active: boolean;
  balance: string | null;
}
