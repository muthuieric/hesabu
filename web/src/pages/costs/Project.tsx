import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Badge, Dialog, Load, Money, Page, Problem, Select, Text, useAccounts, useCanEdit, useCanSee } from '../../components/ui';
import { addDays, api, clock, date, Decimal, money, today, trim, useGet, useSend } from '../../lib/api';
import { DocumentTable } from '../sales/Contact';
import { EntryDialog, Hours } from './Hours';
import { EditProject, STATE } from './Projects';

/** One job: how it stands against its plan, the hours on it, and what has not been billed yet. */
export function Project() {
  const { id } = useParams(),
    q = useGet(`/projects/${id}`),
    p = q.data,
    edit = useCanEdit('accounting', 'sales', 'purchases'),
    sells = useCanEdit('sales'),
    [open, setOpen] = useState<'' | 'edit' | 'time' | 'bill'>('');
  const waiting = p ? p.time.length + p.expenses.length : 0;
  return (
    <Page
      title={p?.name ?? 'Project'}
      actions={
        p && (
          <>
            {edit && <button onClick={() => setOpen('edit')}>Edit</button>}
            {p.is_active && <button onClick={() => setOpen('time')}>Log hours</button>}
            {sells && waiting > 0 && p.is_active && (
              <button className="primary" onClick={() => setOpen('bill')}>
                Bill the customer
              </button>
            )}
          </>
        )
      }
    >
      <Load q={q}>{(d) => <Body p={d} />}</Load>
      {open === 'edit' && <EditProject p={p} onClose={() => setOpen('')} />}
      {open === 'time' && <EntryDialog project={id} onClose={() => setOpen('')} />}
      {open === 'bill' && <BillDialog p={p} onClose={() => setOpen('')} />}
    </Page>
  );
}
function Body({ p }: { p: any }) {
  const seesReports = useCanSee('reports'),
    used = p.budget && p.costs !== null && Number(p.budget) > 0 ? Number(new Decimal(p.costs).div(p.budget).times(100).toFixed(0)) : null,
    planned = p.hours_planned ? Number(p.hours_planned) * 60 : 0,
    late = p.is_active && p.due_on && p.due_on < today();
  return (
    <>
      <p className="project-line">
        <Badge s={STATE[p.status]} />
        {p.priority === 'high' && p.is_active && <Badge s={['High priority', 'warn']} />}
        {p.contact && <Link to={`/customers/${p.contact_id}`}>{p.contact}</Link>}
        {p.due_on && (
          <span className={late ? 'late' : ''}>
            {late ? 'Was due' : 'Due'} {date(p.due_on)}
          </span>
        )}
      </p>
      {p.about && <p className="notes">{p.about}</p>}
      <dl className="tiles">
        {p.income !== null && (
          <>
            <div>
              <dt>Income</dt>
              <dd>
                <Money v={p.income} />
              </dd>
            </div>
            <div>
              <dt>Costs</dt>
              <dd>
                <Money v={p.costs} />
              </dd>
              {used !== null && (
                <dd className={used > 100 ? 'late' : 'muted'}>
                  {used}% of {money(p.budget)}
                </dd>
              )}
            </div>
            <div>
              <dt>Profit</dt>
              <dd>
                <Money v={p.profit} />
              </dd>
            </div>
          </>
        )}
        <div>
          <dt>Hours</dt>
          <dd className="num">{clock(p.minutes)}</dd>
          <dd className={planned && p.minutes > planned ? 'late' : 'muted'}>
            {planned > 0 ? `of ${trim(p.hours_planned)} planned` : p.minutes_unbilled > 0 ? `${clock(p.minutes_unbilled)} not billed` : ''}
          </dd>
        </div>
      </dl>
      {seesReports && (
        <p>
          <Link to={`/reports?r=profit-and-loss&project=${p.id}`}>See the profit report</Link>
        </p>
      )}
      <section className="after">
        <h2>Hours</h2>
        <Hours project={p.id} />
      </section>
      {p.expenses.length > 0 && (
        <section className="after">
          <h2>Expenses not billed yet</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Paid to</th>
                  <th>What for</th>
                  <th className="r">Before VAT</th>
                </tr>
              </thead>
              <tbody>
                {p.expenses.map((e: any) => (
                  <tr key={e.id}>
                    <td className="nowrap">{date(e.expense_date)}</td>
                    <td>{e.payee}</td>
                    <td>{e.description}</td>
                    <td className="r">
                      <Money v={e.net} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {p.invoices.length > 0 && (
        <section className="after">
          <h2>Invoices and quotes</h2>
          <DocumentTable rows={p.invoices} />
        </section>
      )}
    </>
  );
}
const flip = (s: Set<string>, id: string) => {
  const n = new Set(s);
  if (!n.delete(id)) n.add(id);
  return n;
};
/** Puts hours and expenses on a draft invoice, which can still be changed before it is posted. */
function BillDialog({ p, onClose }: { p: any; onClose: () => void }) {
  const nav = useNavigate(),
    accounts = useAccounts(),
    rates = useGet<any[]>('/tax-rates'),
    [time, setTime] = useState(() => new Set<string>(p.time.map((t: any) => t.id))),
    [spent, setSpent] = useState(() => new Set<string>()),
    [rate, setRate] = useState(p.hourly_rate ? trim(p.hourly_rate) : ''),
    [each, setEach] = useState('one'),
    [account, setAccount] = useState(''),
    [vat, setVat] = useState(''),
    [on, setOn] = useState(today()),
    [due, setDue] = useState(addDays(today(), 30));
  const income = account || accounts.income[0]?.[0] || '',
    minutes = p.time.filter((t: any) => time.has(t.id)).reduce((a: number, t: any) => a + t.minutes, 0),
    ok = /^\d+(\.\d{1,2})?$/.test(rate.trim());
  const total = p.expenses
    .filter((e: any) => spent.has(e.id))
    .reduce((a: Decimal, e: any) => a.plus(e.net), new Decimal(minutes).div(60).times(ok ? rate.trim() : 0));
  const send = useSend(
    () =>
      api('POST', `/projects/${p.id}/bill`, {
        timeIds: [...time],
        expenseIds: [...spent],
        rate: time.size ? rate.trim() : null,
        each: each === 'each',
        accountId: income,
        taxRateId: vat || null,
        date: on,
        dueDate: due,
      }),
    (r) => nav(`/invoices/${r.id}`),
  );
  return (
    <Dialog title="Bill the customer" onClose={onClose}>
      {!p.contact_id ? (
        <p>This project has no customer. Edit the project and choose one first.</p>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          {p.time.length > 0 && (
            <fieldset className="pick-list">
              <legend>Hours</legend>
              {p.time.map((t: any) => (
                <label key={t.id} className="check">
                  <input type="checkbox" checked={time.has(t.id)} onChange={() => setTime(flip(time, t.id))} />
                  <span>
                    {t.note ?? 'No description'}
                    <small>
                      {t.person}, {date(t.worked_on)}
                    </small>
                  </span>
                  <b className="num">{clock(t.minutes)}</b>
                </label>
              ))}
            </fieldset>
          )}
          {p.expenses.length > 0 && (
            <fieldset className="pick-list">
              <legend>Expenses to pass on</legend>
              {p.expenses.map((e: any) => (
                <label key={e.id} className="check">
                  <input type="checkbox" checked={spent.has(e.id)} onChange={() => setSpent(flip(spent, e.id))} />
                  <span>
                    {e.description ?? e.payee}
                    <small>{date(e.expense_date)}</small>
                  </span>
                  <b className="num">{money(e.net)}</b>
                </label>
              ))}
            </fieldset>
          )}
          <div className="grid2">
            {time.size > 0 && (
              <>
                <Text
                  label="Price of an hour"
                  value={rate}
                  set={setRate}
                  required
                  inputMode="decimal"
                  pattern="\s*\d+(\.\d{1,2})?\s*"
                  title="An amount like 2500, without commas"
                />
                <Select
                  label="Show the hours as"
                  value={each}
                  set={setEach}
                  options={[
                    ['one', 'One line'],
                    ['each', 'A line for each piece of work'],
                  ]}
                />
              </>
            )}
            <Select label="Income account" value={income} set={setAccount} options={accounts.income} />
            <Select
              label="VAT"
              value={vat}
              set={setVat}
              required={false}
              placeholder="No VAT"
              options={(rates.data ?? []).filter((r) => r.is_active !== false).map((r) => [r.id, r.name])}
            />
            <Text label="Invoice date" type="date" value={on} set={setOn} required />
            <Text label="Due" type="date" value={due} set={setDue} min={on} required />
          </div>
          <p>
            <b className="num">{money(total.toFixed(2))}</b> before VAT. This makes a draft invoice, which you can change before posting.
          </p>
          <Problem error={send.error} />
          <div className="form-actions">
            <button className="primary" disabled={send.isPending || !income || time.size + spent.size === 0}>
              Make draft invoice
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
