import { createContext, FormEvent, KeyboardEvent, ReactNode, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';
import { t as say } from '../lib/i18n';
import { Account, api, date, money, OrgInfo, tell, today, useGet, useSend } from '../lib/api';

export const OrgContext = createContext<OrgInfo>(null!);
export const useOrg = () => useContext(OrgContext);
/** Whether this business uses an optional part, such as payroll or stock. */
export const useHas = (feature: string) => useOrg().features.includes(feature);
/** Hides what someone cannot use. The server checks every request again, so this is only to keep screens clear. */
export const useCanEdit = (...areas: string[]) => {
  const { can } = useOrg();
  return areas.some((a) => can[a] === 'edit');
};
export const useCanSee = (...areas: string[]) => {
  const { can } = useOrg();
  return areas.some((a) => can[a] !== 'none');
};

/** The tabs of the section someone is in. They name the page, so it needs no second title. */
export const TabsContext = createContext<ReactNode>(null);
export function Page({ title, heading, actions, children }: { title: string; heading?: string; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    document.title = `${say(title)} | Hesabu`;
  }, [title]);
  const tabs = useContext(TabsContext);
  return (
    <>
      <header className={`page-head${tabs ? ' tabbed' : ''}`}>
        <h1 className={tabs ? 'sr' : undefined}>{heading ?? say(title)}</h1>
        {tabs}
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </>
  );
}

/** A button that opens a short list. Used for New and for less common actions, so screens show only what people usually need. */
export function Menu({ label, className = '', children }: { label: ReactNode; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false),
    box = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null),
    id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const all = [...box.current!.querySelectorAll<HTMLElement>('.menu-list a, .menu-list button:not(:disabled)')],
        at = all.indexOf(document.activeElement as HTMLElement);
      all[(at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + all.length) % all.length]?.focus();
    }
  };
  return (
    <div
      className={`menu ${className}`}
      ref={box}
      onKeyDown={keys}
      onBlur={(e) => {
        if (e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button type="button" ref={button} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div
          className="menu-list"
          id={id}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('a, button')) setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Two letters on a colour of their own, so a name is found by eye in a long list. */
export const Face = ({ name }: { name: string }) => {
  const words = name
      .replace(/[^\p{L}\p{N} ]/gu, '')
      .split(' ')
      .filter(Boolean),
    tint = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7) % 6;
  return (
    <i className={`face f${tint}`} aria-hidden>
      {((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase()}
    </i>
  );
};

/** What can be done to one row, behind three dots. */
export const RowMenu = ({ name, children }: { name: string; children: ReactNode }) => (
  <Menu
    className="row-menu"
    label={
      <>
        <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M4.500 10h.01M10 10h.01M15.500 10h.01" />
        </svg>
        <span className="sr">
          {say('Actions')}: {name}
        </span>
      </>
    }
  >
    {children}
  </Menu>
);

/** Shows loading and errors in one place, so screens only describe the finished state. */
export function Load<T>({
  q,
  children,
}: {
  q: { data?: T; error: Error | null; refetch: () => unknown; isPlaceholderData?: boolean };
  children: (d: T) => ReactNode;
}) {
  if (q.data !== undefined)
    return q.isPlaceholderData ? (
      <div className="waiting" aria-busy="true">
        {children(q.data)}
      </div>
    ) : (
      <>{children(q.data)}</>
    );
  if (q.error)
    return (
      <div className="empty failed" role="alert">
        <p>{q.error.message}</p>
        <button onClick={() => q.refetch()}>Try again</button>
      </div>
    );
  return <Loading />;
}
/** Grey lines where the content will be, so the page does not jump. They wait a moment, because most screens open at once. */
export const Loading = () => (
  <div className="loading" role="status">
    <span className="sr">Loading…</span>
    <i />
    <i />
    <i />
    <i />
  </div>
);
/** What went wrong, brought into view, because the button pressed may be far from it. */
export const Problem = ({ error }: { error: Error | null | undefined }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  if (!error) return null;
  const lines = error.message.split('\n');
  return (
    <div className="notice bad" role="alert" ref={box}>
      {lines.length > 1 ? (
        <ul>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      ) : (
        error.message
      )}
    </div>
  );
};

type Box = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** What is wrong with a box, in words that say how to put it right. */
function wrong(el: Box): string {
  const v = el.validity,
    at = (k: string) => el.getAttribute(k) ?? '',
    day = (s: string) => (/^\d{4}-\d\d-\d\d$/.test(s) ? date(s) : s);
  if (v.valid) return '';
  if (v.customError) return el.validationMessage;
  if (v.badInput) return say(el.type === 'date' ? 'Enter a full date' : 'Enter a number');
  if (v.valueMissing) return say(el instanceof HTMLSelectElement ? 'Choose one' : el.type === 'date' ? 'Choose a date' : 'Fill this in');
  if (v.typeMismatch)
    return say(el.type === 'email' ? 'Enter an email address like name@example.com' : 'Enter a web address like https://example.com');
  if (v.patternMismatch) return (el.title && say(el.title)) || say('This is not written the right way');
  if (v.tooShort) return `${say('Use at least')} ${at('minlength')} ${say('characters')}`;
  if (v.tooLong) return `${say('Use at most')} ${at('maxlength')} ${say('characters')}`;
  if (v.rangeUnderflow) return `${say(el.type === 'date' ? 'Not before' : 'At least')} ${day(at('min'))}`;
  if (v.rangeOverflow) return `${say(el.type === 'date' ? 'Not after' : 'At most')} ${day(at('max'))}`;
  return el.validationMessage;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId(),
    [bad, setBad] = useState(''),
    box = useRef<HTMLDivElement>(null);
  // Checked when someone leaves the box or sends the form, and cleared as soon as it is right. Never while they are still typing.
  useEffect(() => {
    const el = box.current?.querySelector<Box>(`#${CSS.escape(id)}`);
    if (!el) return;
    if (bad) {
      el.setAttribute('aria-invalid', 'true');
      el.setAttribute('aria-describedby', `${id}-bad`);
    } else {
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    }
  }, [bad]);
  return (
    <div
      className="field"
      ref={box}
      onInvalidCapture={(e) => {
        const el = e.target as Box;
        e.preventDefault(); // the message goes under the box instead of in the browser's own bubble
        setBad(wrong(el));
        if (el.form?.querySelector(':is(input, select, textarea):invalid') !== el) return;
        const folded = el.closest('details');
        if (folded) folded.open = true;
        setTimeout(() => {
          el.focus();
          el.scrollIntoView({ block: 'center' });
        });
      }}
      onBlur={(e) => {
        const el = e.target as Box;
        if ('validity' in el && (el.value || el.validity.badInput)) setBad(wrong(el));
      }}
      onInput={(e) => {
        const el = e.target as Box;
        if (bad && el.validity?.valid) setBad('');
      }}
      onChange={(e) => {
        const el = e.target as unknown as Box;
        if (bad && el.validity?.valid) setBad('');
      }}
    >
      <label htmlFor={id}>{say(label)}</label>
      {children(id)}
      {bad ? (
        <small className="wrong" id={`${id}-bad`} role="alert">
          {bad}
        </small>
      ) : (
        hint && <small>{say(hint)}</small>
      )}
    </div>
  );
}
/** The eye beside a password. It starts hidden, and hides again when the form is sent, so browsers still offer to save it. */
function Secret({ children }: { children: (shown: boolean) => ReactNode }) {
  const [shown, setShown] = useState(false),
    box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = box.current?.closest('form'),
      hide = () => setShown(false);
    form?.addEventListener('submit', hide);
    return () => form?.removeEventListener('submit', hide);
  }, []);
  return (
    <span className="secret" ref={box}>
      {children(shown)}
      <button
        type="button"
        aria-label={shown ? 'Hide password' : 'Show password'}
        title={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
        onClick={() => setShown(!shown)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z" />
          <circle cx="12" cy="12" r="3" />
          {shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
}
export function Text({
  label,
  value,
  set,
  hint,
  type = 'text',
  required = false,
  ...rest
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  hint?: string;
  type?: string;
  required?: boolean;
  [k: string]: unknown;
}) {
  // People write 1,500 for amounts. The commas are taken out instead of being refused.
  const typed = (v: string) => set(rest.inputMode === 'decimal' ? v.replace(/,/g, '') : v);
  return (
    <Field label={label} hint={hint}>
      {(id) =>
        type === 'password' ? (
          <Secret>
            {(shown) => (
              <input
                id={id}
                type={shown ? 'text' : 'password'}
                value={value}
                required={required}
                onChange={(e) => typed(e.target.value)}
                {...rest}
              />
            )}
          </Secret>
        ) : (
          <input id={id} type={type} value={value} required={required} onChange={(e) => typed(e.target.value)} {...rest} />
        )
      }
    </Field>
  );
}
export function Select({
  label,
  value,
  set,
  options,
  required = true,
  placeholder,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  options: [string, string][];
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <Field label={label}>
      {(id) => (
        <select id={id} value={value} required={required} onChange={(e) => set(e.target.value)}>
          {placeholder !== undefined && <option value="">{say(placeholder)}</option>}
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {say(l)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export const Cross = () => (
  <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
    <path d="M5 5l10 10M15 5 5 15" />
  </svg>
);
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = ref.current!;
    box.showModal();
    // Ready to type on a computer. On a phone the keyboard would hide the form before it is read.
    const first =
      matchMedia('(pointer: fine)').matches &&
      box.querySelector<HTMLElement>(':is(input:not([type=file]), select, textarea):not(:disabled)');
    (first || box).focus();
  }, []);
  return (
    <dialog tabIndex={-1} ref={ref} onClose={onClose} aria-label={say(title)}>
      <div className="dialog-head">
        <h2>{say(title)}</h2>
        <button type="button" className="quiet cross" aria-label="Close" title="Close" onClick={onClose}>
          <Cross />
        </button>
      </div>
      {children}
    </dialog>
  );
}

/** Asks for the password before something that would help a stranger at an open computer. */
export function PasswordDialog({
  title,
  explain,
  button,
  send,
  onClose,
}: {
  title: string;
  explain: string;
  button: string;
  send: (password: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [password, setPassword] = useState(''),
    go = useSend(() => send(password), onClose);
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go.mutate(undefined);
        }}
      >
        <p>{say(explain)}</p>
        <Text label="Your password" type="password" value={password} set={setPassword} required autoComplete="current-password" />
        <Problem error={go.error} />
        <div className="form-actions">
          <button className="primary" disabled={go.isPending}>
            {say(button)}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Voiding asks for a date, because the cancelling entry belongs to a period too. */
export function VoidDialog({
  what,
  path,
  onClose,
  verb = 'Void',
  explain,
}: {
  what: string;
  path: string;
  onClose: () => void;
  verb?: string;
  explain?: string;
}) {
  const [d, setD] = useState(today());
  const send = useSend(
    () => api('POST', path, { date: d }),
    () => {
      tell('Done');
      onClose();
    },
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate(undefined);
  };
  return (
    <Dialog title={`${verb} ${what}?`} onClose={onClose}>
      <form onSubmit={submit}>
        <p>
          {explain ?? 'This adds an opposite entry to the books on the date below. The original stays visible, and this cannot be undone.'}
        </p>
        <Text label="Date" type="date" value={d} set={setD} required />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="danger" disabled={send.isPending}>
            {verb} {what}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const SIZES = [10, 25, 50, 100];
/** How many rows a page has. The choice is remembered on this device and used for every list. */
export const rowsPerPage = {
  get: () => {
    try {
      const n = Number(localStorage.getItem('rows'));
      return SIZES.includes(n) ? n : SIZES[0];
    } catch {
      return SIZES[0];
    }
  },
  set: (n: number) => {
    try {
      localStorage.setItem('rows', String(n));
    } catch {
      /* private mode */
    }
  },
};
/** 1 … 4 5 6 … 12. A zero stands for the gap. */
const nearby = (page: number, pages: number) => {
  const show = [...new Set([1, page - 1, page, page + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return show.flatMap((n, i) => (i && n - show[i - 1] > 1 ? [0, n] : [n]));
};
export function Pager({
  page,
  pages,
  total,
  size,
  set,
}: {
  page: number;
  pages: number;
  total: number;
  size: number;
  set: (n: number, size?: number) => void;
}) {
  const id = useId();
  if (total <= SIZES[0]) return null; // everything is in view already
  return (
    <nav className="pager" aria-label="Pages">
      <span className="num">
        {Math.min((page - 1) * size + 1, total)}–{Math.min(page * size, total)} of {total}
      </span>
      {pages > 1 && (
        <div className="pager-pages">
          <button aria-label="Previous page" disabled={page <= 1} onClick={() => set(page - 1)}>
            ‹
          </button>
          {nearby(page, pages).map((n, i) =>
            n ? (
              <button key={n} aria-label={`${say('Page')} ${n}`} aria-current={n === page ? 'page' : undefined} onClick={() => set(n)}>
                {n}
              </button>
            ) : (
              <i key={`gap${i}`}>…</i>
            ),
          )}
          <button aria-label="Next page" disabled={page >= pages} onClick={() => set(page + 1)}>
            ›
          </button>
        </div>
      )}
      {total > SIZES[0] && (
        <span className="pager-size">
          <label htmlFor={id}>Rows</label>
          <select
            id={id}
            value={size}
            onChange={(e) => {
              rowsPerPage.set(Number(e.target.value));
              set(1, Number(e.target.value));
            }}
          >
            {SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </span>
      )}
    </nav>
  );
}
/** Pages for a list that arrives whole and has no filters of its own, such as a history. */
export function Paged<T>({ rows, children }: { rows: T[]; children: (rows: T[], at: { first: boolean; last: boolean }) => ReactNode }) {
  const [at, setAt] = useState(1),
    [size, setSize] = useState(rowsPerPage.get),
    [printing, setPrinting] = useState(false),
    pages = Math.max(1, Math.ceil(rows.length / size)),
    page = Math.min(at, pages);
  // Paper has no pages to press, so everything is printed.
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true)),
      off = () => setPrinting(false);
    window.addEventListener('beforeprint', on);
    window.addEventListener('afterprint', off);
    return () => {
      window.removeEventListener('beforeprint', on);
      window.removeEventListener('afterprint', off);
    };
  }, []);
  if (printing) return <>{children(rows, { first: true, last: true })}</>;
  return (
    <>
      {children(rows.slice((page - 1) * size, page * size), { first: page === 1, last: page === pages })}
      {rows.length > SIZES[0] && (
        <Pager
          page={page}
          pages={pages}
          total={rows.length}
          size={size}
          set={(n, s) => {
            setAt(n);
            if (s) setSize(s);
          }}
        />
      )}
    </>
  );
}

/** Rules many forms share. The server checks the same ones. */
export const PIN = { pattern: '\\s*([A-Za-z]\\d{9}[A-Za-z])?\\s*', title: 'A KRA PIN looks like A123456789B', maxLength: 30 };
export const PHONE = {
  type: 'tel',
  pattern: '\\s*\\+?(\\D*\\d){7,15}\\D*',
  title: 'Enter a phone number like 0712 345 678',
  maxLength: 40,
};

/** The picture of the section someone is in, for pages with nothing on them yet. */
export const PictureContext = createContext<ReactNode>(null);
/** A page with nothing on it yet, or, with `small`, one part of a page. */
export const Empty = ({ small = false, children }: { small?: boolean; children: ReactNode }) => {
  const picture = useContext(PictureContext);
  return small || !picture ? (
    <div className="empty small">{children}</div>
  ) : (
    <div className="empty whole">
      {picture}
      <div>{children}</div>
    </div>
  );
};
/**
 * A table that turns into cards on a phone, so nothing has to be dragged sideways. `top` and `amount` are the columns, counted from 0, that head each card.
 * The other cells show their column's heading, read from the table itself so that it is said once and in the language chosen.
 */
export function Stack({ top = 0, amount = -1, children }: { top?: number; amount?: number; children: ReactNode }) {
  const box = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const heads = [...box.current!.querySelectorAll('thead th')];
    for (const row of box.current!.querySelectorAll<HTMLTableRowElement>('tbody > tr, tfoot > tr')) {
      let at = 0;
      for (const cell of row.cells) {
        const has = (n: number) => n >= at && n < at + cell.colSpan,
          head = heads[at];
        const blank = !cell.textContent!.trim() && !cell.querySelector('input, button, img, svg');
        cell.dataset.cell = blank
          ? 'none'
          : has(top)
            ? 'top'
            : has(amount)
              ? 'amount'
              : !head || head.querySelector('.sr')
                ? 'act'
                : 'more';
        cell.dataset.head = head?.textContent?.trim() ?? '';
        at += cell.colSpan;
      }
    }
  });
  return (
    <table className="deck" ref={box}>
      {children}
    </table>
  );
}
export const Money = ({ v }: { v: string | null }) => (
  <span className={`num${v?.startsWith('-') ? ' neg' : v && !/[1-9]/.test(v) ? ' zero' : ''}`}>{money(v)}</span>
);

const QUOTE: Record<string, [string, string]> = {
  draft: ['Draft', 'plain'],
  issued: ['Waiting for answer', 'warn'],
  accepted: ['Accepted', 'good'],
  declined: ['Declined', 'plain'],
};
const ORDER: Record<string, [string, string]> = {
  draft: ['Draft', 'plain'],
  issued: ['Ordered', 'warn'],
  accepted: ['Billed', 'good'],
  declined: ['Cancelled', 'plain'],
};
export function docStatus(d: { kind?: string; status: string; balance: string; amount_paid: string; due_date: string }): [string, string] {
  if (d.kind === 'quote') return d.status === 'issued' && d.due_date < today() ? ['Expired', 'plain'] : QUOTE[d.status];
  if (d.kind === 'order') return ORDER[d.status];
  if (d.status !== 'posted') return d.status === 'draft' ? ['Draft', 'plain'] : ['Void', 'plain'];
  if (d.kind === 'credit_note' || d.kind === 'supplier_credit')
    return !/[1-9]/.test(d.balance) ? ['Used', 'good'] : /[1-9]/.test(d.amount_paid) ? ['Part used', 'warn'] : ['Not used yet', 'warn'];
  if (!/[1-9]/.test(d.balance)) return ['Paid', 'good'];
  if (d.due_date < today()) return ['Overdue', 'bad'];
  return /[1-9]/.test(d.amount_paid) ? ['Part paid', 'warn'] : ['Unpaid', 'warn'];
}
export const Badge = ({ s }: { s: [string, string] }) => <span className={`badge ${s[1]}`}>{say(s[0])}</span>;

export function useAccounts() {
  const q = useGet<Account[]>('/accounts');
  const all = q.data ?? [];
  const active = all.filter((a) => a.is_active);
  const opt = (list: Account[]): [string, string][] => list.map((a) => [a.id, `${a.code} ${a.name}`]);
  return {
    ready: !!q.data,
    all,
    bank: opt(active.filter((a) => a.subtype === 'bank')),
    income: opt(active.filter((a) => a.type === 'income' && !a.system_key)),
    spend: opt(active.filter((a) => !a.system_key && (a.type === 'expense' || (a.type === 'asset' && a.subtype !== 'bank')))),
    manual: opt(active.filter((a) => !['receivable', 'payable', 'stock', 'staff_loans'].includes(a.system_key ?? ''))),
  };
}
/** A list to pick a project from, or nothing at all for businesses that do not use projects. */
export function ProjectSelect({ value, set, none = 'None' }: { value: string; set: (v: string) => void; none?: string }) {
  const on = useHas('projects'),
    q = useGet<{ id: string; name: string; is_active: boolean }[]>(on || value ? '/projects' : null),
    list = (q.data ?? []).filter((p) => p.is_active || p.id === value);
  return list.length ? (
    <Select label="Project" value={value} set={set} required={false} placeholder={none} options={list.map((p) => [p.id, p.name])} />
  ) : null;
}
/** The same for branches. An empty choice is the main store. */
export function useBranches() {
  const on = useHas('locations'),
    q = useGet<{ id: string; name: string; is_active: boolean }[]>(on ? '/locations' : null);
  return q.data ?? [];
}
export function BranchSelect({
  value,
  set,
  label = 'Branch',
  none = 'Main store',
}: {
  value: string;
  set: (v: string) => void;
  label?: string;
  none?: string;
}) {
  const list = useBranches().filter((b) => b.is_active || b.id === value);
  return list.length ? (
    <Select label={label} value={value} set={set} required={false} placeholder={none} options={list.map((b) => [b.id, b.name])} />
  ) : null;
}
export const METHODS: [string, string][] = [
  ['mpesa', 'M-Pesa'],
  ['bank', 'Bank transfer'],
  ['cash', 'Cash'],
  ['cheque', 'Cheque'],
  ['card', 'Card'],
];
export const LinkButton = ({ to, children, primary = false }: { to: string; children: ReactNode; primary?: boolean }) => (
  <Link className={`button${primary ? ' primary' : ''}`} to={to}>
    {children}
  </Link>
);
