import { useState } from 'react';
import { Badge, Empty, Load, Pager, Problem, rowsPerPage } from '../../components/ui';
import { api, date, useGet, useSend } from '../../lib/api';
import { InviteLink, Sent } from './Invites';

interface Asked {
  id: string;
  kind: 'access' | 'message';
  name: string;
  email: string;
  phone: string | null;
  business: string | null;
  message: string | null;
  status: 'new' | 'approved' | 'declined' | 'done';
  handled_at: string | null;
  created_at: string;
}
const STATUS: Record<string, [string, string]> = {
  approved: ['Approved', 'good'],
  declined: ['Declined', 'bad'],
  done: ['Answered', 'plain'],
};
/** Only for the person who runs this server: who wants an account, and what visitors wrote. */
export function Requests() {
  const [state, setState] = useState<'new' | 'done'>('new'),
    [page, setPage] = useState(1),
    [size, setSize] = useState(rowsPerPage.get),
    [sent, setSent] = useState<{ sent: Sent; r: Asked } | null>(null);
  const q = useGet<{ rows: Asked[]; total: number; page: number; pages: number }>(
      `/operator/requests?state=${state}&page=${page}&size=${size}`,
      true,
    ),
    act = useSend(
      async (v: { r: Asked; what: string }) => ({ ...v, sent: await api<Sent>('POST', `/operator/requests/${v.r.id}/${v.what}`) }),
      (v) => {
        setSent(v.what === 'approve' ? { sent: v.sent, r: v.r } : null);
        setPage(1);
      },
    ),
    drop = useSend((id: string) => api('DELETE', `/operator/requests/${id}`));
  const busy = act.isPending || drop.isPending;
  return (
    <section className="requests">
      <p className="muted">
        Nobody gets an account until you approve them. Approving makes a link that works once. A new business is separate from yours, and
        you cannot see into its books.
      </p>
      {sent && <InviteLink key={sent.r.id} sent={sent.sent} email={sent.r.email} phone={sent.r.phone} to="keep your books on Hesabu" />}
      <div className="tabs">
        {(
          [
            ['new', 'Waiting'],
            ['done', 'Answered'],
          ] as ['new' | 'done', string][]
        ).map(([k, name]) => (
          <button
            key={k}
            aria-pressed={state === k}
            onClick={() => {
              setState(k);
              setPage(1);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <Problem error={act.error ?? drop.error} />
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            <Empty>{state === 'new' ? 'Nobody is waiting.' : 'Nothing answered yet.'}</Empty>
          ) : (
            <>
              <ul className="asks">
                {d.rows.map((r) => (
                  <li key={r.id}>
                    <div>
                      <b>{r.business ?? r.name}</b>{' '}
                      <Badge
                        s={
                          r.status === 'new'
                            ? r.kind === 'access'
                              ? ['Wants an account', 'warn']
                              : ['Message', 'plain']
                            : STATUS[r.status]
                        }
                      />
                      <small>
                        {r.business && `${r.name}, `}
                        <a href={`mailto:${r.email}`}>{r.email}</a>
                        {r.phone && `, ${r.phone}`}
                      </small>
                      {r.message && <p className="notes">{r.message}</p>}
                      <small>{date(r.created_at.slice(0, 10))}</small>
                    </div>
                    <p className="calls">
                      {r.status !== 'new' ? (
                        <button
                          className="quiet"
                          disabled={busy}
                          onClick={() => window.confirm(`Delete this from ${r.name}? It cannot be brought back.`) && drop.mutate(r.id)}
                        >
                          Delete
                        </button>
                      ) : r.kind === 'message' ? (
                        <button disabled={busy} onClick={() => act.mutate({ r, what: 'done' })}>
                          Mark as answered
                        </button>
                      ) : (
                        <>
                          <button className="primary" disabled={busy} onClick={() => act.mutate({ r, what: 'approve' })}>
                            Approve
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => window.confirm(`Decline ${r.name}? They are not told.`) && act.mutate({ r, what: 'decline' })}
                          >
                            Decline
                          </button>
                        </>
                      )}
                    </p>
                  </li>
                ))}
              </ul>
              <Pager
                {...d}
                size={size}
                set={(n, s) => {
                  setPage(n);
                  if (s) setSize(s);
                }}
              />
            </>
          )
        }
      </Load>
    </section>
  );
}
