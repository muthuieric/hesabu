import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Logo } from '../../components/Logo';
import { Problem, Text } from '../../components/ui';
import { api, useGet, useSend } from '../../lib/api';

export const PASSWORD = { type: 'password', required: true, minLength: 10, hint: 'At least 10 characters', autoComplete: 'new-password' };
function Gate({ title, submit, children }: { title: string; submit: () => void; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | Hesabu`;
  }, [title]);
  return (
    <main className="gate">
      <div className="kikoy" aria-hidden />
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          submit();
        }}
      >
        <p>
          <Link to="/" className="home-link" aria-label="Hesabu, home">
            <Logo />
          </Link>
        </p>
        <h1>{title}</h1>
        {children}
      </form>
    </main>
  );
}
export interface Options {
  openSignUp: boolean;
  contact: string | null;
  operator: string | null;
  address: string | null;
  plans: { name: string; about: string | null; price: string; months: number; trial_days: number }[];
}
export const useOptions = () => useGet<Options>('/auth/options').data;
/** A way to reach whoever runs this server: an email address or a WhatsApp number. */
export const contactLink = (c: string) =>
  c.includes('@')
    ? `mailto:${c}?subject=${encodeURIComponent('A question about Hesabu')}`
    : `https://wa.me/${c.replace(/\D/g, '').replace(/^0/, '254')}`;
/** Agreeing is a choice of its own, so the box starts empty. */
const Agree = () => (
  <label className="check">
    <input type="checkbox" required />{' '}
    <span>
      I agree to the{' '}
      <a href="/terms" target="_blank" rel="noreferrer">
        terms
      </a>{' '}
      and have read the{' '}
      <a href="/privacy" target="_blank" rel="noreferrer">
        privacy page
      </a>
    </span>
  </label>
);
const Ask = () => <Link to="/sign-up">{useOptions()?.openSignUp ? 'Create an account' : 'Request access'}</Link>;

/** Opened from an invitation link. The secret after the # is taken out of the address at once. */
export function Join({ me, visitor, done }: { me?: { name: string; email: string }; visitor: boolean; done: (orgId?: string) => void }) {
  const [token] = useState(() => window.location.hash.slice(1)),
    [name, setName] = useState(''),
    [password, setPassword] = useState('');
  const [i, setI] = useState<{ email: string; business: string | null; invitedBy: string | null; hasAccount: boolean } | null>(null),
    [bad, setBad] = useState<Error | null>(null);
  useEffect(() => {
    window.history.replaceState(window.history.state, '', '/invite');
    api('POST', '/auth/invite', { token: token.padEnd(20, '-') }).then(setI, setBad);
  }, []);
  const join = useSend(
      () => api('POST', '/auth/register', { name, password, token, terms: true }),
      () => done(),
    ),
    accept = useSend(
      () => api('POST', '/auth/invite/accept', { token }),
      (r) => done(r.orgId ?? undefined),
    ),
    out = useSend(() => api('POST', '/auth/logout'));
  if (bad)
    return (
      <Gate title="This link does not work" submit={() => undefined}>
        <p>
          {(bad as { status?: number }).status === 0
            ? bad.message
            : 'It may have been used already, replaced by a newer one, or be more than 7 days old. Ask for a new one.'}
        </p>
        <p className="gate-links">
          <Link to={visitor ? '/sign-in' : '/'}>{visitor ? 'Sign in' : 'Open Hesabu'}</Link>
        </p>
      </Gate>
    );
  if (!i)
    return (
      <Gate title="Opening your invitation" submit={() => undefined}>
        <p className="muted" role="status">
          Loading…
        </p>
      </Gate>
    );
  const what = i.business ? `Join ${i.business}` : 'Start your books',
    mine = me && !visitor && me.email.toLowerCase() === i.email.toLowerCase();
  if (me && !visitor && !mine)
    return (
      <Gate title={what} submit={() => out.mutate(undefined)}>
        <p>
          This invitation is for {i.email}, and you are signed in as {me.email}.
        </p>
        <Problem error={out.error} />
        <button className="primary wide" disabled={out.isPending}>
          Sign out and continue
        </button>
        <p className="gate-links">
          <Link to="/">Stay signed in</Link>
        </p>
      </Gate>
    );
  if (mine)
    return (
      <Gate title={what} submit={() => accept.mutate(undefined)}>
        <p>{i.invitedBy ? `${i.invitedBy} invited you.` : 'You are invited.'}</p>
        <Problem error={accept.error} />
        <button className="primary wide" disabled={accept.isPending}>
          {i.business ? 'Join' : 'Continue'}
        </button>
      </Gate>
    );
  if (i.hasAccount) return <SignIn note={`Sign in as ${i.email} to ${i.business ? `join ${i.business}` : 'continue'}.`} start={i.email} />;
  return (
    <Gate title={what} submit={() => join.mutate(undefined)}>
      <p className="muted">
        {i.invitedBy ? `${i.invitedBy} invited you. ` : ''}You will sign in with {i.email}.
      </p>
      <input type="hidden" autoComplete="username" value={i.email} readOnly />
      <Text label="Your name" value={name} set={setName} required autoComplete="name" />
      <Text label="Password" value={password} set={setPassword} {...PASSWORD} />
      <Agree />
      <Problem error={join.error} />
      <button className="primary wide" disabled={join.isPending}>
        {i.business ? 'Join' : 'Create account'}
      </button>
    </Gate>
  );
}
export function SignIn({ isNew = false, note, start = '' }: { isNew?: boolean; note?: string; start?: string }) {
  const [name, setName] = useState(''),
    [email, setEmail] = useState(start),
    [password, setPassword] = useState('');
  const [ticket, setTicket] = useState(''),
    [code, setCode] = useState('');
  const send = useSend(async () => {
    const r = await api(
      'POST',
      isNew ? '/auth/register' : '/auth/login',
      isNew ? { name, email, password, terms: true } : { email, password },
    );
    if (r?.ticket) {
      setTicket(r.ticket);
      setPassword('');
    }
    return r;
  });
  const second = useSend(() => api('POST', '/auth/login/code', { ticket, code }));
  if (ticket)
    return (
      <Gate title="Enter your code" submit={() => second.mutate(undefined)}>
        <p className="muted">Open your authenticator app and type the 6 numbers for Hesabu. Lost your phone? Use a recovery code.</p>
        <Text label="Code" value={code} set={setCode} required autoFocus autoComplete="one-time-code" maxLength={30} spellCheck={false} />
        <Problem error={second.error} />
        <button className="primary wide" disabled={second.isPending}>
          Sign in
        </button>
        <p className="gate-links">
          <button
            type="button"
            className="link"
            onClick={() => {
              setTicket('');
              setCode('');
              second.reset();
            }}
          >
            Start again
          </button>
        </p>
      </Gate>
    );
  return (
    <Gate title={isNew ? 'Create your account' : 'Sign in to your books'} submit={() => send.mutate(undefined)}>
      {note && <p className="notice warn">{note}</p>}
      {isNew && <Text label="Your name" value={name} set={setName} required autoComplete="name" />}
      <Text label="Email" type="email" value={email} set={setEmail} required autoComplete="email" />
      {isNew ? (
        <Text label="Password" value={password} set={setPassword} {...PASSWORD} />
      ) : (
        <Text label="Password" type="password" value={password} set={setPassword} required autoComplete="current-password" />
      )}
      {isNew && <Agree />}
      <Problem error={send.error} />
      <button className="primary wide" disabled={send.isPending}>
        {isNew ? 'Create account' : 'Sign in'}
      </button>
      <p className="gate-links">
        {isNew ? (
          <Link to="/sign-in">I already have an account</Link>
        ) : (
          <>
            <Link to="/forgot">Forgot your password?</Link>
            <Ask />
          </>
        )}
      </p>
    </Gate>
  );
}
export function Forgot() {
  const [email, setEmail] = useState(''),
    send = useSend(() => api('POST', '/auth/forgot', { email }));
  return (
    <Gate title="Choose a new password" submit={() => send.mutate(undefined)}>
      {send.isSuccess ? (
        <p role="status">If {email} has an account, a link is on its way. It works once, for one hour. Check your spam folder too.</p>
      ) : (
        <>
          <p className="muted">We will email you a link.</p>
          <Text label="Email" type="email" value={email} set={setEmail} required autoComplete="email" />
          <Problem error={send.error} />
          <button className="primary wide" disabled={send.isPending}>
            Send the link
          </button>
        </>
      )}
      <p className="gate-links">
        <Link to="/sign-in">Back to sign in</Link>
      </p>
    </Gate>
  );
}
/** The one-time code comes after the # in the address, which browsers never send to a server, so it does not end up in any log. */
export function Reset() {
  const [token] = useState(() => window.location.hash.slice(1)),
    [password, setPassword] = useState(''),
    nav = useNavigate(),
    send = useSend(() => api('POST', '/auth/reset', { token, password }));
  useEffect(() => {
    window.history.replaceState(window.history.state, '', '/reset');
  }, []);
  return (
    <Gate title="Choose a new password" submit={() => send.mutate(undefined)}>
      {send.isSuccess ? (
        <>
          <p role="status">Your password is changed. Every device was signed out.</p>
          <button type="button" className="primary wide" onClick={() => nav('/sign-in')}>
            Sign in
          </button>
        </>
      ) : token.length < 20 ? (
        <>
          <p>This link is not complete. Open it again from the email, or ask for a new one.</p>
          <p className="gate-links">
            <Link to="/forgot">Ask for a new link</Link>
          </p>
        </>
      ) : (
        <>
          <Text label="New password" value={password} set={setPassword} {...PASSWORD} />
          <Problem error={send.error} />
          <button className="primary wide" disabled={send.isPending}>
            Save password
          </button>
          {send.isError && (
            <p className="gate-links">
              <Link to="/forgot">Ask for a new link</Link>
            </p>
          )}
        </>
      )}
    </Gate>
  );
}
