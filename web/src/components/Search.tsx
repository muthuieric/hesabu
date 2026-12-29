import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { money, useGet } from '../lib/api';
import { Kind, PATH } from '../pages/sales/document-kinds';
import { Section } from './nav';
import { Dialog } from './ui';

/** Jump to any page, start anything new, or find a document or person by typing a few letters. */
export function Search({ sections, create, onClose }: { sections: Section[]; create: [string, string][]; onClose: () => void }) {
  const [text, setText] = useState(''),
    [asked, setAsked] = useState(''),
    nav = useNavigate(),
    t = text.trim().toLowerCase();
  useEffect(() => {
    const x = setTimeout(() => setAsked(text.trim()), 200);
    return () => clearTimeout(x);
  }, [text]);
  const q = useGet<{ documents: any[]; contacts: any[] }>(asked.length > 1 ? `/search?q=${encodeURIComponent(asked)}` : null);
  const has = (n: string) => sections.some((x) => x.name === n),
    extra: [string, string][] = [
      ...(has('Sales')
        ? [
            ['Credit notes', '/credit-notes'],
            ['M-Pesa payments', '/mpesa'],
            ['Card payments', '/cards'],
          ]
        : []),
      ...(has('Reports')
        ? [
            ['Profit and loss', '/reports?r=profit-and-loss'],
            ['Balance sheet', '/reports?r=balance-sheet'],
            ['Who owes you', '/reports?r=receivable'],
            ['Who you owe', '/reports?r=payable'],
            ['VAT summary', '/reports?r=vat'],
            ['VAT return details', '/reports?r=vat-lines'],
            ['Costs without an eTIMS invoice', '/reports?r=no-etims'],
            ['Trial balance', '/reports?r=trial-balance'],
          ]
        : []),
    ] as [string, string][];
  const pages: [string, string, string][] = [
    ...create.map(([l, to]) => [`New ${l.toLowerCase()}`, 'Create', to] as [string, string, string]),
    ...sections.flatMap((s) =>
      s.tabs.map((x) => [x.name === s.name ? s.name : `${s.name}: ${x.name}`, 'Go to', x.to] as [string, string, string]),
    ),
    ...extra.map(([l, to]) => [l, 'Go to', to] as [string, string, string]),
  ];
  const found: [string, string, string][] = !t
    ? pages.slice(0, create.length)
    : [
        ...pages.filter(([l]) => t.split(/\s+/).every((w) => l.toLowerCase().includes(w))).slice(0, 6),
        ...(asked ? (q.data?.documents ?? []) : []).map(
          (d) =>
            [`${d.number ?? 'Draft'}, ${d.contact}`, `${d.currency} ${money(d.total)}`, `${PATH[d.kind as Kind]}/${d.id}`] as [
              string,
              string,
              string,
            ],
        ),
        ...(asked ? (q.data?.contacts ?? []) : []).map(
          (c) => [c.name, c.kind === 'customer' ? 'Customer' : 'Supplier', `/${c.kind}s/${c.id}`] as [string, string, string],
        ),
      ];
  return (
    <Dialog title="Search" onClose={onClose}>
      <form
        className="search"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (found[0]) {
            onClose();
            nav(found[0][2]);
          }
        }}
      >
        <input
          autoFocus
          type="search"
          aria-label="Search"
          placeholder="Invoice number, customer, or a page such as payroll"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <ul>
          {found.map(([l, why, to]) => (
            <li key={to + l}>
              <Link to={to} onClick={onClose}>
                <b>{l}</b>
                <span>{why}</span>
              </Link>
            </li>
          ))}
        </ul>
        {t.length > 1 && !found.length && !q.isFetching && asked.toLowerCase() === t && (
          <p className="muted">Nothing found for “{text.trim()}”.</p>
        )}
      </form>
    </Dialog>
  );
}
