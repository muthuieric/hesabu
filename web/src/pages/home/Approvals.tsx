import { useState } from 'react';
import { Badge, Dialog, Field, Load, Money, Page, Problem, useCanEdit } from '../../components/ui';
import { Rows } from '../../components/list';
import { api, useGet, useSend } from '../../lib/api';

const STATUS: Record<string, [string, string]> = {
  approved: ['Approved', 'good'],
  declined: ['Declined', 'bad'],
  cancelled: ['Cancelled', 'plain'],
};
const when = (d: string) => new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
/** What waits for a second person, and what was decided before. */
export function Approvals() {
  const q = useGet('/approvals'),
    done = useGet('/approvals?done=1'),
    any = useCanEdit('purchases', 'payroll', 'accounting', 'sales'),
    [no, setNo] = useState<any>(null);
  const act = useSend((v: { id: string; what: string }) => api('POST', `/approvals/${v.id}/${v.what}`, {}));
  return (
    <Page title="Approvals">
      <Problem error={act.error} />
      <Load q={q}>
        {(d) => (
          <>
            {d.limit === null && <p className="notice">Approvals are off. The owner can turn them on under Settings, People.</p>}
            {d.rows.length === 0 ? (
              <p className="muted">Nothing is waiting.</p>
            ) : (
              <ul className="asks">
                {d.rows.map((a: any) => (
                  <li key={a.id}>
                    <div>
                      <b>{a.summary}</b>
                      <small>
                        Asked by {a.mine ? 'you' : a.requested_by}, {when(a.requested_at)}
                      </small>
                    </div>
                    <b>
                      <Money v={a.amount} />
                    </b>
                    <p className="calls">
                      {a.mine ? (
                        <button disabled={act.isPending} onClick={() => act.mutate({ id: a.id, what: 'cancel' })}>
                          Take it back
                        </button>
                      ) : d.mayApprove && any ? (
                        <>
                          <button
                            className="primary"
                            disabled={act.isPending}
                            onClick={() =>
                              window.confirm(`Approve ${a.summary}? It goes into the books at once.`) &&
                              act.mutate({ id: a.id, what: 'approve' })
                            }
                          >
                            Approve
                          </button>
                          <button onClick={() => setNo(a)}>Decline</button>
                        </>
                      ) : (
                        <Badge s={['Waiting', 'warn']} />
                      )}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Load>
      {(done.data?.rows.length ?? 0) > 0 && (
        <section>
          <h2>Decided</h2>
          <Rows
            rows={done.data.rows as any[]}
            find="What, who or amount"
            words={(a) => [a.summary, a.requested_by, a.decided_by, a.note, a.amount]}
            columns={{ date: (a) => a.decided_at }}
            sort="date"
            day={(a) => a.decided_at}
            choices={[
              {
                k: 'status',
                label: 'Show',
                all: 'All',
                options: Object.entries(STATUS).map(([k, v]) => [k, v[0]] as [string, string]),
                test: (a, v) => a.status === v,
              },
            ]}
          >
            {(rows) => (
              <ul className="log">
                {rows.map((a: any) => (
                  <li key={a.id}>
                    {a.summary}, <Money v={a.amount} /> <Badge s={STATUS[a.status]} />
                    <small>
                      Asked by {a.requested_by}
                      {a.decided_by && `, decided by ${a.decided_by}`}, {when(a.decided_at)}
                      {a.note && `. ${a.note}`}
                    </small>
                  </li>
                ))}
              </ul>
            )}
          </Rows>
        </section>
      )}
      {no && <Decline a={no} onClose={() => setNo(null)} />}
    </Page>
  );
}
function Decline({ a, onClose }: { a: any; onClose: () => void }) {
  const [note, setNote] = useState(''),
    send = useSend(() => api('POST', `/approvals/${a.id}/decline`, { note }), onClose);
  return (
    <Dialog title={`Decline ${a.summary}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Field label="Why">{(i) => <input id={i} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />}</Field>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="danger" disabled={send.isPending}>
            Decline
          </button>
        </div>
      </form>
    </Dialog>
  );
}
