import { FormEvent, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Badge, docStatus, Field, Money, Problem, Text } from '../../components/ui';
import { ApiError, api, date, money, saveBlob, trim, useGet, useSend } from '../../lib/api';
import { CardResult, OK, PayNow, remembered } from './Pay';

const NAMES: Record<string, string> = { invoice: 'Invoice', quote: 'Quote', credit_note: 'Credit note' };
const some = (v: string) => /[1-9]/.test(v);
/** What a customer sees when they open a link they were sent. No account, and nothing but this one document. */
export default function Shared() {
  const at = useLocation(),
    go = useNavigate(),
    // Kept from the first look, because the address is tidied straight after.
    [paidRef] = useState(() => new URLSearchParams(at.search).get('reference')),
    token = at.hash.slice(1) || (paidRef ? remembered() : ''),
    ok = OK.test(token),
    q = useGet(ok ? `/shared/${token}` : null),
    d = q.data,
    waiting = d?.asked?.status === 'pending' && !!d.pay;
  useEffect(() => {
    document.title = d ? `${NAMES[d.kind]} ${d.number} from ${d.business.name}` : 'Hesabu';
  }, [d]);
  useEffect(() => {
    if (ok && at.search) go(`/view#${token}`, { replace: true });
  }, [ok, at.search]);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => q.refetch(), 5000);
    return () => clearInterval(t);
  }, [waiting]);
  const pdf = useSend(async () => {
    const r = await fetch(`/api/shared/${token}/pdf`);
    if (!r.ok) throw new ApiError(r.status, 'The download failed. Try again.');
    saveBlob(await r.blob(), `${d.number}.pdf`);
  });
  if (!ok && paidRef)
    return (
      <main className="shared">
        <div className="paper">
          <h1>Thank you</h1>
          <p>Your payment is being confirmed. To see it, open the invoice again from the message you were sent.</p>
        </div>
      </main>
    );
  if (!ok || q.error)
    return (
      <main className="shared">
        <div className="paper">
          <h1>This link does not open</h1>
          <p>{ok ? q.error!.message : 'Part of the link is missing. Open it again from the message you were sent.'}</p>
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
  const b = d.business;
  if (d.status === 'void')
    return (
      <main className="shared">
        <div className="paper">
          <h1>
            {NAMES[d.kind]} {d.number} was cancelled
          </h1>
          <p>
            {b.name} cancelled this, so there is nothing to pay.{b.phone && ` Questions? Call ${b.phone}.`}
          </p>
        </div>
      </main>
    );
  const discount = d.lines.some((l: any) => some(l.discount_percent)),
    data = `/shared/${token}`,
    deposit = d.kind === 'quote' ? d.deposit : null;
  return (
    <main className="shared">
      <div className="shared-bar">
        <span>
          {NAMES[d.kind]} from <b>{b.name}</b>
        </span>
        <button disabled={pdf.isPending} onClick={() => pdf.mutate(undefined)}>
          Download PDF
        </button>
      </div>
      <Problem error={pdf.error} />
      {d.kind === 'quote' && <Answer token={token} d={d} />}
      {paidRef && <CardResult at={data} reference={paidRef} />}
      {d.due && (
        <PayNow at={data} d={d} title={deposit ? 'Deposit' : undefined}>
          {deposit && <p>{d.business.name} starts once this part of the quote is paid. The rest comes on an invoice later.</p>}
        </PayNow>
      )}
      {deposit?.paid && (
        <section className="shared-act" role="status">
          <h2>The deposit is paid</h2>
          <p>
            Thank you. {d.business.name} received {d.currency} {money(deposit.amount)} and will invoice the rest.
          </p>
        </section>
      )}
      <article className="paper">
        <header>
          <div>
            {b.logo && <img className="paper-logo" src={b.logo} alt="" />}
            <h1>{b.name}</h1>
            {b.tax_pin && <p>PIN {b.tax_pin}</p>}
            {b.address && <p>{b.address}</p>}
            {b.phone && <p>{b.phone}</p>}
            {b.email && <p>{b.email}</p>}
          </div>
          <div className="r">
            <p className="doc-title">
              {NAMES[d.kind]} {d.number}
            </p>
            <Badge s={docStatus(d)} />
          </div>
        </header>
        <dl>
          <div>
            <dt>For</dt>
            <dd>
              {d.contact}
              {d.tax_pin && <small>PIN {d.tax_pin}</small>}
            </dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{date(d.issue_date)}</dd>
          </div>
          {d.kind !== 'credit_note' && (
            <div>
              <dt>{d.kind === 'quote' ? 'Valid until' : 'Due'}</dt>
              <dd>{date(d.due_date)}</dd>
            </div>
          )}
          {d.reference && (
            <div>
              <dt>Reference</dt>
              <dd>{d.reference}</dd>
            </div>
          )}
        </dl>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Description</th>
                <th className="r">Quantity</th>
                <th className="r">Price</th>
                {discount && <th className="r">Discount</th>}
                <th className="r">Amount</th>
              </tr>
            </thead>
            <tbody>
              {d.lines.map((l: any, i: number) => (
                <tr key={i}>
                  <td>{l.description}</td>
                  <td className="r num">{trim(l.quantity)}</td>
                  <td className="r num">{money(l.unit_price)}</td>
                  {discount && <td className="r num">{some(l.discount_percent) && `${trim(l.discount_percent)}%`}</td>}
                  <td className="r">
                    <Money v={l.net} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <table className="sums">
          <tbody>
            <tr>
              <td>Subtotal</td>
              <td className="r">
                <Money v={d.subtotal} />
              </td>
            </tr>
            <tr>
              <td>VAT</td>
              <td className="r">
                <Money v={d.tax_total} />
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr className="total">
              <td>Total {d.currency}</td>
              <td className="r">
                <Money v={d.total} />
              </td>
            </tr>
            {deposit && (
              <tr>
                <td>Deposit to start, {deposit.percent}%</td>
                <td className="r">
                  <Money v={deposit.amount} />
                </td>
              </tr>
            )}
            {d.kind === 'invoice' && some(d.amount_paid) && (
              <>
                <tr>
                  <td>Paid or credited</td>
                  <td className="r">
                    <Money v={d.amount_paid} />
                  </td>
                </tr>
                <tr>
                  <td>Left to pay</td>
                  <td className="r">
                    <Money v={d.balance} />
                  </td>
                </tr>
              </>
            )}
          </tfoot>
        </table>
        {d.notes && <p className="notes">{d.notes}</p>}
        {d.kra && (
          <p>
            <a href={d.kra} target="_blank" rel="noreferrer">
              Check this on KRA's site
            </a>
          </p>
        )}
      </article>
      <p className="muted shared-foot">
        Sent with <a href="/">Hesabu</a>
      </p>
    </main>
  );
}
function Answer({ token, d }: { token: string; d: any }) {
  const [way, setWay] = useState<'' | 'accepted' | 'declined'>(''),
    [name, setName] = useState(''),
    [note, setNote] = useState(''),
    send = useSend(() => api('POST', `/shared/${token}/answer`, { answer: way, name, note }));
  if (d.status !== 'issued')
    return (
      <section className="shared-act" role="status">
        <h2>{d.status === 'accepted' ? 'This quote was accepted' : 'This quote was declined'}</h2>
        <p>
          {d.answer && `Answered by ${d.answer.by}. `}
          {d.business.name} can see this. To change it, contact them.
        </p>
      </section>
    );
  if (d.expired)
    return (
      <section className="shared-act">
        <h2>This quote has expired</h2>
        <p>
          It was valid until {date(d.due_date)}. Ask {d.business.name} for a new one.
        </p>
      </section>
    );
  return (
    <section className="shared-act">
      <h2>Do you accept this quote?</h2>
      {d.deposit && (
        <p>
          A deposit of {d.deposit.percent}% is asked for: {d.currency} {money(d.deposit.amount)}. You can pay it here after accepting.
        </p>
      )}
      {!way ? (
        <p className="calls">
          <button className="primary" onClick={() => setWay('accepted')}>
            Accept
          </button>
          <button onClick={() => setWay('declined')}>Decline</button>
        </p>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <Text label="Your name" value={name} set={setName} required maxLength={100} autoComplete="name" />
          <Field label="Message (optional)">
            {(i) => <textarea id={i} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          <Problem error={send.error} />
          <div className="form-actions">
            <button type="button" onClick={() => setWay('')}>
              Back
            </button>
            <button className={way === 'accepted' ? 'primary' : 'danger'} disabled={send.isPending}>
              {way === 'accepted' ? 'Accept quote' : 'Decline quote'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
