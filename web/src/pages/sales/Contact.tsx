import { FormEvent, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Dialog,
  docStatus,
  Field,
  LinkButton,
  Load,
  Menu,
  Money,
  Page,
  Paged,
  Problem,
  Text,
  useCanEdit,
} from '../../components/ui';
import { api, date, today, useGet, useSend } from '../../lib/api';
import { EditContact } from './Contacts';
import { Files } from './document-dialogs';
import { Kind, PATH, T } from './document-kinds';
import { Statement } from './Statement';

/** Everything about one customer or supplier: how to reach them, what was said, what was sent, and the account. */
export function Contact({ kind }: { kind: 'customer' | 'supplier' }) {
  const { id } = useParams(),
    [params, setParams] = useSearchParams(),
    tab = params.get('tab') ?? '',
    customer = kind === 'customer',
    edit = useCanEdit(customer ? 'sales' : 'purchases'),
    q = useGet(`/contacts/${id}`),
    [editing, setEditing] = useState(false),
    d = q.data;
  return (
    <Page
      title={d?.name ?? (customer ? 'Customer' : 'Supplier')}
      actions={
        d &&
        edit && (
          <>
            {customer && (
              <Menu label="More" className="right">
                <Link to={`/quotes/new?contact=${id}`}>New quote</Link>
                <Link to={`/payments/received/new?contact=${id}`}>Record payment</Link>
              </Menu>
            )}
            <button onClick={() => setEditing(true)}>Edit</button>
            <LinkButton primary to={`/${customer ? 'invoices' : 'bills'}/new?contact=${id}`}>
              {customer ? 'New invoice' : 'New bill'}
            </LinkButton>
          </>
        )
      }
    >
      <div className="tabs">
        {(
          [
            ['', 'Overview'],
            ['documents', 'Documents'],
            ['statement', 'Statement'],
          ] as [string, string][]
        ).map(([k, name]) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setParams(k ? { tab: k } : {}, { replace: true })}>
            {name}
          </button>
        ))}
      </div>
      {tab === 'statement' ? (
        <Statement kind={kind} id={id!} />
      ) : (
        <Load q={q}>{(c) => (tab === 'documents' ? <Papers c={c} /> : <Overview c={c} edit={edit} />)}</Load>
      )}
      {editing && d && <EditContact kind={kind} c={d} onClose={() => setEditing(false)} />}
    </Page>
  );
}

function Overview({ c, edit }: { c: any; edit: boolean }) {
  const [person, setPerson] = useState<any>(null),
    drop = useSend((p: string) => api('DELETE', `/contacts/${c.id}/people/${p}`));
  const details = [
    ['Phone', c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>],
    ['Email', c.email && <a href={`mailto:${c.email}`}>{c.email}</a>],
    ['KRA PIN', c.tax_pin],
    ['Address', c.address],
  ].filter((x) => x[1]);
  return (
    <div className="contact-page">
      <Notes c={c} edit={edit} />
      <div className="contact-side">
        <section className="panel">
          <h2>Details</h2>
          {details.length === 0 ? (
            <p className="muted">No phone, email or PIN yet.</p>
          ) : (
            <dl className="facts">
              {details.map(([l, v]) => (
                <div key={l as string}>
                  <dt>{l}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <section className="panel">
          <h2>People</h2>
          {c.people.length === 0 && <p className="muted">Who do you talk to there? Add their name and number.</p>}
          <ul className="people">
            {c.people.map((p: any) => (
              <li key={p.id}>
                <b>{p.name}</b>
                {p.job && <small>{p.job}</small>}
                {p.phone && <a href={`tel:${p.phone}`}>{p.phone}</a>}
                {p.email && <a href={`mailto:${p.email}`}>{p.email}</a>}
                {edit && (
                  <span>
                    <button className="quiet" onClick={() => setPerson(p)}>
                      Edit
                    </button>
                    <button className="quiet" onClick={() => window.confirm(`Remove ${p.name}?`) && drop.mutate(p.id)}>
                      Remove
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <Problem error={drop.error} />
          {edit && <button onClick={() => setPerson({})}>Add a person</button>}
        </section>
        <div className="panel">
          <Files of={{ contactId: c.id }} files={c.files} edit={edit} />
          {!edit && !c.files.length && <p className="muted">No files.</p>}
        </div>
      </div>
      {person && <PersonDialog contact={c.id} p={person} onClose={() => setPerson(null)} />}
    </div>
  );
}
function Notes({ c, edit }: { c: any; edit: boolean }) {
  const [body, setBody] = useState(''),
    [follow, setFollow] = useState('');
  const add = useSend(
      () => api('POST', `/contacts/${c.id}/notes`, { body, followUp: follow || null }),
      () => {
        setBody('');
        setFollow('');
      },
    ),
    done = useSend((n: string) => api('POST', `/contacts/${c.id}/notes/${n}/done`)),
    drop = useSend((n: string) => api('DELETE', `/contacts/${c.id}/notes/${n}`));
  return (
    <section className="panel">
      <h2>Notes and follow-ups</h2>
      {edit && (
        <form
          className="note-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            add.mutate(undefined);
          }}
        >
          <Field label="New note">
            {(i) => (
              <textarea
                id={i}
                rows={3}
                required
                maxLength={2000}
                value={body}
                placeholder="What was said or agreed"
                onChange={(e) => setBody(e.target.value)}
              />
            )}
          </Field>
          <div>
            <Text label="Remind me on (optional)" type="date" value={follow} set={setFollow} min={today()} />
            <button className="primary" disabled={add.isPending}>
              Save note
            </button>
          </div>
        </form>
      )}
      <Problem error={add.error ?? done.error ?? drop.error} />
      {c.notes.length === 0 ? (
        <p className="muted">Nothing written yet. Notes with a date come back on Home when it is time to call.</p>
      ) : (
        <Paged rows={c.notes as any[]}>
          {(rows) => (
            <ul className="notes-list">
              {rows.map((n) => {
                const open = n.follow_up && !n.done_at;
                return (
                  <li key={n.id}>
                    <p>{n.body}</p>
                    <small>
                      {n.person}, {date(new Date(n.created_at).toLocaleDateString('en-CA'))}
                    </small>
                    {n.follow_up && (
                      <Badge
                        s={open ? [`Follow up ${date(n.follow_up)}`, n.follow_up < today() ? 'bad' : 'warn'] : ['Followed up', 'good']}
                      />
                    )}
                    {edit && (
                      <span>
                        {open && (
                          <button className="quiet" disabled={done.isPending} onClick={() => done.mutate(n.id)}>
                            Mark as done
                          </button>
                        )}
                        <button className="quiet" onClick={() => window.confirm('Remove this note?') && drop.mutate(n.id)}>
                          Remove
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Paged>
      )}
    </section>
  );
}
function PersonDialog({ contact, p, onClose }: { contact: string; p: any; onClose: () => void }) {
  const [f, setF] = useState({ name: p.name ?? '', job: p.job ?? '', phone: p.phone ?? '', email: p.email ?? '' }),
    set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v }),
    send = useSend(() => api(p.id ? 'PUT' : 'POST', `/contacts/${contact}/people${p.id ? `/${p.id}` : ''}`, f), onClose);
  return (
    <Dialog title={p.id ? 'Edit person' : 'Add a person'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={f.name} set={set('name')} required maxLength={120} />
          <Text label="Job" value={f.job} set={set('job')} maxLength={80} />
          <Text label="Phone" type="tel" value={f.phone} set={set('phone')} maxLength={40} />
          <Text label="Email" type="email" value={f.email} set={set('email')} />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save person
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Papers({ c }: { c: any }) {
  if (!c.documents.length) return <div className="empty">Nothing has been sent or received yet.</div>;
  return <DocumentTable rows={c.documents} />;
}
/** Invoices, quotes and the rest in one table. Also used on a project. */
export function DocumentTable({ rows }: { rows: any[] }) {
  return (
    <Paged rows={rows}>
      {(page) => (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Number</th>
                <th>Kind</th>
                <th>Date</th>
                <th>Status</th>
                <th className="r">Total</th>
              </tr>
            </thead>
            <tbody>
              {page.map((x) => (
                <tr key={x.id}>
                  <td>
                    <Link to={`${PATH[x.kind as Kind]}/${x.id}`}>{x.number ?? 'Draft'}</Link>
                  </td>
                  <td>{T[x.kind as Kind].one[0].toUpperCase() + T[x.kind as Kind].one.slice(1)}</td>
                  <td className="nowrap">{date(x.issue_date)}</td>
                  <td>
                    <Badge s={docStatus(x)} />
                  </td>
                  <td className="r nowrap">
                    {x.currency} <Money v={x.total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Paged>
  );
}
