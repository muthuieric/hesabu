import { useState } from 'react';
import { Problem, Text } from '../../components/ui';
import { api, date, useGet, useSend } from '../../lib/api';
export interface Sent {
  link?: string;
  emailed?: boolean;
  changed?: boolean;
  already?: boolean;
}
/** Shows the link once. Many people here would rather get it by WhatsApp than by email. */
export function InviteLink({ sent, email, to, phone }: { sent: Sent; email: string; to: string; phone?: string | null }) {
  const [copied, setCopied] = useState(false);
  if (sent.changed)
    return (
      <p className="notice good" role="status">
        {email} is here already. Their role was changed.
      </p>
    );
  if (sent.already)
    return (
      <p className="notice good" role="status">
        {email} has an account already. They can now choose Add a business from their menu.
      </p>
    );
  // The address this page is open on is the one that works for you, so it is used for the link too.
  const link = `${window.location.origin}/invite#${sent.link!.split('#')[1]}`,
    here = /^(localhost|127\.|\[::1)/.test(window.location.hostname);
  return (
    <div className="invite-link" role="status">
      <p>
        <b>{sent.emailed ? `We emailed the link to ${email}.` : `Send this link to ${email}.`}</b> It works once, for 7 days. You will not
        see it again. If they have an account, they can also accept inside Hesabu.
      </p>
      <input readOnly aria-label="Invitation link" value={link} onFocus={(e) => e.target.select()} />
      <p className="calls">
        <button type="button" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <a
          className="button"
          target="_blank"
          rel="noreferrer"
          href={`https://wa.me/${(phone ?? '').replace(/\D/g, '').replace(/^0/, '254')}?text=${encodeURIComponent(`You are invited to ${to}. Open this link to join: ${link}`)}`}
        >
          Send by WhatsApp
        </a>
      </p>
      {here && <p className="notice warn">This link opens only on this computer, because Hesabu is not online yet.</p>}
    </div>
  );
}
export function Waiting({ path }: { path: string }) {
  const q = useGet<any[]>(path),
    drop = useSend((id: string) => api('DELETE', `${path}/${id}`));
  if (!q.data?.length) return <Problem error={q.error} />;
  return (
    <section>
      <h2>Waiting to join</h2>
      <Problem error={drop.error} />
      <ul className="log">
        {q.data.map((i) => (
          <li key={i.id} className="split">
            <span>
              {i.email}
              <small>
                {i.role_name && `${i.role_name}, `}until {date(i.expires_at)}
              </small>
            </span>
            <button className="quiet" onClick={() => window.confirm(`Cancel the invitation for ${i.email}?`) && drop.mutate(i.id)}>
              Cancel invitation
            </button>
          </li>
        ))}
      </ul>
      <p className="muted">Lost the link? Invite them again. The old link then stops working.</p>
    </section>
  );
}
export function InviteBusiness() {
  const [email, setEmail] = useState(''),
    send = useSend(
      async () => ({ sent: await api<Sent>('POST', '/operator/invites', { email }), email }),
      () => setEmail(''),
    );
  return (
    <>
      <section>
        <p>
          Invite someone you already know. People who ask by themselves are under Requests. Whoever you invite here can set up a business of
          their own, which you cannot see into. To add staff to your own business, use People.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <Text label="Owner's email" type="email" value={email} set={setEmail} required />
          <Problem error={send.error} />
          <button className="primary" disabled={send.isPending}>
            Invite
          </button>
        </form>
        {send.data && <InviteLink sent={send.data.sent} email={send.data.email} to="keep your books on Hesabu" />}
      </section>
      <Waiting path="/operator/invites" />
    </>
  );
}
