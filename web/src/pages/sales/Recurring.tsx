import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  Empty,
  Field,
  LinkButton,
  Load,
  Money,
  Page,
  Pager,
  Problem,
  Select,
  Text,
  useAccounts,
  useCanEdit,
  useOrg,
} from '../../components/ui';
import { api, date, today, useGet, useSend } from '../../lib/api';
import { blankLine, editLine, Line, Lines, Rate, sendLines } from './Lines';

const EVERY: [string, string][] = [
  ['weekly', 'Every week'],
  ['monthly', 'Every month'],
  ['quarterly', 'Every 3 months'],
  ['yearly', 'Every year'],
];
export function Recurring() {
  const q = useGet<any[]>('/recurring'),
    list = useList('next', 'asc', ['state']),
    edit = useCanEdit('sales');
  return (
    <Page
      title="Recurring invoices"
      actions={
        edit && (
          <LinkButton to="/recurring/new" primary>
            New recurring invoice
          </LinkButton>
        )
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>Nothing is set up yet. Use this for rent, retainers and anything you bill regularly.</Empty>
          ) : (
            (() => {
              const state = list.get('state'),
                a = arrange(
                  rows.filter((r) => !state || r.is_active === (state === 'on')),
                  list,
                  (r) => [r.name, r.contact],
                  {
                    name: (r) => r.name,
                    contact: (r) => r.contact,
                    every: (r) => EVERY.findIndex((e) => e[0] === r.frequency),
                    next: (r) => (r.is_active ? r.next_date : null),
                    total: (r) => r.total,
                  },
                  ['total', 'every'],
                );
              return (
                <>
                  <Filters list={list} find="Name or customer">
                    <Pick
                      list={list}
                      k="state"
                      label="Show"
                      all="All"
                      options={[
                        ['on', 'Running'],
                        ['off', 'Stopped'],
                      ]}
                    />
                  </Filters>
                  {a.total === 0 ? (
                    <NoMatch list={list} />
                  ) : (
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <Th list={list} k="name">
                              Name
                            </Th>
                            <Th list={list} k="contact">
                              Customer
                            </Th>
                            <Th list={list} k="every">
                              How often
                            </Th>
                            <Th list={list} k="next">
                              Next invoice
                            </Th>
                            <th>What happens</th>
                            <Th list={list} k="total" right>
                              Amount
                            </Th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((r) => (
                            <tr key={r.id}>
                              <td>
                                <Link to={`/recurring/${r.id}`}>{r.name}</Link>
                                {r.last_error && <small className="late">{r.last_error}</small>}
                              </td>
                              <td>{r.contact}</td>
                              <td>{EVERY.find((e) => e[0] === r.frequency)?.[1]}</td>
                              <td>{r.is_active ? date(r.next_date) : <Badge s={['Stopped', 'plain']} />}</td>
                              <td>{r.auto_email ? 'Post and email' : r.auto_post ? 'Post' : 'Save as draft'}</td>
                              <td className="r">
                                <Money v={r.total} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <Pager {...a} />
                </>
              );
            })()
          )
        }
      </Load>
    </Page>
  );
}

export function RecurringEdit() {
  const { id } = useParams(),
    title = id ? 'Recurring invoice' : 'New recurring invoice';
  const all = useGet<any[]>(id ? '/recurring' : null),
    rates = useGet<Rate[]>('/tax-rates'),
    contacts = useGet<{ id: string; name: string }[]>('/contacts?kind=customer'),
    accounts = useAccounts();
  if ((id && !all.data) || !rates.data || !contacts.data || !accounts.ready)
    return (
      <Page title={title}>
        <Problem error={all.error ?? rates.error ?? contacts.error} />
        <p className="muted">Loading…</p>
      </Page>
    );
  const r = id ? all.data!.find((x) => x.id === id) : undefined;
  if (id && !r)
    return (
      <Page title={title}>
        <Empty>This recurring invoice no longer exists.</Empty>
      </Page>
    );
  if (!contacts.data.length)
    return (
      <Page title={title}>
        <Empty>
          Add a customer first. <Link to="/customers?new=1">Add a customer</Link>
        </Empty>
      </Page>
    );
  return (
    <Page title={title}>
      <Form r={r} rates={rates.data} contacts={contacts.data} accounts={accounts.income} />
    </Page>
  );
}

function Form({
  r,
  rates,
  contacts,
  accounts,
}: {
  r?: any;
  rates: Rate[];
  contacts: { id: string; name: string }[];
  accounts: [string, string][];
}) {
  const nav = useNavigate(),
    org = useOrg(),
    edit = useCanEdit('sales'),
    ran = r?.runs > 0;
  const [f, setF] = useState({
    name: r?.name ?? '',
    contactId: r?.contact_id ?? '',
    frequency: r?.frequency ?? 'monthly',
    startDate: r?.start_date ?? today(),
    endDate: r?.end_date ?? '',
    dueDays: String(r?.due_days ?? 14),
    reference: r?.reference ?? '',
    notes: r?.notes ?? '',
    action: r ? (r.auto_email ? 'email' : r.auto_post ? 'post' : 'draft') : 'draft',
  });
  const [lines, setLines] = useState<Line[]>(() => (r ? r.lines.map(editLine) : [blankLine(accounts, rates)]));
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const back = () => nav('/recurring', { replace: true });
  const save = useSend(() => {
    const { action, ...rest } = f;
    return api(r ? 'PUT' : 'POST', `/recurring${r ? `/${r.id}` : ''}`, {
      ...rest,
      endDate: f.endDate || null,
      dueDays: Number(f.dueDays),
      autoPost: action !== 'draft',
      autoEmail: action === 'email',
      lines: sendLines(lines),
    });
  }, back);
  const other = useSend(
    (what: 'stop' | 'delete') => (what === 'stop' ? api('POST', `/recurring/${r.id}/stop`) : api('DELETE', `/recurring/${r.id}`)),
    back,
  );
  const off = !edit || (r && !r.is_active);
  return (
    <form
      className="editor"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      {r?.last_error && <p className="notice bad">{r.last_error}</p>}
      {r && (
        <p>
          {r.is_active ? `Next invoice on ${date(r.next_date)}. ` : 'Stopped. '}
          {r.runs === 1 ? '1 invoice' : `${r.runs} invoices`} created so far.
        </p>
      )}
      <fieldset disabled={off}>
        <div className="grid4">
          <Text label="Name, for your own use" value={f.name} set={set('name')} required />
          <Select
            label="Customer"
            value={f.contactId}
            set={set('contactId')}
            options={contacts.map((c) => [c.id, c.name])}
            placeholder="Choose…"
          />
          {ran ? (
            <Field label="How often">{(i) => <input id={i} disabled value={EVERY.find((e) => e[0] === f.frequency)![1]} />}</Field>
          ) : (
            <Select label="How often" value={f.frequency} set={set('frequency')} options={EVERY} />
          )}
          <Text label="First invoice" type="date" value={f.startDate} set={set('startDate')} required disabled={ran} />
          <Text label="End date (optional)" type="date" value={f.endDate} set={set('endDate')} min={f.startDate} />
          <Text label="Days to pay" type="number" min={0} max={365} value={f.dueDays} set={set('dueDays')} required />
          <Select
            label="On each date"
            value={f.action}
            set={set('action')}
            options={[
              ['draft', 'Save a draft for me to check'],
              ['post', 'Post it automatically'],
              ...(org.canEmail || f.action === 'email' ? [['email', 'Post it and email the customer'] as [string, string]] : []),
            ]}
          />
          <Text label="Reference" value={f.reference} set={set('reference')} />
        </div>
        <Lines lines={lines} setLines={setLines} accounts={accounts} rates={rates}>
          <Field label="Note to customer">
            {(i) => <textarea id={i} rows={3} value={f.notes} onChange={(e) => set('notes')(e.target.value)} />}
          </Field>
        </Lines>
      </fieldset>
      {!r && f.startDate < today() && (
        <p className="notice warn">The first date is in the past, so an invoice will be created for every date missed since then.</p>
      )}
      <Problem error={save.error ?? other.error} />
      {edit && (
        <div className="form-actions">
          {r && (
            <button
              type="button"
              disabled={other.isPending}
              onClick={() => window.confirm('Delete this schedule? Invoices already created stay.') && other.mutate('delete')}
            >
              Delete
            </button>
          )}
          {r?.is_active && (
            <button
              type="button"
              disabled={other.isPending}
              onClick={() => window.confirm('Stop this schedule for good? Invoices already created stay.') && other.mutate('stop')}
            >
              Stop
            </button>
          )}
          {!off && (
            <button className="primary" disabled={save.isPending}>
              Save recurring invoice
            </button>
          )}
        </div>
      )}
    </form>
  );
}
