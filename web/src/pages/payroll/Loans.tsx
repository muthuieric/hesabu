import { useState } from 'react';
import { arrange, Filters, NoMatch, Th, useList } from '../../components/list';
import {
  Badge,
  Dialog,
  Empty,
  Load,
  RowMenu,
  Money,
  Page,
  Pager,
  Problem,
  Select,
  Text,
  useAccounts,
  useCanEdit,
  VoidDialog,
  Stack,
} from '../../components/ui';
import { api, Decimal, isNumber, today, useGet, useSend } from '../../lib/api';

const KINDS: [string, string][] = [
  ['advance', 'Salary advance'],
  ['loan', 'Loan from the business'],
  ['helb', 'HELB'],
  ['sacco', 'SACCO'],
  ['other', 'Something else'],
];
const AMOUNT = { inputMode: 'decimal', pattern: '\\s*\\d+(\\.\\d{1,2})?\\s*', title: 'An amount like 1500.00, without commas' };
const ours = (k: string) => k === 'advance' || k === 'loan';
const month = (d: string) => new Date(`${d.slice(0, 7)}-15`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });

/** What staff owe, and what is taken from pay for others. Each one goes onto payslips by itself. */
export function Loans() {
  const q = useGet<any[]>('/payroll/loans'),
    edit = useCanEdit('payroll'),
    list = useList('who', 'asc'),
    [open, setOpen] = useState<{ what: 'new' | 'edit' | 'repay' | 'cancel'; l?: any } | null>(null),
    close = () => setOpen(null);
  return (
    <Page
      title="Loans and deductions"
      actions={
        edit && (
          <button className="primary" onClick={() => setOpen({ what: 'new' })}>
            New loan or deduction
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) => {
          if (!rows.length)
            return (
              <Empty>
                Nothing here yet. Add a salary advance, a staff loan, HELB or a SACCO, and it comes off pay every month until it is
                finished.
              </Empty>
            );
          const a = arrange(
            rows,
            list,
            (l) => [l.employee, l.staff_no, l.name, l.reference],
            { who: (l) => l.employee, what: (l) => l.name, monthly: (l) => l.monthly, left: (l) => l.balance },
            ['monthly', 'left'],
          );
          return (
            <>
              <Filters list={list} find="Employee, number or name" />
              {a.total === 0 ? (
                <NoMatch list={list} />
              ) : (
                <div className="scroll">
                  <Stack amount={3}>
                    <thead>
                      <tr>
                        <Th list={list} k="who">
                          Employee
                        </Th>
                        <Th list={list} k="what">
                          For
                        </Th>
                        <Th list={list} k="monthly" right>
                          A month
                        </Th>
                        <Th list={list} k="left" right>
                          Left to pay
                        </Th>
                        <th>Status</th>
                        <th>
                          <span className="sr">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.rows.map((l) => {
                        const done = l.balance !== null && !/[1-9]/.test(l.balance);
                        return (
                          <tr key={l.id}>
                            <td>
                              {l.employee}
                              <small>{l.staff_no}</small>
                            </td>
                            <td>
                              {l.name}
                              <small>
                                {KINDS.find((k) => k[0] === l.kind)![1]}
                                {l.reference && `, ${l.reference}`}
                              </small>
                            </td>
                            <td className="r">
                              <Money v={l.monthly} />
                            </td>
                            <td className="r">
                              {l.balance === null ? <span className="muted">Until you stop it</span> : <Money v={l.balance} />}
                            </td>
                            <td>
                              <Badge
                                s={
                                  done
                                    ? ['Finished', 'good']
                                    : !l.is_active
                                      ? ['Stopped', 'plain']
                                      : l.starts > today()
                                        ? [`From ${month(l.starts)}`, 'plain']
                                        : ['Running', 'warn']
                                }
                              />
                            </td>
                            <td className="r nowrap">
                              {edit && !done && (
                                <RowMenu name={`${l.employee}, ${l.name}`}>
                                  <button onClick={() => setOpen({ what: 'edit', l })}>Change or stop</button>
                                  {ours(l.kind) && <button onClick={() => setOpen({ what: 'repay', l })}>Record a repayment</button>}
                                  <button className="late" onClick={() => setOpen({ what: 'cancel', l })}>
                                    Remove, it was a mistake
                                  </button>
                                </RowMenu>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </Stack>
                </div>
              )}
              <Pager {...a} />
            </>
          );
        }}
      </Load>
      {open?.what === 'new' && <New onClose={close} />}
      {open?.what === 'edit' && <Change l={open.l} onClose={close} />}
      {open?.what === 'repay' && <Repay l={open.l} onClose={close} />}
      {open?.what === 'cancel' && (
        <VoidDialog
          verb="Remove"
          what={open.l.name}
          path={`/payroll/loans/${open.l.id}/cancel`}
          explain="This only works before anything was paid back. If money was given, the entry in the books is reversed on the date below."
          onClose={close}
        />
      )}
    </Page>
  );
}
function New({ onClose }: { onClose: () => void }) {
  const people = (useGet<any[]>('/payroll/employees').data ?? []).filter((e) => !e.end_date || e.end_date >= today()),
    { bank, all } = useAccounts();
  const [f, setF] = useState({
      employeeId: '',
      kind: 'advance',
      name: 'Salary advance',
      reference: '',
      total: '',
      monthly: '',
      starts: today().slice(0, 7),
      date: today(),
      paidFromId: '',
    }),
    set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const mine = ours(f.kind),
    opening = all
      .filter((a) => a.type === 'equity' && !a.system_key && a.is_active)
      .map((a) => [a.id, `${a.code} ${a.name}`] as [string, string]),
    months =
      isNumber(f.total) && isNumber(f.monthly) && Number(f.monthly) > 0
        ? new Decimal(f.total.trim()).div(f.monthly.trim()).ceil().toNumber()
        : 0;
  const send = useSend(
    () =>
      api('POST', '/payroll/loans', {
        ...f,
        total: f.total.trim() || null,
        monthly: f.monthly.trim(),
        date: mine ? f.date : null,
        paidFromId: mine ? f.paidFromId : null,
      }),
    onClose,
  );
  return (
    <Dialog title="New loan or deduction" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Select
            label="Employee"
            value={f.employeeId}
            set={set('employeeId')}
            placeholder="Choose…"
            options={people.map((e) => [e.id, `${e.staff_no} ${e.name}`])}
          />
          <Select
            label="What it is"
            value={f.kind}
            set={(kind) =>
              setF((x) => ({
                ...x,
                kind,
                name: kind === 'other' ? '' : { advance: 'Salary advance', loan: 'Staff loan', helb: 'HELB loan', sacco: 'SACCO' }[kind]!,
              }))
            }
            options={KINDS}
          />
          <Text label="Name on payslip" value={f.name} set={set('name')} required />
          <Text
            label={f.kind === 'helb' ? 'Loan number' : f.kind === 'sacco' ? 'Member number' : 'Reference'}
            value={f.reference}
            set={set('reference')}
          />
          <Text
            label={mine ? 'Amount given' : 'Total to pay'}
            value={f.total}
            set={set('total')}
            required={mine}
            hint={mine ? undefined : 'Leave empty if it has no end, such as SACCO savings.'}
            {...AMOUNT}
          />
          <Text
            label="Take each month"
            value={f.monthly}
            set={set('monthly')}
            required
            hint={months ? `Finished after ${months} ${months === 1 ? 'payday' : 'paydays'}.` : undefined}
            {...AMOUNT}
          />
          <Text label="First payday it comes off" type="month" value={f.starts} set={set('starts')} required />
          {mine && <Text label="Date given" type="date" value={f.date} set={set('date')} required />}
          {mine && (
            <Select label="Paid from" value={f.paidFromId} set={set('paidFromId')} placeholder="Choose…" options={[...bank, ...opening]} />
          )}
        </div>
        {mine && <p className="muted">For one you gave before using Hesabu, enter what is still owed and choose Opening Balances.</p>}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Add
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Change({ l, onClose }: { l: any; onClose: () => void }) {
  const [name, setName] = useState<string>(l.name),
    [reference, setRef] = useState<string>(l.reference ?? ''),
    [monthly, setMonthly] = useState<string>(l.monthly),
    [on, setOn] = useState<boolean>(l.is_active);
  const send = useSend(() => api('PUT', `/payroll/loans/${l.id}`, { name, reference, monthly: monthly.trim(), isActive: on }), onClose);
  return (
    <Dialog title={`${l.name}, ${l.employee}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Name on payslip" value={name} set={setName} required />
        <div className="grid2">
          <Text label="Reference" value={reference} set={setRef} />
          <Text label="Take each month" value={monthly} set={setMonthly} required {...AMOUNT} />
        </div>
        <label className="check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Take it from pay every month
        </label>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save changes
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Repay({ l, onClose }: { l: any; onClose: () => void }) {
  const { bank, all } = useAccounts(),
    costs = all
      .filter((a) => a.type === 'expense' && a.is_active && !a.system_key)
      .map((a) => [a.id, `Write off to ${a.name}`] as [string, string]);
  const [amount, setAmount] = useState<string>(l.balance),
    [on, setOn] = useState(today()),
    [account, setAccount] = useState('');
  const send = useSend(() => api('POST', `/payroll/loans/${l.id}/repay`, { date: on, amount: amount.trim(), accountId: account }), onClose);
  return (
    <Dialog title={`Repayment by ${l.employee}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>For money paid back outside payroll. {l.balance} is left.</p>
        <div className="grid2">
          <Text label="Amount" value={amount} set={setAmount} required {...AMOUNT} />
          <Text label="Date" type="date" value={on} set={setOn} required />
        </div>
        <Select label="Where it went" value={account} set={setAccount} placeholder="Choose…" options={[...bank, ...costs]} />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Record repayment
          </button>
        </div>
      </form>
    </Dialog>
  );
}
