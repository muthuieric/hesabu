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
  PHONE,
  useOrg,
} from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { api, date, today, useGet, useSend } from '../../lib/api';
import { EditContact } from './Contacts';
import { Files, ShareDialog } from './document-dialogs';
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
    [sharing, setSharing] = useState(false),
    org = useOrg(),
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
                <button onClick={() => setSharing(true)}>Share their page</button>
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
        <Load q={q}>
          {(c) =>
            tab === 'documents' ? <Papers c={c} /> : <Overview c={c} edit={edit} share={customer ? () => setSharing(true) : undefined} />
          }
        </Load>
      )}
      {sharing && <ShareDialog id={id!} contact org={org.name} onClose={() => setSharing(false)} />}
      {editing && d && <EditContact kind={kind} c={d} onClose={() => setEditing(false)} />}
    </Page>
  );
}

function Overview({ c, edit, share }: { c: any; edit: boolean; share?: () => void }) {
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
        {share && (
          <section className="panel">
            <h2>Their page</h2>
            <p className="muted">
              {!c.link
                ? 'One private link where they see every invoice, what they owe, and can pay.'
                : c.link.seen_at
                  ? `First opened ${date(new Date(c.link.seen_at).toLocaleDateString('en-CA'))}.`
                  : 'Shared, and not opened yet.'}
            </p>
            {edit && <button onClick={share}>{c.link ? 'Send the link again' : 'Share their page'}</button>}
          </section>
        )}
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
        <Rows
          rows={c.notes as any[]}
          find="Words in a note"
          words={(n) => [n.body, n.person]}
          columns={{}}
          sort=""
          day={(n) => n.created_at}
        >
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
        </Rows>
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
          <Text label="Phone" value={f.phone} set={set('phone')} {...PHONE} />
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
const KINDS: Record<string, string> = Object.fromEntries(Object.entries(T).map(([k, v]) => [k, v.one[0].toUpperCase() + v.one.slice(1)]));
/** Invoices, quotes and the rest in one table. Also used on a project. */
export function DocumentTable({ rows }: { rows: any[] }) {
  return (
    <Rows
      rows={rows}
      find="Number or amount"
      words={(x) => [x.number, x.total, KINDS[x.kind]]}
      columns={{ number: (x) => x.number, kind: (x) => KINDS[x.kind], date: (x) => x.issue_date, total: (x) => x.total }}
      numbers={['total']}
      sort="date"
      day={(x) => x.issue_date}
      choices={[
        {
          k: 'kind',
          label: 'Kind',
          all: 'All',
          options: [...new Set(rows.map((x) => x.kind as string))].map((k) => [k, KINDS[k]] as [string, string]),
          test: (x, v) => x.kind === v,
        },
      ]}
    >
      {(page, list) => (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <Th list={list} k="number" date>
                  Number
                </Th>
                <Th list={list} k="kind">
                  Kind
                </Th>
                <Th list={list} k="date" date>
                  Date
                </Th>
                <th>Status</th>
                <Th list={list} k="total" right>
                  Total
                </Th>
              </tr>
            </thead>
            <tbody>
              {page.map((x) => (
                <tr key={x.id}>
                  <td className="c-a">
                    <Link to={`${PATH[x.kind as Kind]}/${x.id}`}>{x.number ?? 'Draft'}</Link>
                  </td>
                  <td className="c-top">{KINDS[x.kind]}</td>
                  <td className="nowrap c-b">{date(x.issue_date)}</td>
                  <td className="c-st">
                    <Badge s={docStatus(x)} />
                  </td>
                  <td className="r nowrap c-amt">
                    {x.currency} <Money v={x.total} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Rows>
  );
}
