import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Month, MonthChart } from '../../components/MonthChart';
import { LinkButton, Load, Money, Page, useCanEdit, useOrg } from '../../components/ui';
import { date, Decimal, money, today, useGet } from '../../lib/api';
import { t } from '../../lib/i18n';
import { calm } from '../../lib/motion';

interface Owed {
  open: string;
  overdue: string;
  overdueCount: number;
  buckets: string[];
}
interface Data {
  cash: { id: string; name: string; balance: string }[] | null;
  cashTotal: string | null;
  receivable: Owed | null;
  payable: Owed | null;
  months: Month[] | null;
  profit: string | null;
  todo: Record<string, any>;
  started: { customer: boolean; invoice: boolean; statement: boolean; details: boolean };
}
/** How much of what is owed is late, in one bar. The words carry the meaning, and the colours only help. The total is in the figures above. */
function Owing({ title, o, to, report }: { title: string; o: Owed; to: string; report: string }) {
  const n = o.buckets.map(Number),
    parts = (
      [
        ['Not due yet', Math.max(0, n[0]), 'ok'],
        ['Up to 30 days late', n[1], 'mid'],
        ['Over 30 days late', n[2] + n[3] + n[4], 'old'],
      ] as [string, number, string][]
    ).filter((p) => p[1] > 0),
    all = parts.reduce((a, p) => a + p[1], 0);
  return (
    <div className="owing">
      <h3>
        <Link to={o.overdueCount ? `${to}?status=overdue` : report}>{title}</Link>
      </h3>
      {all === 0 ? (
        <p className="muted">Nothing is owed.</p>
      ) : (
        <>
          <div className="share" aria-hidden>
            {parts.map(([l, v, c]) => (
              <i key={l} className={c} style={{ flexGrow: v / all }} />
            ))}
          </div>
          <ul>
            {parts.map(([l, v, c]) => (
              <li key={l}>
                <i className={c} />
                {t(l)}
                <b className="num">{money(v.toFixed(2))}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Enough to act on without filling the screen. */
const SHOWN = 5;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** The short list of things waiting for a person. Empty most of the time, which is the point. */
function Todo({ d }: { d: Data }) {
  const org = useOrg(),
    asked = useGet<{ total: number }>(org.operator ? '/operator/requests?state=new&size=1' : null).data?.total,
    [all, setAll] = useState(false),
    t = d.todo,
    r = d.receivable,
    p = d.payable;
  const list = (
    [
      asked && [
        `${many(asked, 'message or request', 'messages and requests')}`,
        'Someone is waiting to hear from you',
        '/settings/requests',
      ],
      t.kra && [
        `${many(t.kra, 'document')} refused by KRA`,
        'Fix it, because later invoices wait',
        org.role === 'owner' ? '/connections' : '/invoices',
        true,
      ],
      t.kra_stock && [`${many(t.kra_stock, 'stock movement')} refused by KRA`, 'See why, and send it again', '/connections', true],
      t.kra_purchases && [
        `${many(t.kra_purchases, 'supplier invoice')} at KRA to check`,
        'Accept the ones that are yours',
        '/kra-invoices',
      ],
      t.taxes?.length > 0 && [
        t.taxes.length === 1 ? `${t.taxes[0].name}, ${t.taxes[0].label}` : many(t.taxes.length, 'tax return') + ' to file',
        t.taxes.length === 1
          ? `${t.taxes[0].late ? 'Was due' : 'Due'} ${date(t.taxes[0].due)}`
          : `First is ${t.taxes[0].name}, due ${date(t.taxes[0].due)}`,
        '/taxes',
        t.taxes[0].late,
      ],
      r?.overdueCount && [`${many(r.overdueCount, 'invoice')} overdue`, `${money(r.overdue)} to collect`, '/invoices?status=overdue', true],
      p?.overdueCount && [`${many(p.overdueCount, 'bill')} overdue`, `${money(p.overdue)} to pay`, '/bills?status=overdue', true],
      t.approvals && [`${many(t.approvals, 'request')} to approve`, 'Someone needs your answer', '/approvals', true],
      t.quotes && [`${many(t.quotes, 'accepted quote')} to invoice`, 'The customer said yes', '/quotes?status=accepted'],
      t.leave && [`${many(t.leave, 'person', 'people')} asked for leave`, 'Approve or decline', '/leave'],
      t.follow_ups && [
        `${many(t.follow_ups, 'follow-up')} due`,
        'Someone you meant to call',
        `/${t.follow_up_kind ?? 'customer'}s?owing=follow`,
      ],
      t.expiring && [
        `${many(t.expiring, 'batch', 'batches')} expired or close to it`,
        'Sell first, or take them off the shelf',
        '/products/places?soon=yes',
      ],
      t.mpesa && [`${many(t.mpesa, 'M-Pesa payment')} without an invoice`, 'Choose what each one is for', '/mpesa'],
      t.bank && [`${many(t.bank, 'bank line')} to review`, 'Match them to your books', `/banking/${t.bank_account}`],
      t.recurring && [`${many(t.recurring, 'recurring invoice')} not sent`, 'See what went wrong', '/recurring', true],
      t.draft_invoices && [`${many(t.draft_invoices, 'draft invoice')}`, 'Finish and post', '/invoices?status=draft'],
      t.draft_bills && [`${many(t.draft_bills, 'draft bill')}`, 'Finish and post', '/bills?status=draft'],
      t.stock && org.features.includes('stock') && [`${many(t.stock, 'product')} running low`, 'Time to reorder', '/products'],
    ] as (false | 0 | null | [string, string, string, boolean?])[]
  ).filter((x): x is [string, string, string, boolean?] => !!x);
  return (
    <section className="todo">
      <h2>To do {list.length > 0 && <span className="count">{list.length}</span>}</h2>
      {list.length === 0 ? (
        <p className="muted">Nothing is waiting for you.</p>
      ) : (
        <ul>
          {(all ? list : list.slice(0, SHOWN)).map(([what, why, to, late]) => (
            <li key={to + what}>
              <Link to={to}>
                <b className={late ? 'late' : ''}>{what}</b>
                <span>{why}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.length > SHOWN && (
        <button className="quiet" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </section>
  );
}
function FirstSteps({ s }: { s: Data['started'] }) {
  const steps: [boolean, string, string, string][] = [
    [s.details, 'Say how customers pay you', 'Your till, paybill or bank details go on every invoice.', '/settings/business'],
    [s.customer, 'Add your first customer', 'A name is enough to begin. Or import a list, under Settings.', '/customers?new=1'],
    [s.invoice, 'Send an invoice', 'Save it as a draft first if you want to look around.', '/invoices/new'],
    [s.statement, 'Import a bank or M-Pesa statement', 'Then match each line to your books.', '/banking'],
  ];
  const left = steps.filter((x) => !x[0]).length;
  return (
    <section className="todo">
      <h2>
        Get started, {left} of {steps.length} left
      </h2>
      <ul>
        {steps.map(([done, what, why, to]) => (
          <li key={to}>
            <Link to={to}>
              <b className={done ? 'done' : ''}>{what}</b>
              <span>{done ? 'Done' : why}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const before = (m: Month) => money(new Decimal(m.income).minus(m.expenses).toFixed(2));
let counted = false;
/** Runs up to the figure the first time Home opens, then stays still. What it ends on is always the exact amount. */
function Count({ v }: { v: string }) {
  const [part, setPart] = useState(() => (counted || calm() ? 1 : 0));
  useEffect(() => {
    if (part === 1) return;
    const start = performance.now();
    let id = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 650);
      setPart(1 - (1 - t) ** 3);
      if (t < 1) id = requestAnimationFrame(step);
      else counted = true;
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, []);
  return part === 1 ? (
    <>{money(v)}</>
  ) : (
    <>
      <span aria-hidden>{money(new Decimal(v).times(part).toFixed(2))}</span>
      <span className="sr">{money(v)}</span>
    </>
  );
}

const hello = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
export function Dashboard({ name }: { name: string }) {
  const org = useOrg(),
    edit = useCanEdit('sales'),
    q = useGet<Data>(`/reports/dashboard?today=${today()}`);
  return (
    <Page
      title="Home"
      heading={`${hello()}, ${name.split(' ')[0]}`}
      actions={
        edit && (
          <LinkButton to="/invoices/new" primary>
            New invoice
          </LinkButton>
        )
      }
    >
      <Load q={q}>
        {(d) => {
          const loss = d.profit?.startsWith('-'),
            figures = [
              d.cashTotal !== null && ['Cash on hand', d.cashTotal, '/banking', `In ${many(d.cash!.length, 'account')}`],
              d.receivable && [
                'Customers owe you',
                d.receivable.open,
                '/reports?r=receivable',
                d.receivable.overdueCount ? `${money(d.receivable.overdue)} is late` : 'Nothing is late',
              ],
              d.payable && [
                'You owe suppliers',
                d.payable.open,
                '/reports?r=payable',
                d.payable.overdueCount ? `${money(d.payable.overdue)} is late` : 'Nothing is late',
              ],
              d.profit !== null && [
                loss ? 'Loss this month' : 'Profit this month',
                d.profit.replace('-', ''),
                '/reports?r=profit-and-loss',
                d.months && d.months.length > 1 ? `Last month ${before(d.months.at(-2)!)}` : 'So far, before tax',
              ],
            ].filter(Boolean) as [string, string, string, string][];
          return (
            <>
              {figures.length > 0 && (
                <section className="figures" aria-label={`Key figures, in ${org.currency}`}>
                  {figures.map(([l, v, to, note]) => (
                    <Link key={l} to={to}>
                      <span>{l}</span>
                      <b className="num">
                        <Count v={v} />
                      </b>
                      <small>{note}</small>
                    </Link>
                  ))}
                </section>
              )}
              <div className="home-row">
                {d.months && <MonthChart months={d.months} />}
                {edit && org.role === 'owner' && !(d.started.invoice && d.started.customer) ? <FirstSteps s={d.started} /> : <Todo d={d} />}
              </div>
              <div className="home-row">
                {(d.receivable || d.payable) && (
                  <section className="panel">
                    <h2>What is late</h2>
                    <div className="owing-pair">
                      {d.receivable && <Owing title="Customers owe you" o={d.receivable} to="/invoices" report="/reports?r=receivable" />}
                      {d.payable && <Owing title="You owe suppliers" o={d.payable} to="/bills" report="/reports?r=payable" />}
                    </div>
                  </section>
                )}
                {d.cash && (
                  <section className="panel accounts">
                    <h2>Your accounts</h2>
                    <ul>
                      {d.cash.map((c) => (
                        <li key={c.id}>
                          <Link to={`/accounts/${c.id}`}>
                            {c.name}
                            <Money v={c.balance} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </>
          );
        }}
      </Load>
    </Page>
  );
}
