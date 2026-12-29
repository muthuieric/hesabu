import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  BranchSelect,
  Dialog,
  Empty,
  Field,
  Load,
  Money,
  Page,
  Problem,
  Select,
  Text,
  useAccounts,
  useCanEdit,
  useOrg,
} from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { api, ApiError, date, Decimal, isNumber, money, queryClient, setOrg, trim, useGet, useSend } from '../../lib/api';
import { lineNet } from '../sales/Lines';
import { Item, keep, Kept, kept, queue, queued, Sale, Waiting } from './offline';

const AMOUNT = { inputMode: 'decimal', pattern: '\\s*\\d+(\\.\\d{1,2})?\\s*', title: 'An amount like 1500.00, without commas' };
const METHOD: Record<string, string> = { cash: 'Cash', mpesa: 'M-Pesa', card: 'Card' };
interface Row {
  item: Item;
  quantity: string;
  discount: string;
}
/** Worked out exactly as the server does: each line to two decimals, before VAT and then its VAT. */
const sums = (rows: Row[]) => {
  const each = rows.map((r) => {
    const net = lineNet(isNumber(r.quantity) ? r.quantity : '0', r.item.sale_price, isNumber(r.discount) ? r.discount : '0');
    return { net, tax: net.times(r.item.tax_rate).div(100).toDecimalPlaces(2) };
  });
  const net = each.reduce((a, l) => a.plus(l.net), new Decimal(0)),
    tax = each.reduce((a, l) => a.plus(l.tax), new Decimal(0));
  return { each: each.map((l) => l.net.plus(l.tax).toFixed(2)), net: net.toFixed(2), tax: tax.toFixed(2), total: net.plus(tax).toFixed(2) };
};
const shelf = (i: Item) => new Decimal(i.sale_price).times(new Decimal(100).plus(i.tax_rate)).div(100).toDecimalPlaces(2).toFixed(2);

/** Choosing, opening and closing a till. */
export function Till() {
  const org = useOrg(),
    q = useGet<any[]>('/till'),
    edit = useCanEdit('sales'),
    owner = org.role === 'owner';
  // Kept as it was when selling began, so the result of closing stays on screen after the list below has changed.
  const [till, setTill] = useState<any>(null),
    [setup, setSetup] = useState<any>(null),
    [opening, setOpening] = useState<any>(null),
    [past, setPast] = useState(false);
  if (till)
    return (
      <Counter
        k={{
          org: { id: org.id, name: org.name, tax_pin: org.tax_pin, phone: org.phone, address: org.address, currency: org.currency },
          person: '',
          till: { id: till.id, name: till.name, shift_id: till.shift_id, mpesa: !!till.mpesa_account_id, card: !!till.card_account_id },
          items: [],
          at: '',
        }}
        leave={() => setTill(null)}
      />
    );
  return (
    <Page
      title="Till"
      actions={
        <>
          <button onClick={() => setPast(true)}>Past days</button>
          {owner && <button onClick={() => setSetup({})}>Add a till</button>}
        </>
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>
              {owner
                ? 'Add a till to sell over the counter. Scan or tap products, take cash or M-Pesa, and print a receipt.'
                : 'The owner has not set up a till yet.'}
            </Empty>
          ) : (
            <div className="tills">
              {rows
                .filter((t) => t.is_active || owner)
                .map((t) => (
                  <section key={t.id}>
                    <h2>
                      {t.name} {!t.is_active && <Badge s={['Off', 'plain']} />}
                    </h2>
                    <p className="muted">
                      {t.location ?? 'Main store'}.{' '}
                      {t.shift_id
                        ? `Opened by ${t.opened_by}, ${new Date(t.opened_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.`
                        : 'Closed.'}
                    </p>
                    <p className="calls">
                      {edit && t.is_active && (
                        <button className="primary" onClick={() => (t.shift_id ? setTill(t) : setOpening(t))}>
                          {t.shift_id ? 'Sell' : 'Open the till'}
                        </button>
                      )}
                      {owner && !t.shift_id && <button onClick={() => setSetup(t)}>Edit</button>}
                    </p>
                  </section>
                ))}
            </div>
          )
        }
      </Load>
      {setup && <Setup t={setup} onClose={() => setSetup(null)} />}
      {opening && (
        <Open
          t={opening}
          onClose={() => setOpening(null)}
          done={(shift) => {
            setTill({ ...opening, shift_id: shift });
            setOpening(null);
          }}
        />
      )}
      {past && <Past onClose={() => setPast(false)} />}
    </Page>
  );
}
/** The same counter when the app was opened without internet. */
export function OfflineTill() {
  const k = kept()!;
  setOrg(k.org.id);
  const [back, setBack] = useState(false);
  useEffect(() => {
    const on = () => setBack(true),
      off = () => setBack(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return (
    <main className="gate-till">
      {back ? (
        <p className="notice good" role="status">
          The internet is back.{' '}
          <button className="link" onClick={() => window.location.reload()}>
            Open Hesabu
          </button>
        </p>
      ) : (
        <p className="notice warn">There is no internet. You can go on selling, and the sales are sent when it is back.</p>
      )}
      <Counter k={k} leave={() => window.location.reload()} />
    </main>
  );
}

function Setup({ t, onClose }: { t: any; onClose: () => void }) {
  const { bank } = useAccounts();
  const [f, setF] = useState({
      name: t.name ?? 'Till 1',
      locationId: t.location_id ?? '',
      cashAccountId: t.cash_account_id ?? '',
      mpesaAccountId: t.mpesa_account_id ?? '',
      cardAccountId: t.card_account_id ?? '',
    }),
    [on, setOn] = useState<boolean>(t.is_active ?? true),
    set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const send = useSend(
    () =>
      api(t.id ? 'PUT' : 'POST', `/till${t.id ? `/${t.id}` : ''}`, {
        ...f,
        locationId: f.locationId || null,
        mpesaAccountId: f.mpesaAccountId || null,
        cardAccountId: f.cardAccountId || null,
        isActive: on,
      }),
    onClose,
  );
  return (
    <Dialog title={t.id ? `Edit ${t.name}` : 'Add a till'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Name" value={f.name} set={set('name')} required />
        <div className="grid2">
          <BranchSelect value={f.locationId} set={set('locationId')} />
          <Select label="Cash goes into" value={f.cashAccountId} set={set('cashAccountId')} placeholder="Choose…" options={bank} />
          <Select
            label="M-Pesa goes into"
            value={f.mpesaAccountId}
            set={set('mpesaAccountId')}
            required={false}
            placeholder="Not taken here"
            options={bank}
          />
          <Select
            label="Card payments go into"
            value={f.cardAccountId}
            set={set('cardAccountId')}
            required={false}
            placeholder="Not taken here"
            options={bank}
          />
        </div>
        <p className="muted">Give each till a cash account of its own under Accounting, so its count can be checked.</p>
        <label className="check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> In use
        </label>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save till
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Open({ t, onClose, done }: { t: any; onClose: () => void; done: (shift: string) => void }) {
  const [float, setFloat] = useState('');
  const send = useSend(
    () => api('POST', '/till/shifts', { tillId: t.id, float: float.trim() || '0' }),
    (r) => done(r.id),
  );
  return (
    <Dialog title={`Open ${t.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text
          label="Cash in the drawer now"
          value={float}
          set={setFloat}
          hint="Count the change you are starting with."
          {...AMOUNT}
          autoFocus
        />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Open the till
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Counter({ k, leave }: { k: Kept; leave: () => void }) {
  const q = useGet<Item[]>(`/till/items?tillId=${k.till.id}`),
    old = useMemo(() => kept(), []),
    items = q.data ?? (old?.till.id === k.till.id ? old.items : k.items);
  const [rows, setRows] = useState<Row[]>([]),
    [find, setFind] = useState(''),
    [note, setNote] = useState(''),
    [paying, setPaying] = useState(false),
    [closing, setClosing] = useState(false),
    [receipt, setReceipt] = useState<(Sale & { number?: string; rows: Row[] }) | null>(null),
    [waiting, setWaiting] = useState<Waiting[]>(() => queued(k.org.id)),
    [scan, setScan] = useState(false),
    box = useRef<HTMLInputElement>(null),
    busy = useRef(false);
  useEffect(() => {
    if (q.data) keep({ ...k, items: q.data, at: new Date().toISOString() });
  }, [q.data]);
  const save = (l: Waiting[]) => {
    setWaiting(l);
    queue(k.org.id, l);
  };

  /** Sends what is waiting, oldest first. One that the server refuses stays in the list with its reason, and the others go on. */
  const flush = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (const s of queued(k.org.id)) {
        if (s.error) continue;
        const { error: _, ...body } = s;
        try {
          await api('POST', '/till/sales', body);
          save(queued(k.org.id).filter((x) => x.id !== s.id));
        } catch (e) {
          if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || e.status === 401 || e.status === 429) return; // try again later
          save(queued(k.org.id).map((x) => (x.id === s.id ? { ...x, error: (e as Error).message } : x)));
        }
      }
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => {
    void flush();
    const t = setInterval(flush, 20_000);
    window.addEventListener('online', flush);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', flush);
    };
  }, []);

  const add = (i: Item) => {
    setRows((l) => {
      const at = l.findIndex((r) => r.item.id === i.id);
      return at < 0
        ? [...l, { item: i, quantity: '1', discount: '' }]
        : l.map((r, j) => (j === at ? { ...r, quantity: isNumber(r.quantity) ? new Decimal(r.quantity).plus(1).toString() : '1' } : r));
    });
    setFind('');
    setNote('');
    box.current?.focus();
  };
  const words = find.trim().toLowerCase(),
    shown = items.filter((i) => !words || `${i.name} ${i.sku} ${i.barcode ?? ''}`.toLowerCase().includes(words)).slice(0, 60);
  // A scanner types the code and then presses Enter.
  const enter = (e: FormEvent) => {
    e.preventDefault();
    const exact = items.find((i) => i.barcode === find.trim() || i.sku.toLowerCase() === words);
    if (exact) add(exact);
    else if (shown.length === 1) add(shown[0]);
    else if (words) setNote(`Nothing has the code ${find.trim()}.`);
  };
  const patch = (id: string, p: Partial<Row>) => setRows(rows.map((r) => (r.item.id === id ? { ...r, ...p } : r)));
  const s = sums(rows),
    good =
      rows.length > 0 &&
      rows.every(
        (r) => isNumber(r.quantity) && Number(r.quantity) > 0 && (!r.discount || (isNumber(r.discount) && Number(r.discount) <= 100)),
      );

  const pay = async (p: { method: Sale['method']; tendered: string | null; reference: string }) => {
    const sale: Sale = {
      id: crypto.randomUUID?.() ?? uuid(),
      shiftId: k.till.shift_id,
      ...p,
      soldAt: new Date().toISOString(),
      total: s.total,
      lines: rows.map((r) => ({
        itemId: r.item.id,
        quantity: r.quantity.trim(),
        unitPrice: trim(r.item.sale_price),
        discountPercent: r.discount.trim() || null,
      })),
    };
    let number: string | undefined;
    try {
      number = (await api('POST', '/till/sales', sale)).number;
      void queryClient.invalidateQueries();
    } catch (e) {
      // Only a lost connection is kept for later. If the server said no, the person at the till has to know now.
      if (!(e instanceof ApiError) || e.status !== 0) throw e;
      if (!queue(k.org.id, [...queued(k.org.id), sale]))
        throw new Error('This device cannot keep the sale. Write it down and try again when the internet is back.');
      setWaiting(queued(k.org.id));
    }
    setReceipt({ ...sale, number, rows });
    setRows([]);
    setPaying(false);
  };
  return (
    <div className="till">
      <header>
        <h1>{k.till.name}</h1>
        <div className="actions">
          <button onClick={leave}>Back</button>
          <button onClick={() => setClosing(true)}>Close the till</button>
        </div>
      </header>
      {waiting.length > 0 && (
        <div className={`notice ${waiting.some((w) => w.error) ? 'bad' : 'warn'}`} role="status">
          <p>
            {waiting.length === 1 ? 'One sale is' : `${waiting.length} sales are`} waiting to be sent, and only on this device until then.
          </p>
          {waiting
            .filter((w) => w.error)
            .map((w) => (
              <p key={w.id}>
                {money(w.total)} by {METHOD[w.method]}, {date(w.soldAt)}: {w.error}{' '}
                <button className="link" onClick={() => save(waiting.map((x) => (x.id === w.id ? { ...x, error: undefined } : x)))}>
                  Try again
                </button>{' '}
                <button
                  className="link"
                  onClick={() =>
                    window.confirm('Remove this sale? It will not be in your books. Write it down first.') &&
                    save(waiting.filter((x) => x.id !== w.id))
                  }
                >
                  Remove
                </button>
              </p>
            ))}
          <button onClick={() => void flush()}>Send now</button>
        </div>
      )}
      <div className="counter">
        <section className="goods">
          <form onSubmit={enter} className="scan">
            <label className="sr" htmlFor="scan">
              Scan or search
            </label>
            <input
              id="scan"
              ref={box}
              type="search"
              autoFocus
              autoComplete="off"
              placeholder="Scan a barcode or type a name"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
            {'BarcodeDetector' in window && (
              <button type="button" onClick={() => setScan(true)}>
                Use camera
              </button>
            )}
          </form>
          {note && (
            <p className="late" role="status">
              {note}
            </p>
          )}
          {items.length === 0 ? (
            q.isLoading ? (
              <p className="muted">Loading…</p>
            ) : (
              <Problem error={q.error ?? new Error('Add products first, under Products.')} />
            )
          ) : (
            <div className="tiles">
              {shown.map((i) => {
                const none = i.kind === 'stock' && Number(i.quantity) <= 0;
                return (
                  <button key={i.id} type="button" onClick={() => add(i)} className={none ? 'none' : ''}>
                    <b>{i.name}</b>
                    <span className="num">{money(shelf(i))}</span>
                    {i.kind === 'stock' && <small>{none ? 'None left' : `${trim(i.quantity)} left`}</small>}
                  </button>
                );
              })}
            </div>
          )}
        </section>
        <section className="basket" aria-label="This sale">
          {rows.length === 0 ? (
            <p className="muted">Scan or tap a product to begin.</p>
          ) : (
            <ul>
              {rows.map((r, i) => (
                <li key={r.item.id}>
                  <div>
                    <b>{r.item.name}</b>
                    <span className="num">{money(s.each[i])}</span>
                  </div>
                  <div>
                    <button
                      type="button"
                      aria-label={`One less ${r.item.name}`}
                      onClick={() =>
                        Number(r.quantity) > 1
                          ? patch(r.item.id, { quantity: new Decimal(r.quantity).minus(1).toString() })
                          : setRows(rows.filter((x) => x !== r))
                      }
                    >
                      −
                    </button>
                    <input
                      aria-label={`Quantity of ${r.item.name}`}
                      className="r"
                      inputMode="decimal"
                      value={r.quantity}
                      onChange={(e) => patch(r.item.id, { quantity: e.target.value })}
                    />
                    <button type="button" aria-label={`One more ${r.item.name}`} onClick={() => add(r.item)}>
                      +
                    </button>
                    <input
                      aria-label={`Discount on ${r.item.name}, %`}
                      className="r"
                      inputMode="decimal"
                      placeholder="% off"
                      value={r.discount}
                      onChange={(e) => patch(r.item.id, { discount: e.target.value })}
                    />
                    <button type="button" className="quiet" onClick={() => setRows(rows.filter((x) => x !== r))}>
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="muted split">
            VAT included <span className="num">{money(s.tax)}</span>
          </p>
          <p className="to-pay">
            Total {k.org.currency} <span className="num">{money(s.total)}</span>
          </p>
          <button className="primary wide" disabled={!good || !/[1-9]/.test(s.total)} onClick={() => setPaying(true)}>
            Take payment
          </button>
        </section>
      </div>
      {paying && <Pay total={s.total} till={k.till} pay={pay} onClose={() => setPaying(false)} />}
      {receipt && <Receipt r={receipt} k={k} onClose={() => setReceipt(null)} />}
      {closing && <Close k={k} waiting={waiting.length} onClose={() => setClosing(false)} done={leave} />}
      {scan && (
        <Camera
          found={(c) => {
            const i = items.find((x) => x.barcode === c);
            setScan(false);
            if (i) add(i);
            else setNote(`Nothing has the code ${c}.`);
          }}
          onClose={() => setScan(false)}
        />
      )}
    </div>
  );
}
/** Browsers only offer randomUUID on secure pages, and a shop's own network may not be one. */
const uuid = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
};

function Pay({ total, till, pay, onClose }: { total: string; till: Kept['till']; pay: (p: any) => Promise<void>; onClose: () => void }) {
  const [method, setMethod] = useState<Sale['method']>('cash'),
    [given, setGiven] = useState(''),
    [reference, setRef] = useState(''),
    [error, setError] = useState<Error | null>(null),
    [busy, setBusy] = useState(false);
  const cash = method === 'cash',
    enough = !given.trim() || (isNumber(given) && new Decimal(given.trim()).greaterThanOrEqualTo(total)),
    change = given.trim() && isNumber(given) && enough ? new Decimal(given.trim()).minus(total).toFixed(2) : null;
  const notes = [...new Set([50, 100, 200, 500, 1000].map((n) => new Decimal(total).div(n).ceil().times(n).toString()))]
    .filter((n) => !new Decimal(n).equals(total))
    .slice(0, 4);
  return (
    <Dialog title={`Take ${money(total)}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          await pay({ method, tendered: cash && given.trim() ? given.trim() : null, reference }).catch((x) => {
            setError(x);
            setBusy(false);
          });
        }}
      >
        <div className="ways" role="radiogroup" aria-label="How they pay">
          {(['cash', ...(till.mpesa ? ['mpesa'] : []), ...(till.card ? ['card'] : [])] as Sale['method'][]).map((m) => (
            <label key={m} className={m === method ? 'on' : ''}>
              <input type="radio" name="way" checked={m === method} onChange={() => setMethod(m)} />
              {METHOD[m]}
            </label>
          ))}
        </div>
        {cash ? (
          <>
            <Text
              label="Cash given"
              value={given}
              set={setGiven}
              autoFocus
              {...AMOUNT}
              hint={enough ? undefined : 'That is less than the total.'}
            />
            <p className="calls">
              <button type="button" onClick={() => setGiven(total)}>
                Exact
              </button>
              {notes.map((n) => (
                <button key={n} type="button" onClick={() => setGiven(n)}>
                  {n}
                </button>
              ))}
            </p>
            {change !== null && (
              <p className="to-pay" role="status">
                Change <span className="num">{money(change)}</span>
              </p>
            )}
          </>
        ) : (
          <Text
            label={method === 'mpesa' ? 'M-Pesa code' : 'Card slip number'}
            value={reference}
            set={setRef}
            maxLength={40}
            hint={method === 'mpesa' ? 'Check that the money has arrived before you give the goods.' : undefined}
          />
        )}
        <Problem error={error} />
        <div className="form-actions">
          <button className="primary" disabled={busy || (cash && !enough)}>
            {busy ? 'Saving…' : 'Finish the sale'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Sized for an 80 mm receipt printer. Any other printer works too. */
function Receipt({ r, k, onClose }: { r: Sale & { number?: string; rows: Row[] }; k: Kept; onClose: () => void }) {
  const s = sums(r.rows),
    change = r.tendered ? new Decimal(r.tendered).minus(r.total).toFixed(2) : null;
  useEffect(() => {
    document.body.classList.add('printing-receipt');
    return () => document.body.classList.remove('printing-receipt');
  }, []);
  return (
    <Dialog title="Sale finished" onClose={onClose}>
      {change && /[1-9]/.test(change) && (
        <p className="to-pay">
          Give change <span className="num">{money(change)}</span>
        </p>
      )}
      {!r.number && <p className="notice warn">There is no internet, so this sale is kept here and sent later.</p>}
      <article className="receipt-paper">
        <h2>{k.org.name}</h2>
        <p>
          {[k.org.address, k.org.phone, k.org.tax_pin && `PIN ${k.org.tax_pin}`].filter(Boolean).map((x) => (
            <span key={x}>{x}</span>
          ))}
        </p>
        <p>
          <span>{r.number ?? `Not sent yet, ${r.id.slice(0, 8)}`}</span>
          <span>{new Date(r.soldAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span>
        </p>
        <table>
          <tbody>
            {r.rows.map((x, i) => (
              <tr key={x.item.id}>
                <td>
                  {x.item.name}
                  <small>
                    {x.quantity} at {money(shelf(x.item))}
                    {x.discount && `, ${x.discount}% off`}
                  </small>
                </td>
                <td className="r num">{money(s.each[i])}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="total">
              <td>Total {k.org.currency}</td>
              <td className="r num">{money(r.total)}</td>
            </tr>
            <tr>
              <td>VAT included</td>
              <td className="r num">{money(s.tax)}</td>
            </tr>
            <tr>
              <td>
                {METHOD[r.method]} {r.reference}
              </td>
              <td className="r num">{money(r.tendered ?? r.total)}</td>
            </tr>
            {change && (
              <tr>
                <td>Change</td>
                <td className="r num">{money(change)}</td>
              </tr>
            )}
          </tfoot>
        </table>
        <p>
          <span>Thank you</span>
        </p>
      </article>
      <p className="muted noprint">For an eTIMS invoice with the KRA code, open the invoice from Sales and print its PDF.</p>
      <div className="form-actions">
        <button type="button" onClick={() => window.print()}>
          Print receipt
        </button>
        <button type="button" className="primary" onClick={onClose} autoFocus>
          Next customer
        </button>
      </div>
    </Dialog>
  );
}
function Close({ k, waiting, onClose, done }: { k: Kept; waiting: number; onClose: () => void; done: () => void }) {
  const q = useGet(`/till/shifts/${k.till.shift_id}`),
    [counted, setCounted] = useState(''),
    [out, setOut] = useState(''),
    [note, setNote] = useState('');
  const send = useSend(
    () => api('POST', `/till/shifts/${k.till.shift_id}/close`, { counted: counted.trim(), paidOut: out.trim() || '0', note }),
    () => keep(null),
  );
  const r = send.data;
  return (
    <Dialog title={`Close ${k.till.name}`} onClose={r ? done : onClose}>
      {r ? (
        <>
          <p className="to-pay">
            {/[1-9]/.test(r.difference) ? (r.difference.startsWith('-') ? 'Short by' : 'Over by') : 'The count is right'}{' '}
            {/[1-9]/.test(r.difference) && <span className="num">{money(r.difference.replace('-', ''))}</span>}
          </p>
          <p>
            {r.sales} {r.sales === 1 ? 'sale' : 'sales'}: {money(r.cash)} cash, {money(r.mpesa)} M-Pesa and {money(r.card)} by card.
          </p>
          <div className="form-actions">
            <button className="primary" onClick={done}>
              Done
            </button>
          </div>
        </>
      ) : waiting > 0 ? (
        <p>Some sales have not been sent yet. Get online, let them go, and then close.</p>
      ) : (
        <Load q={q}>
          {() => (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send.mutate(undefined);
              }}
            >
              <p>Count the drawer before you see what should be there. Any difference is recorded.</p>
              <div className="grid2">
                <Text label="Cash in the drawer" value={counted} set={setCounted} required autoFocus {...AMOUNT} />
                <Text
                  label="Cash taken out today"
                  value={out}
                  set={setOut}
                  hint="Banked or spent. Record it as an expense or transfer too."
                  {...AMOUNT}
                />
              </div>
              <Field label="Note">{(i) => <input id={i} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />}</Field>
              <Problem error={send.error} />
              <div className="form-actions">
                <button className="primary" disabled={send.isPending}>
                  Close the till
                </button>
              </div>
            </form>
          )}
        </Load>
      )}
    </Dialog>
  );
}
function Past({ onClose }: { onClose: () => void }) {
  const q = useGet<any[]>('/till/shifts');
  return (
    <Dialog title="Past days" onClose={onClose}>
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <p>No till has been opened yet.</p>
          ) : (
            <Rows
              rows={rows}
              find="Till, person or note"
              words={(s) => [s.till, s.opened_by, s.note]}
              columns={{ date: (s) => s.opened_at, sales: (s) => s.sales, total: (s) => s.total, difference: (s) => s.difference }}
              numbers={['sales', 'total', 'difference']}
              sort="date"
              day={(s) => s.opened_at}
            >
              {(rows, list) => (
                <div className="scroll">
                  <table className="small">
                    <thead>
                      <tr>
                        <Th list={list} k="date" date>
                          Day and till
                        </Th>
                        <Th list={list} k="sales" right>
                          Sales
                        </Th>
                        <Th list={list} k="total" right>
                          Total
                        </Th>
                        <Th list={list} k="difference" right>
                          Difference
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((s) => (
                        <tr key={s.id}>
                          <td>
                            {s.till}
                            <small>
                              {date(s.opened_at)}, {s.opened_by}
                              {s.note && `. ${s.note}`}
                            </small>
                          </td>
                          <td className="r num">{s.sales}</td>
                          <td className="r">
                            <Money v={s.total} />
                          </td>
                          <td className="r">{s.closed_at ? <Money v={s.difference} /> : 'Open'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Rows>
          )
        }
      </Load>
    </Dialog>
  );
}
/** Only on phones whose browser can read barcodes by itself. Nothing leaves the phone. */
function Camera({ found, onClose }: { found: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null),
    [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null,
      on = true;
    const reader = new (window as any).BarcodeDetector();
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then(async (s) => {
        stream = s;
        if (!on || !video.current) return s.getTracks().forEach((t) => t.stop());
        video.current.srcObject = s;
        await video.current.play();
        while (on) {
          const c = await reader.detect(video.current).catch(() => []);
          if (on && c[0]?.rawValue) return found(String(c[0].rawValue));
          await new Promise((ok) => setTimeout(ok, 200));
        }
      })
      .catch(() => setError(new Error('The camera could not be opened. Allow it for this page, or type the code.')));
    return () => {
      on = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  return (
    <Dialog title="Point at the barcode" onClose={onClose}>
      <Problem error={error} />
      <video ref={video} className="camera" muted playsInline />
    </Dialog>
  );
}
