import { useEffect, useState } from 'react';
import { Badge, Load, Problem, Text } from '../../components/ui';
import { api, useGet, useSend } from '../../lib/api';

const DAYS: [number, string][] = [
  [-7, '7 days before it is due'],
  [-3, '3 days before'],
  [0, 'On the day'],
  [1, '1 day late'],
  [7, '7 days late'],
  [14, '14 days late'],
  [30, '30 days late'],
];
/** When customers are reminded, and the account that sends texts. */
export function RemindersForm() {
  const q = useGet('/reminders/settings'),
    s = q.data?.settings;
  const [f, setF] = useState({ isActive: false, days: [-3, 1, 7, 14], byEmail: true, bySms: false });
  const [sms, setSms] = useState({ username: '', apiKey: '', sender: '' });
  useEffect(() => {
    if (s) setF({ isActive: s.is_active, days: s.days, byEmail: s.by_email, bySms: s.by_sms });
    if (q.data?.sms) setSms({ username: q.data.sms.username, apiKey: '', sender: q.data.sms.sender ?? '' });
  }, [q.data]);
  const save = useSend((v: Partial<typeof f>) => api('PUT', '/reminders/settings', { ...f, ...v })),
    connect = useSend(() => api('PUT', '/reminders/sms', { ...sms, apiKey: sms.apiKey.trim() || null })),
    drop = useSend(() => api('DELETE', '/reminders/sms'));
  return (
    <>
      <section>
        <h2>Payment reminders {s && <Badge s={s.is_active ? ['On', 'good'] : ['Off', 'plain']} />}</h2>
        <p className="muted">
          Unpaid invoices are followed up by themselves, between 8 in the morning and 6 in the evening. Each reminder goes once. You can
          leave out a customer on their own page, and send one by hand, also by WhatsApp, from any invoice.
        </p>
        <Load q={q}>
          {(d) => (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate({ isActive: true });
              }}
            >
              <fieldset className="days">
                <legend>When</legend>
                {DAYS.map(([n, l]) => (
                  <label key={n} className="check">
                    <input
                      type="checkbox"
                      checked={f.days.includes(n)}
                      onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, n] : f.days.filter((x) => x !== n) })}
                    />{' '}
                    {l}
                  </label>
                ))}
              </fieldset>
              <fieldset className="days">
                <legend>How</legend>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={f.byEmail}
                    disabled={!d.canEmail}
                    onChange={(e) => setF({ ...f, byEmail: e.target.checked })}
                  />{' '}
                  Email, with the invoice attached{!d.canEmail && '. Add your email settings to api/.env first'}
                </label>
                <label className="check">
                  <input type="checkbox" checked={f.bySms} disabled={!d.sms} onChange={(e) => setF({ ...f, bySms: e.target.checked })} />{' '}
                  Text message
                  {!d.sms && '. Connect Africa’s Talking below first'}
                </label>
              </fieldset>
              <Problem error={save.error} />
              <div className="form-actions">
                {s.is_active && (
                  <button type="button" disabled={save.isPending} onClick={() => save.mutate({ isActive: false })}>
                    Turn off
                  </button>
                )}
                <button className="primary" disabled={save.isPending || f.days.length === 0}>
                  {s.is_active ? 'Save changes' : 'Turn on'}
                </button>
              </div>
            </form>
          )}
        </Load>
      </section>
      <section>
        <h2>Text messages {q.data && <Badge s={q.data.sms ? ['Connected', 'good'] : ['Off', 'plain']} />}</h2>
        <p className="muted">
          Texts go through Africa's Talking, with your own account and airtime. The customer's number and the message are sent to them. To
          try it without sending anything, use the username sandbox and a sandbox key.
        </p>
        <form
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            connect.mutate(undefined);
          }}
        >
          <div className="grid2">
            <Text label="Username" value={sms.username} set={(username) => setSms({ ...sms, username })} required />
            <Text
              label="API key"
              type="password"
              autoComplete="new-password"
              value={sms.apiKey}
              set={(apiKey) => setSms({ ...sms, apiKey })}
              required={!q.data?.sms}
              hint={q.data?.sms ? 'Saved. Leave empty to keep it.' : undefined}
            />
            <Text
              label="Sender name"
              value={sms.sender}
              set={(sender) => setSms({ ...sms, sender })}
              hint="Only if they have approved one for you."
              maxLength={20}
            />
          </div>
          <Problem error={connect.error ?? drop.error} />
          <div className="form-actions">
            {q.data?.sms && (
              <button type="button" onClick={() => window.confirm('Stop sending texts?') && drop.mutate(undefined)}>
                Disconnect
              </button>
            )}
            <button className="primary" disabled={connect.isPending}>
              Save
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
