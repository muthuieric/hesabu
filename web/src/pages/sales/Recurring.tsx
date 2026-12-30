import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  BranchSelect,
  ProjectSelect,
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
const MAKES: Record<string, string> = { invoice: 'Invoice', bill: 'Bill', expense: 'Expense' };
/** Invoices that repeat, or with `costs`, the bills and expenses that do. */
export function Recurring({ costs = false }: { costs?: boolean }) {
  const q = useGet<any[]>('/recurring'),
    list = useList('next', 'asc', ['state']),
    at = costs ? '/recurring-costs' : '/recurring',
    edit = useCanEdit(costs ? 'purchases' : 'sales');
  return (
    <Page
      title={costs ? 'Recurring bills and expenses' : 'Recurring invoices'}
      actions={
        edit && (
          <LinkButton to={`${at}/new`} primary>
            {costs ? 'New recurring cost' : 'New recurring invoice'}
          </LinkButton>
        )
      }
    >
      <Load q={q}>
        {(all) => {
          const rows = all.filter((r) => (r.kind !== 'invoice') === costs);
          return rows.length === 0 ? (
            <Empty>
              {costs
                ? 'Nothing is set up yet. Use this for rent, internet, insurance and anything else you pay regularly.'
                : 'Nothing is set up yet. Use this for rent, retainers and anything you bill regularly.'}
            </Empty>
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
                  <Filters list={list} find={costs ? 'Name or supplier' : 'Name or customer'}>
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
                      <table className="cards">
                        <thead>
                          <tr>
                            <Th list={list} k="name">
                              Name
                            </Th>
                            <Th list={list} k="contact">
                              {costs ? 'Paid to' : 'Customer'}
                            </Th>
                            <Th list={list} k="every">
                              How often
                            </Th>
                            <Th list={list} k="next">
                              {costs ? 'Next date' : 'Next invoice'}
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
                              <td className="c-top">
                                <Link to={`${at}/${r.id}`}>{r.name}</Link>
                                {r.last_error && <small className="late">{r.last_error}</small>}
                              </td>
                              <td className="c-more">{r.contact}</td>
                              <td className="c-a">{EVERY.find((e) => e[0] === r.frequency)?.[1]}</td>
                              <td className="c-b nowrap">{r.is_active ? date(r.next_date) : <Badge s={['Stopped', 'plain']} />}</td>
                              <td className="c-no">
                                {costs && <>{MAKES[r.kind]}: </>}
                                {r.kind === 'expense'
                                  ? 'Record as paid'
                                  : r.auto_email
                                    ? 'Post and email'
                                    : r.auto_post
                                      ? 'Post'
                                      : 'Save as draft'}
                              </td>
                              <td className="r c-amt">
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
          );
        }}
      </Load>
    </Page>
  );
}

export function RecurringEdit({ costs = false }: { costs?: boolean }) {
  const { id } = useParams(),
    title = costs ? (id ? 'Recurring cost' : 'New recurring cost') : id ? 'Recurring invoice' : 'New recurring invoice';
  const all = useGet<any[]>(id ? '/recurring' : null),
    rates = useGet<Rate[]>('/tax-rates'),
    contacts = useGet<{ id: string; name: string }[]>(`/contacts?kind=${costs ? 'supplier' : 'customer'}`),
    accounts = useAccounts();
  if ((id && !all.data) || !rates.data || !contacts.data || !accounts.ready)
    return (
      <Page title={title}>
        <Problem error={all.error ?? rates.error ?? contacts.error} />
        <p className="muted">Loading…</p>
      </Page>
    );
  const r = id ? all.data!.find((x) => x.id === id && (x.kind !== 'invoice') === costs) : undefined;
  if (id && !r)
    return (
      <Page title={title}>
        <Empty>{costs ? 'This recurring cost no longer exists.' : 'This recurring invoice no longer exists.'}</Empty>
      </Page>
    );
  if (!costs && !contacts.data.length)
    return (
      <Page title={title}>
        <Empty>
          Add a customer first. <Link to="/customers?new=1">Add a customer</Link>
        </Empty>
      </Page>
    );
  return (
    <Page title={title}>
      <Form
        costs={costs}
        r={r}
        rates={rates.data}
        contacts={contacts.data}
        accounts={costs ? accounts.spend : accounts.income}
        banks={accounts.bank}
      />
    </Page>
  );
}

function Form({
  costs,
  banks,
  r,
  rates,
  contacts,
  accounts,
}: {
  costs: boolean;
  banks: [string, string][];
  r?: any;
  rates: Rate[];
  contacts: { id: string; name: string }[];
  accounts: [string, string][];
}) {
  const nav = useNavigate(),
    org = useOrg(),
    edit = useCanEdit(costs ? 'purchases' : 'sales'),
    x = r?.expense,
    ran = r?.runs > 0;
  const [f, setF] = useState({
    kind: r?.kind ?? (costs ? 'expense' : 'invoice'),
    name: r?.name ?? '',
    contactId: r?.contact_id ?? '',
    frequency: r?.frequency ?? 'monthly',
    startDate: r?.start_date ?? today(),
    endDate: r?.end_date ?? '',
    dueDays: String(r?.due_days ?? 14),
    reference: r?.reference ?? '',
    notes: r?.notes ?? '',
    projectId: r?.project_id ?? '',
    locationId: r?.location_id ?? '',
    payee: x?.payee ?? '',
    total: x?.total ?? '',
    paidFromId: x?.paidFromId ?? '',
    accountId: x?.accountId ?? '',
    taxRateId: x?.taxRateId ?? '',
    description: x?.description ?? '',
    action: r ? (r.auto_email ? 'email' : r.auto_post ? 'post' : 'draft') : 'draft',
  });
  const [lines, setLines] = useState<Line[]>(() => (r ? r.lines.map(editLine) : [blankLine(costs ? [] : accounts, rates)]));
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const expense = f.kind === 'expense',
    noun = f.kind === 'invoice' ? 'invoice' : f.kind === 'bill' ? 'bill' : 'expense';
  const back = () => nav(costs ? '/recurring-costs' : '/recurring', { replace: true });
  const save = useSend(() => {
    const both = {
      kind: f.kind,
      name: f.name,
      frequency: f.frequency,
      startDate: f.startDate,
      endDate: f.endDate || null,
      reference: f.reference,
      projectId: f.projectId || null,
      locationId: f.locationId || null,
    };
    return api(
      r ? 'PUT' : 'POST',
      `/recurring${r ? `/${r.id}` : ''}`,
      expense
        ? {
            ...both,
            payee: f.payee,
            description: f.description,
            paidFromId: f.paidFromId,
            accountId: f.accountId,
            taxRateId: f.taxRateId || null,
            total: f.total.trim(),
          }
        : {
            ...both,
            contactId: f.contactId,
            dueDays: Number(f.dueDays),
            notes: f.notes,
            autoPost: f.action !== 'draft',
            ...(costs ? {} : { autoEmail: f.action === 'email' }),
            lines: sendLines(lines),
          },
    );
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
          {r.is_active ? `Next ${noun} on ${date(r.next_date)}. ` : 'Stopped. '}
          {r.runs === 1 ? `1 ${noun}` : `${r.runs} ${noun}s`} created so far.
        </p>
      )}
      <fieldset disabled={off}>
        {costs && !r && (
          <Select
            label="How do you pay it?"
            value={f.kind}
            set={set('kind')}
            options={[
              ['expense', 'It is paid on the day, such as a standing order'],
              ['bill', 'I get a bill, and pay it later'],
            ]}
          />
        )}
        <div className="grid4">
          <Text label="Name, for your own use" value={f.name} set={set('name')} required />
          {expense ? (
            <Text label="Paid to" value={f.payee} set={set('payee')} required maxLength={160} />
          ) : (
            <Select
              label={costs ? 'Supplier' : 'Customer'}
              value={f.contactId}
              set={set('contactId')}
              options={contacts.map((c) => [c.id, c.name])}
              placeholder="Choose…"
            />
          )}
          {ran ? (
            <Field label="How often">{(i) => <input id={i} disabled value={EVERY.find((e) => e[0] === f.frequency)![1]} />}</Field>
          ) : (
            <Select label="How often" value={f.frequency} set={set('frequency')} options={EVERY} />
          )}
          <Text
            label={costs ? 'First date' : 'First invoice'}
            type="date"
            value={f.startDate}
            set={set('startDate')}
            required
            disabled={ran}
          />
          <Text label="End date (optional)" type="date" value={f.endDate} set={set('endDate')} min={f.startDate} />
          {!expense && (
            <>
              <Text label="Days to pay" type="number" min={0} max={365} value={f.dueDays} set={set('dueDays')} required />
              <Select
                label="On each date"
                value={f.action}
                set={set('action')}
                options={[
                  ['draft', 'Save a draft for me to check'],
                  ['post', 'Post it automatically'],
                  ...(!costs && (org.canEmail || f.action === 'email')
                    ? [['email', 'Post it and email the customer'] as [string, string]]
                    : []),
                ]}
              />
            </>
          )}
          {expense && (
            <>
              <Text
                label="Amount paid, VAT included"
                value={f.total}
                set={set('total')}
                required
                inputMode="decimal"
                pattern="\s*\d+(\.\d{1,2})?\s*"
                title="An amount like 1500.00, without commas"
              />
              <Select label="Paid from" value={f.paidFromId} set={set('paidFromId')} options={banks} placeholder="Choose…" />
              <Select label="What it was for" value={f.accountId} set={set('accountId')} options={accounts} placeholder="Choose…" />
              <Select
                label="VAT in this amount"
                value={f.taxRateId}
                set={set('taxRateId')}
                options={rates.map((t) => [t.id, t.name])}
                placeholder="No VAT"
                required={false}
              />
              <Text label="Description" value={f.description} set={set('description')} maxLength={300} />
            </>
          )}
          <Text label="Reference" value={f.reference} set={set('reference')} maxLength={100} />
          <ProjectSelect value={f.projectId} set={set('projectId')} />
          <BranchSelect value={f.locationId} set={set('locationId')} />
        </div>
        {f.kind === 'bill' && !contacts.length && (
          <p className="notice warn">
            Add a supplier first. <Link to="/suppliers?new=1">Add a supplier</Link>
          </p>
        )}
        {expense ? (
          <p className="muted">
            Each one is recorded as paid on its date. If a payment did not go through, void that expense. If the amount changes each time,
            choose a bill and save it as a draft.
          </p>
        ) : (
          <Lines key={f.kind} lines={lines} setLines={setLines} accounts={accounts} rates={rates} buying={costs}>
            <Field label={costs ? 'Note' : 'Note to customer'}>
              {(i) => <textarea id={i} rows={3} maxLength={1000} value={f.notes} onChange={(e) => set('notes')(e.target.value)} />}
            </Field>
          </Lines>
        )}
      </fieldset>
      {!r && f.startDate < today() && (
        <p className="notice warn">
          {costs
            ? 'The first date is in the past, so one will be created for every date missed since then.'
            : 'The first date is in the past, so an invoice will be created for every date missed since then.'}
        </p>
      )}
      <Problem error={save.error ?? other.error} />
      {edit && (
        <div className="form-actions">
          {r && (
            <button
              type="button"
              disabled={other.isPending}
              onClick={() => window.confirm('Delete this schedule? What it already created stays.') && other.mutate('delete')}
            >
              Delete
            </button>
          )}
          {r?.is_active && (
            <button
              type="button"
              disabled={other.isPending}
              onClick={() => window.confirm('Stop this schedule for good? What it already created stays.') && other.mutate('stop')}
            >
              Stop
            </button>
          )}
          {!off && (
            <button className="primary" disabled={save.isPending}>
              {costs ? 'Save recurring cost' : 'Save recurring invoice'}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
