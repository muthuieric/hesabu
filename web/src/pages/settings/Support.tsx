import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Field, Problem, Text, useOrg } from '../../components/ui';
import { api, useSend } from '../../lib/api';
import { contactLink, useOptions } from '../home/SignIn';

/** Writes to whoever runs this server. It arrives in the same place as messages from the Contact page. */
export function Support({ me }: { me: { name: string; email: string } }) {
  const org = useOrg(),
    o = useOptions(),
    [message, setMessage] = useState(''),
    [phone, setPhone] = useState(''),
    send = useSend(() =>
      api('POST', '/requests', { kind: 'message', name: me.name, email: me.email, phone, business: org.name, message, website: '' }),
    );
  if (send.isSuccess)
    return (
      <section role="status">
        <h2>Message sent</h2>
        <p>The answer comes to {me.email}.</p>
        <button
          onClick={() => {
            setMessage('');
            send.reset();
          }}
        >
          Write another
        </button>
      </section>
    );
  return (
    <section>
      <p>
        For how to do something, <Link to="/questions">Questions</Link> may answer you at once. For anything else, write here.
      </p>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Field label="What do you need?" hint="If something went wrong, say what you did and what you saw.">
          {(i) => <textarea id={i} rows={6} required maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />}
        </Field>
        <Text label="Phone (optional)" type="tel" value={phone} set={setPhone} maxLength={30} autoComplete="tel" />
        <p className="muted">
          Your name, email and the name of {org.name} are sent with it. Nothing from your books is.
          {o?.contact && (
            <>
              {' '}
              You can also reach us at <a href={contactLink(o.contact)}>{o.contact}</a>.
            </>
          )}
        </p>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Send message
          </button>
        </div>
      </form>
    </section>
  );
}
