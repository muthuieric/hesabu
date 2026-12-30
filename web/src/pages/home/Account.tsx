import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Badge, docStatus, Money, Paged, Problem } from '../../components/ui';
import { api, date, money, useGet, useSend } from '../../lib/api';
import { CardResult, OK, PayNow, remembered } from './Pay';

const NAMES: Record<string, string> = { invoice: 'Invoice', quote: 'Quote', credit_note: 'Credit note' };
/** Everything one customer has with one business, from a private link: what they owe, each invoice, and paying. No account needed. */
export default function Account() {
  const at = useLocation(),
    go = useNavigate(),
    // Kept from the first look, because the address is tidied straight after.
    [paidRef] = useState(() => new URLSearchParams(at.search).get('reference')),
    token = at.hash.slice(1) || (paidRef ? remembered() : ''),
    ok = OK.test(token),
    path = `/account/${token}`,
    q = useGet(ok ? path : null),
    d = q.data,
    waiting = d?.asked?.status === 'pending' && !!d.pay;
  useEffect(() => {
    document.title = d ? `${d.contact} at ${d.business.name}` : 'Hesabu';
  }, [d]);
  useEffect(() => {
    if (ok && at.search) go(`/account#${token}`, { replace: true });
  }, [ok, at.search]);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => q.refetch(), 5000);
    return () => clearInterval(t);
  }, [waiting]);
  const open = useSend(
    (id: string) => api<{ path: string }>('POST', `${path}/open`, { documentId: id }),
    (r) => go(r.path),
  );
  if (!ok || q.error)
    return (
      <main className="shared">
        <div className="paper">
          <h1>{paidRef && !ok ? 'Thank you' : 'This link does not open'}</h1>
          <p>
            {ok
              ? q.error!.message
              : paidRef
                ? 'Your payment is being confirmed. To see it, open your page again from the message you were sent.'
                : 'Part of the link is missing. Open it again from the message you were sent.'}
          </p>
        </div>
      </main>
    );
  if (!d)
    return (
      <main className="shared">
        <p className="muted" role="status">
          Loading…
        </p>
      </main>
    );
  const b = d.business,
    many = d.owed.length > 1;
  const List = ({ rows, left }: { rows: any[]; left?: boolean }) => (
    <Paged rows={rows}>
      {(page) => (
        <ul className="papers">
          {page.map((r: any) => (
            <li key={r.id}>
              <button disabled={open.isPending} onClick={() => open.mutate(r.id)}>
                <span>
                  <b>
                    {NAMES[r.kind]} {r.number}
                  </b>
                  <small>
                    {date(r.issue_date)}
                    {r.kind === 'invoice' && left && `, due ${date(r.due_date)}`}
                  </small>
                </span>
                <Badge s={docStatus(r)} />
                <span className="r">
                  <b>
                    {r.currency !== b.currency && `${r.currency} `}
                    {left && r.kind === 'credit_note' && '−'}
                    <Money v={left ? r.balance : r.total} />
                  </b>
                  {left && r.balance !== r.total && <small>of {money(r.total)}</small>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Paged>
  );
  return (
    <main className="shared">
      <header className="account-top">
        {b.logo && <img className="paper-logo" src={b.logo} alt="" />}
        <h1>{b.name}</h1>
        <p>
          For {d.contact}
          {d.tax_pin && `, PIN ${d.tax_pin}`}
        </p>
      </header>
      {paidRef && <CardResult at={path} reference={paidRef} />}
      <Problem error={open.error} />
      {d.owed.length === 0 ? (
        <section className="shared-act" role="status">
          <h2>Nothing to pay</h2>
          <p>Every invoice is paid. Thank you.</p>
        </section>
      ) : (
        <dl className="account-sums">
          {d.owed.map((o: any) => (
            <div key={o.currency}>
              <dt>{o.owed.startsWith('-') ? 'In your favour' : 'You owe'}</dt>
              <dd>
                {o.currency} {money(o.owed.replace('-', ''))}
              </dd>
              {/[1-9]/.test(o.late) && (
                <dd className="late">
                  {o.currency} {money(o.late)} is overdue
                </dd>
              )}
              {/[1-9]/.test(o.credits) && (
                <dd className="muted">
                  {money(o.invoices)} of invoices, less {money(o.credits)} of credit
                </dd>
              )}
            </div>
          ))}
        </dl>
      )}
      {d.due ? (
        <PayNow at={path} d={d} title={many ? 'In shillings' : undefined}>
          {d.open.filter((o: any) => o.kind === 'invoice').length > 1 && (d.pay || d.card) && (
            <p>This pays the oldest invoices first. To pay just one, open it below.</p>
          )}
        </PayNow>
      ) : (
        d.owed.length > 0 &&
        b.payment_details && (
          <section className="shared-act">
            <h2>How to pay</h2>
            <p className="notes">{b.payment_details}</p>
          </section>
        )
      )}
      {d.open.length > 0 && (
        <article className="paper">
          <h2>To pay</h2>
          <List rows={d.open} left />
        </article>
      )}
      {d.quotes.length > 0 && (
        <article className="paper">
          <h2>Quotes</h2>
          <List rows={d.quotes} />
        </article>
      )}
      {d.settled.length > 0 && (
        <article className="paper">
          <h2>Paid</h2>
          <List rows={d.settled} />
          {d.older && (
            <p className="muted">
              These are the latest {d.settled.length}. Ask {b.name} about older ones.
            </p>
          )}
        </article>
      )}
      <p className="muted shared-foot">
        {(b.phone || b.email) && (
          <>
            Questions? {b.phone && <a href={`tel:${b.phone}`}>{b.phone}</a>} {b.email && <a href={`mailto:${b.email}`}>{b.email}</a>}
            <br />
          </>
        )}
        Sent with <a href="/">Hesabu</a>
      </p>
    </main>
  );
}
