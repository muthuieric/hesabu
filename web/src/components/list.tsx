import { ReactNode, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { monthRange, today } from '../lib/api';
import { t as say } from '../lib/i18n';
import { Field, rowsPerPage, Select } from './ui';

/**
 * Sorting, filtering and paging for one list. It all lives in the address, so Back returns to the same view and a filtered list can be bookmarked or sent to a colleague.
 */
export function useList(sort: string, dir: 'asc' | 'desc' = 'desc', filters: string[] = []) {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? '';
  const set = (patch: Record<string, string>) =>
    setParams(
      (now) => {
        const n = new URLSearchParams(now);
        if (!('page' in patch)) n.delete('page');
        for (const [k, v] of Object.entries(patch))
          if (v) n.set(k, v);
          else n.delete(k);
        return n;
      },
      { replace: true },
    );
  const using = ['q', 'from', 'to', ...filters];
  const by = get('sort') || sort,
    way = (get('sort') ? get('dir') || 'desc' : dir) as 'asc' | 'desc',
    size = Math.min(100, Math.max(1, Math.trunc(Number(get('size'))) || rowsPerPage.get()));
  return {
    get,
    set,
    sort: by,
    dir: way,
    page: Math.max(1, Math.trunc(Number(get('page'))) || 1),
    size,
    /** Goes to a page, and can change how many rows each page has. */
    turn: (n: number, rows = size) => set({ page: String(n), size: String(rows) }),
    filtered: using.some((k) => get(k)),
    clear: () => set(Object.fromEntries(using.map((k) => [k, '']))),
    sortBy: (k: string, first: 'asc' | 'desc') =>
      set(k === by ? { sort: k, dir: way === 'asc' ? 'desc' : 'asc' } : { sort: k, dir: first }),
    /** The part after ? to send to the server. */
    query:
      [...using, 'sort', 'dir', 'page']
        .filter(get)
        .map((k) => `&${k}=${encodeURIComponent(get(k))}`)
        .join('') + `&size=${size}`,
  };
}
export type List = ReturnType<typeof useList>;

/** A column heading that sorts when pressed. Words start from A, amounts and dates from the highest. */
export function Th({
  list,
  k,
  right = false,
  date = false,
  children,
}: {
  list: List;
  k: string;
  right?: boolean;
  date?: boolean;
  children: ReactNode;
}) {
  const on = list.sort === k;
  return (
    <th className={right ? 'r' : undefined} aria-sort={on ? (list.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`sort${on ? ' on' : ''}`} onClick={() => list.sortBy(k, right || date ? 'desc' : 'asc')}>
        {children}
        <svg viewBox="0 0 10 12" aria-hidden="true">
          <path className={on && list.dir === 'asc' ? 'lit' : ''} d="M5 0 9 5H1z" />
          <path className={on && list.dir === 'desc' ? 'lit' : ''} d="M5 12 1 7h8z" />
        </svg>
      </button>
    </th>
  );
}

const PERIODS = (): [string, string, string, string][] => {
  const year = today().slice(0, 4),
    a = monthRange(0),
    b = monthRange(-1);
  return [
    ['month', 'This month', a.from, a.to],
    ['last', 'Last month', b.from, b.to],
    ['year', 'This year', `${year}-01-01`, `${year}-12-31`],
    ['before', 'Last year', `${Number(year) - 1}-01-01`, `${Number(year) - 1}-12-31`],
  ];
};

/** One row: a search box, the filters that matter for this list, and dates. */
export function Filters({ list, find, dates = false, children }: { list: List; find: string; dates?: boolean; children?: ReactNode }) {
  const q = list.get('q'),
    [text, setText] = useState(q),
    sent = useRef(q),
    from = list.get('from'),
    to = list.get('to');
  const periods = PERIODS(),
    match = periods.find((p) => p[2] === from && p[3] === to)?.[0] ?? (from || to ? 'own' : 'any'),
    [own, setOwn] = useState(false),
    [more, setMore] = useState(false);
  useEffect(() => {
    if (q !== sent.current) {
      sent.current = q;
      setText(q);
    }
  }, [q]);
  useEffect(() => {
    if (text.trim() === sent.current) return;
    const t = setTimeout(() => {
      sent.current = text.trim();
      list.set({ q: text.trim() });
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  const custom = dates && (own || match === 'own');
  return (
    <div className="filters bare" role="search">
      <div className="field find-box">
        <label htmlFor="find">Search</label>
        <input id="find" type="search" value={text} maxLength={80} placeholder={find} onChange={(e) => setText(e.target.value)} />
      </div>
      {(children || dates) && (
        <button type="button" className={`filters-toggle${list.filtered ? ' on' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}>
          Filters
        </button>
      )}
      <div className={`filters-more${more ? ' open' : ''}`}>
        {children}
        {dates && (
          <Select
            label="Dates"
            value={custom ? 'own' : match}
            set={(v) => {
              const p = periods.find((x) => x[0] === v);
              setOwn(v === 'own');
              if (v !== 'own') list.set({ from: p?.[2] ?? '', to: p?.[3] ?? '' });
            }}
            options={[['any', 'Any date'], ...periods.map((p) => [p[0], p[1]] as [string, string]), ['own', 'Choose dates…']]}
          />
        )}
        {custom && (
          <>
            <Field label="From">
              {(id) => (
                <input id={id} type="date" value={from} max={to || undefined} onChange={(e) => list.set({ from: e.target.value })} />
              )}
            </Field>
            <Field label="To">
              {(id) => <input id={id} type="date" value={to} min={from || undefined} onChange={(e) => list.set({ to: e.target.value })} />}
            </Field>
          </>
        )}
      </div>
      {(list.filtered || custom) && (
        <button
          type="button"
          className="quiet"
          onClick={() => {
            setOwn(false);
            setText('');
            sent.current = '';
            list.clear();
          }}
        >
          Clear
        </button>
      )}
    </div>
  );
}
/** A filter with an "all" choice. */
export const Pick = ({
  list,
  k,
  label,
  all,
  options,
}: {
  list: List;
  k: string;
  label: string;
  all: string;
  options: [string, string][];
}) => (
  <Select
    label={label}
    value={list.get(k)}
    set={(v) => list.set({ [k]: v })}
    required={false}
    placeholder={`${say(label)}: ${say(all).toLowerCase()}`}
    options={options}
  />
);
/** The filter people use most, with every choice in view and one press away. */
export const Chips = ({
  list,
  k,
  label,
  options,
  children,
}: {
  list: List;
  k: string;
  label: string;
  options: [string, string][];
  children?: ReactNode;
}) => (
  <div className="segments" role="group" aria-label={label}>
    <div className="track">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={list.get(k) === v} onClick={() => list.set({ [k]: v })}>
          {say(l)}
        </button>
      ))}
    </div>
    {children}
  </div>
);
export const NoMatch = ({ list }: { list: List }) => (
  <div className="empty">
    Nothing matches.{' '}
    <button className="link" onClick={list.clear}>
      Clear the filters
    </button>
  </div>
);

/** The same for short lists that arrive whole, such as customers and products. */
export function arrange<T>(
  rows: T[],
  list: List,
  words: (r: T) => (string | null | undefined)[],
  columns: Record<string, (r: T) => string | number | null | undefined>,
  numbers: string[] = [],
) {
  const wanted = list.get('q').toLowerCase().split(/\s+/).filter(Boolean),
    value = columns[list.sort],
    turn = list.dir === 'asc' ? 1 : -1;
  const found = rows.filter((r) => {
    const t = words(r).join(' ').toLowerCase();
    return wanted.every((w) => t.includes(w));
  });
  if (value)
    found.sort((a, b) => {
      const x = value(a),
        y = value(b);
      if (x == null || x === '' || y == null || y === '') return Number(x == null || x === '') - Number(y == null || y === ''); // empty ones last, either way
      // Numbers are used here only to put rows in order. Amounts shown are never converted.
      return (
        turn *
        (numbers.includes(list.sort)
          ? Number(x) - Number(y)
          : String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' }))
      );
    });
  const pages = Math.max(1, Math.ceil(found.length / list.size)),
    page = Math.min(list.page, pages);
  return {
    rows: found.slice((page - 1) * list.size, page * list.size),
    total: found.length,
    page,
    pages,
    size: list.size,
    set: list.turn,
  };
}
