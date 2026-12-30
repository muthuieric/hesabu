import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Problem, Text, PHONE } from '../../components/ui';
import { api, money, useSend } from '../../lib/api';

export const OK = /^[\w-]{32}$/;
/** Paystack sends the customer back without the secret of the link, so that it never learns it. This browser tab remembers it meanwhile. */
const remember = (token: string) => {
  try {
    sessionStorage.setItem('card-link', token);
  } catch {
    /* private mode: they open the link again */
  }
};
export const remembered = () => {
  try {
    return sessionStorage.getItem('card-link') ?? '';
  } catch {
    return '';
  }
};
/** Shown when the customer comes back from Paystack. The server asks Paystack how it went. */
export function CardResult({ at, reference }: { at: string; reference: string }) {
  const [tries, setTries] = useState(0),
    check = useSend(() => api('POST', `${at}/card/check`, { reference })),
    r = check.data as { status: string; detail: string | null; test: boolean } | undefined,
    done = !!r && (r.status !== 'pending' || !!r.detail);
  useEffect(() => {
    if (done || tries > 8) return;
    const t = setTimeout(
      () => {
        check.mutate(undefined);
        setTries(tries + 1);
      },
      tries ? 4000 : 0,
    );
    return () => clearTimeout(t);
  }, [tries, done]);
  return (
    <section className="shared-act" role="status">
      {r?.status === 'paid' ? (
        <>
          <h2>{r.test ? 'The test payment worked' : 'Your card payment arrived'}</h2>
          <p>{r.test ? 'No money moved, and nothing was marked as paid.' : 'Thank you. Paystack sends the receipt to your email.'}</p>
        </>
      ) : done ? (
        <>
          <h2>The card payment did not go through</h2>
          <p>{r!.detail}</p>
        </>
      ) : tries > 8 ? (
        <>
          <h2>The card payment is not finished</h2>
          <p>If you completed it, there is no need to pay again. It will show here once it is confirmed.</p>
        </>
      ) : (
        <h2>Checking your card payment…</h2>
      )}
    </section>
  );
}
function PayByCard({ at, d }: { at: string; d: any }) {
  const [email, setEmail] = useState('');
  const send = useSend(async () => {
    const r = await api('POST', `${at}/card`, { email });
    if (!r.url) return r; // it was paid already, and the page now shows that
    remember(at.split('/').at(-1)!);
    window.location.assign(r.url);
    return new Promise(() => undefined); // the button stays busy until Paystack's page opens
  });
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        send.mutate(undefined);
      }}
    >
      {d.pay && <h3>Pay by card</h3>}
      {d.card.test && <p className="notice warn">Test mode. No money moves, and nothing is marked as paid.</p>}
      <Text
        label="Email for the receipt"
        type="email"
        value={email}
        set={setEmail}
        required
        maxLength={200}
        autoComplete="email"
        hint="You type your card on Paystack's secure page."
      />
      <Problem error={send.error} />
      <button className={d.pay ? '' : 'primary'} disabled={send.isPending}>
        {send.isPending ? 'Opening Paystack…' : `Pay ${money(d.card.amount)} by card`}
      </button>
    </form>
  );
}
/** What is left to pay, and every way the business can take it. `at` is the address of the page's data: /shared/… or /account/… */
export function PayNow({ at, d, title, children }: { at: string; d: any; title?: string; children?: ReactNode }) {
  const [phone, setPhone] = useState(''),
    send = useSend(() => api('POST', `${at}/pay`, { phone })),
    state = d.asked?.status;
  return (
    <section className="shared-act">
      <h2>
        {title && `${title}: `}
        {d.due.currency} {money(d.due.amount)} to pay
      </h2>
      {children}
      {d.received ? (
        <p>
          Your payment of {money(d.received)} arrived. {d.business.name} is recording it, so there is no need to pay again.
        </p>
      ) : d.pay && state === 'pending' ? (
        <p role="status">Look at your phone and enter your M-Pesa PIN. This page changes by itself when the payment arrives.</p>
      ) : (
        <>
          {d.pay && (
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                send.mutate(undefined);
              }}
            >
              {state === 'paid' && d.asked.detail && (
                <p className="notice good">The test payment worked. No money moved, and nothing was marked as paid.</p>
              )}
              {state === 'failed' && <p className="notice warn">The last try did not go through. {d.asked.detail}</p>}
              <Text label="M-Pesa number" value={phone} set={setPhone} required {...PHONE} autoComplete="tel" placeholder="0712 345 678" />
              <Problem error={send.error} />
              <button className="primary" disabled={send.isPending}>
                {send.isPending ? 'Sending…' : `Pay ${money(d.pay).replace(/\.00$/, '')} by M-Pesa`}
              </button>
            </form>
          )}
          {d.card && <PayByCard at={at} d={d} />}
          {d.business.payment_details ? (
            <>
              {(d.pay || d.card) && <h3>Other ways to pay</h3>}
              <p className="notes">{d.business.payment_details}</p>
            </>
          ) : (
            !d.pay && !d.card && <p>Ask {d.business.name} how to pay.</p>
          )}
        </>
      )}
    </section>
  );
}
