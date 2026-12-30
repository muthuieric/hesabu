import { useState } from 'react';
import { Link } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  Dialog,
  Empty,
  Load,
  Money,
  Page,
  Pager,
  Problem,
  Field,
  Select,
  Text,
  useCanEdit,
  useCanSee,
  Stack,
} from '../../components/ui';
import { api, date, monthRange, today, trim, useGet, useSend } from '../../lib/api';

export function Projects() {
  const [from, setFrom] = useState(monthRange(-11).from),
    [to, setTo] = useState(today()),
    edit = useCanEdit('accounting', 'sales', 'purchases'),
    list = useList('name', 'asc', ['state']),
    [open, setOpen] = useState<any>(null);
  const q = useGet<any[]>(`/projects?${from ? `from=${from}&` : ''}${to ? `to=${to}` : ''}`, true);
  return (
    <Page
      title="Projects"
      actions={
        edit && (
          <button className="primary" onClick={() => setOpen({})}>
            New project
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>No projects yet. Create one, then choose it on invoices, bills and expenses to see what each job really earns.</Empty>
          ) : (
            (() => {
              const state = list.get('state'),
                a = arrange(
                  rows.filter((p) => !state || (state === 'open' ? p.is_active : p.status === state)),
                  list,
                  (p) => [p.name, p.contact],
                  {
                    name: (p) => p.name,
                    contact: (p) => p.contact,
                    state: (p) => RANK[p.status],
                    due: (p) => p.due_on,
                    income: (p) => p.income,
                    costs: (p) => p.costs,
                    profit: (p) => p.profit,
                  },
                  ['income', 'costs', 'profit', 'state'],
                );
              return (
                <>
                  <Filters list={list} find="Project or customer">
                    <Pick
                      list={list}
                      k="state"
                      label="Show"
                      all="All"
                      options={[['open', 'Not finished'], ...Object.entries(STATE).map(([k, v]) => [k, v[0]] as [string, string])]}
                    />
                    <Text label="From" type="date" value={from} set={setFrom} />
                    <Text label="To" type="date" value={to} set={setTo} />
                  </Filters>
                  {a.total === 0 ? (
                    <NoMatch list={list} />
                  ) : (
                    <div className="scroll">
                      <Stack amount={6}>
                        <thead>
                          <tr>
                            <Th list={list} k="name">
                              Project
                            </Th>
                            <Th list={list} k="contact">
                              Customer
                            </Th>
                            <Th list={list} k="state">
                              Status
                            </Th>
                            <Th list={list} k="due" date>
                              Due
                            </Th>
                            <Th list={list} k="income" right>
                              Income
                            </Th>
                            <Th list={list} k="costs" right>
                              Costs
                            </Th>
                            <Th list={list} k="profit" right>
                              Profit
                            </Th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((p) => (
                            <tr key={p.id}>
                              <td>
                                <Link to={`/projects/${p.id}`}>{p.name}</Link>{' '}
                                {p.priority === 'high' && p.is_active && <Badge s={['High priority', 'warn']} />}
                              </td>
                              <td>{p.contact}</td>
                              <td>
                                <Badge s={STATE[p.status]} />
                              </td>
                              <td className={`nowrap${p.is_active && p.due_on && p.due_on < today() ? ' late' : ''}`}>
                                {p.due_on && date(p.due_on)}
                              </td>
                              <td className="r">
                                <Money v={p.income} />
                              </td>
                              <td className="r">
                                <Money v={p.costs} />
                              </td>
                              <td className="r">
                                <b>
                                  <Money v={p.profit} />
                                </b>
                              </td>
                              <td className="r">
                                {edit && (
                                  <button className="quiet" onClick={() => setOpen(p)}>
                                    Edit
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Stack>
                    </div>
                  )}
                  <Pager {...a} />
                  <p className="muted after">Wages from payroll are not split between projects.</p>
                </>
              );
            })()
          )
        }
      </Load>
      {open && <EditProject p={open.id ? open : undefined} onClose={() => setOpen(null)} />}
    </Page>
  );
}
/** The words and colours for where a project stands. */
export const STATE: Record<string, [string, string]> = {
  planned: ['Planned', 'plain'],
  active: ['Active', 'good'],
  on_hold: ['On hold', 'warn'],
  done: ['Finished', 'plain'],
};
const RANK: Record<string, number> = { active: 0, planned: 1, on_hold: 2, done: 3 };
const AMOUNT = { inputMode: 'decimal' as const, pattern: '\\s*\\d+(\\.\\d{1,2})?\\s*', title: 'An amount like 45000, without commas' };
export function EditProject({ p, onClose }: { p?: any; onClose: () => void }) {
  const contacts = useGet<any[]>('/contacts?kind=customer'),
    seesMoney = useCanSee('reports') || !p,
    [f, setF] = useState({
      name: p?.name ?? '',
      contactId: p?.contact_id ?? '',
      status: p?.status ?? 'active',
      priority: p?.priority ?? 'normal',
      dueOn: p?.due_on ?? '',
      budget: p?.budget ? trim(p.budget) : '',
      hoursPlanned: p?.hours_planned ? trim(p.hours_planned) : '',
      hourlyRate: p?.hourly_rate ? trim(p.hourly_rate) : '',
      about: p?.about ?? '',
    }),
    set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const send = useSend(
    () =>
      api(p ? 'PUT' : 'POST', `/projects${p ? `/${p.id}` : ''}`, {
        ...f,
        contactId: f.contactId || null,
        dueOn: f.dueOn || null,
        budget: f.budget.trim() || null,
        hoursPlanned: f.hoursPlanned.trim() || null,
        hourlyRate: f.hourlyRate.trim() || null,
      }),
    onClose,
  );
  return (
    <Dialog title={p ? 'Edit project' : 'New project'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={f.name} set={set('name')} required maxLength={120} />
          <Select
            label="Customer"
            value={f.contactId}
            set={set('contactId')}
            required={false}
            placeholder="None"
            options={(contacts.data ?? []).map((c) => [c.id, c.name])}
          />
          <Select label="Status" value={f.status} set={set('status')} options={Object.entries(STATE).map(([k, v]) => [k, v[0]])} />
          <Select
            label="Priority"
            value={f.priority}
            set={set('priority')}
            options={[
              ['low', 'Low'],
              ['normal', 'Normal'],
              ['high', 'High'],
            ]}
          />
          <Text label="Due (optional)" type="date" value={f.dueOn} set={set('dueOn')} />
          {seesMoney && <Text label="Budget for costs (optional)" value={f.budget} set={set('budget')} {...AMOUNT} />}
          <Text label="Hours planned (optional)" value={f.hoursPlanned} set={set('hoursPlanned')} {...AMOUNT} title="Hours like 40" />
          <Text
            label="Price of an hour (optional)"
            value={f.hourlyRate}
            set={set('hourlyRate')}
            {...AMOUNT}
            hint="Used when you bill hours."
          />
        </div>
        <Field label="About (optional)">
          {(i) => <textarea id={i} rows={2} maxLength={1000} value={f.about} onChange={(e) => set('about')(e.target.value)} />}
        </Field>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save project
          </button>
        </div>
      </form>
    </Dialog>
  );
}
