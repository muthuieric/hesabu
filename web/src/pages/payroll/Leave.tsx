import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog, Empty, Load, Page, Problem, Select, Text, useCanEdit, useOrg, Stack } from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { api, date, today, trim, useGet, useSend } from '../../lib/api';
export const LEAVE: [string, string][] = [
  ['annual', 'Annual leave'],
  ['sick', 'Sick leave'],
  ['maternity', 'Maternity leave'],
  ['paternity', 'Paternity leave'],
  ['compassionate', 'Compassionate leave'],
  ['unpaid', 'Unpaid leave'],
];
/** Weekdays between two dates, as a first guess. People who work Saturdays change it. */
const weekdays = (a: string, b: string) => {
  let n = 0;
  for (
    let d = new Date(`${a}T00:00:00Z`), e = Date.parse(`${b}T00:00:00Z`), i = 0;
    +d <= e && i < 400;
    d.setUTCDate(d.getUTCDate() + 1), i++
  )
    if (d.getUTCDay() % 6) n++;
  return String(n);
};
export function Leave() {
  const edit = useCanEdit('payroll'),
    q = useGet(`/leave?today=${today()}`),
    [adding, setAdding] = useState(false),
    [terms, setTerms] = useState<any>(null),
    drop = useSend((id: string) => api('DELETE', `/leave/${id}`));
  return (
    <Page
      title="Leave"
      actions={
        edit &&
        q.data?.people.length > 0 && (
          <button className="primary" onClick={() => setAdding(true)}>
            Record leave
          </button>
        )
      }
    >
      <Problem error={drop.error} />
      <Load q={q}>
        {(d) =>
          d.people.length === 0 ? (
            <Empty>
              No employees yet. <Link to="/payroll/employees">Add your employees</Link> first.
            </Empty>
          ) : (
            <>
              {d.requests.length > 0 && <Asked rows={d.requests} people={d.people} edit={edit} />}
              <div className="scroll">
                <Stack amount={4}>
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th className="r">Days a year</th>
                      <th className="r">Earned</th>
                      <th className="r">Taken</th>
                      <th className="r">Days left</th>
                      <th className="r">Sick days, last 12 months</th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.people.map((e: any) => (
                      <tr key={e.id}>
                        <td>
                          {e.name}
                          <small>{e.staff_no}</small>
                        </td>
                        <td className="r num">{trim(e.leave_days)}</td>
                        <td className="r num">
                          {trim(e.earned)}
                          {Number(e.leave_opening) !== 0 && <small>and {trim(e.leave_opening)} from before</small>}
                        </td>
                        <td className="r num">{trim(e.taken)}</td>
                        <td className={`r num${e.balance.startsWith('-') ? ' neg' : ''}`}>
                          <b>{trim(e.balance)}</b>
                        </td>
                        <td className="r num">{trim(e.sick)}</td>
                        <td className="r">
                          {edit && (
                            <button className="quiet" onClick={() => setTerms(e)}>
                              Change
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Stack>
              </div>
              <p className="muted after">
                The law gives at least 21 working days a year, which is 1.75 for each full month worked. Unpaid leave does not change pay by
                itself. Reduce it on the payslip.
              </p>
              {d.entries.length > 0 && (
                <section className="after">
                  <h2>Recorded</h2>
                  <Rows
                    rows={d.entries as any[]}
                    find="Employee or note"
                    words={(l) => [l.name, l.note]}
                    columns={{ name: (l) => l.name, kind: (l) => l.kind, starts: (l) => l.starts, days: (l) => l.days }}
                    numbers={['days']}
                    sort="starts"
                    day={(l) => l.starts}
                    choices={[{ k: 'kind', label: 'Kind', all: 'All', options: LEAVE, test: (l, v) => l.kind === v }]}
                  >
                    {(rows, list) => (
                      <div className="scroll">
                        <Stack amount={3}>
                          <thead>
                            <tr>
                              <Th list={list} k="name">
                                Employee
                              </Th>
                              <Th list={list} k="kind">
                                Kind
                              </Th>
                              <Th list={list} k="starts" date>
                                Dates
                              </Th>
                              <Th list={list} k="days" right>
                                Days
                              </Th>
                              <th>
                                <span className="sr">Actions</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((l: any) => (
                              <tr key={l.id}>
                                <td>{l.name}</td>
                                <td>
                                  {LEAVE.find((x) => x[0] === l.kind)![1]}
                                  {l.note && <small>{l.note}</small>}
                                </td>
                                <td>
                                  {date(l.starts)}
                                  {l.ends !== l.starts && ` to ${date(l.ends)}`}
                                </td>
                                <td className="r num">{trim(l.days)}</td>
                                <td className="r">
                                  {edit && (
                                    <button
                                      className="quiet"
                                      onClick={() => window.confirm(`Remove this leave for ${l.name}?`) && drop.mutate(l.id)}
                                    >
                                      Remove
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </Stack>
                      </div>
                    )}
                  </Rows>
                </section>
              )}
              {adding && <AddLeave people={d.people} onClose={() => setAdding(false)} />}
              {terms && <Terms e={terms} onClose={() => setTerms(null)} />}
            </>
          )
        }
      </Load>
    </Page>
  );
}
const blank = () => ({ employeeId: '', kind: 'annual', starts: today(), ends: today(), days: weekdays(today(), today()), note: '' });
/** The same form for leave that is recorded and leave that is asked for. Changing the dates counts the days again. */
function useLeave() {
  const [f, setF] = useState(blank),
    set = (k: keyof typeof f) => (v: string) =>
      setF((x) => {
        const n = { ...x, [k]: v };
        if (k !== 'starts' && k !== 'ends') return n;
        const ends = n.ends < n.starts ? n.starts : n.ends;
        return { ...n, ends, days: weekdays(n.starts, ends) };
      });
  const fields = (
    <>
      <Select label="Kind" value={f.kind} set={set('kind')} options={LEAVE} />
      <Text label="First day" type="date" value={f.starts} set={set('starts')} required />
      <Text label="Last day" type="date" value={f.ends} set={set('ends')} min={f.starts} required />
      <Text
        label="Days used"
        value={f.days}
        set={set('days')}
        required
        inputMode="decimal"
        pattern="\s*\d{1,3}(\.[05])?\s*"
        title="Days like 5 or 2.5"
        hint="Weekends are left out. Take public holidays off yourself."
      />
      <Text label="Note" value={f.note} set={set('note')} maxLength={200} />
    </>
  );
  return { f, set, fields };
}
/** Someone asking for their own leave. */
export function AskLeave({ left, onClose }: { left: string; onClose: () => void }) {
  const { f, fields } = useLeave(),
    { employeeId, ...ask } = f,
    send = useSend(() => api('POST', '/mine/leave', { ...ask, days: f.days.trim() }), onClose);
  return (
    <Dialog title="Ask for leave" onClose={onClose}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">{fields}</div>
        {f.kind === 'annual' && Number(f.days) > Number(left) && <p className="notice warn">You have {trim(left)} days left.</p>}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Send request
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function AddLeave({ people, onClose }: { people: any[]; onClose: () => void }) {
  const { f, set, fields } = useLeave(),
    send = useSend(() => api('POST', '/leave', { ...f, days: f.days.trim() }), onClose),
    p = people.find((x) => x.id === f.employeeId),
    over = p && f.kind === 'annual' && Number(f.days) > Number(p.balance);
  return (
    <Dialog title="Record leave" onClose={onClose}>
      <form
        onSubmit={(e: FormEvent) => {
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
            options={people.map((x) => [x.id, x.name])}
          />
          {fields}
        </div>
        {over && (
          <p className="notice warn">
            {p.name} has {trim(p.balance)} days left.
          </p>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Record leave
          </button>
        </div>
      </form>
    </Dialog>
  );
}
/** Leave people asked for. Approving records it, so it comes off their days. */
function Asked({ rows, people, edit }: { rows: any[]; people: any[]; edit: boolean }) {
  const [no, setNo] = useState<any>(null),
    [why, setWhy] = useState(''),
    owner = useOrg().role === 'owner',
    yes = useSend((id: string) => api('POST', `/leave/requests/${id}/approve`, { note: '' })),
    decline = useSend(
      () => api('POST', `/leave/requests/${no.id}/decline`, { note: why }),
      () => setNo(null),
    );
  return (
    <section className="asked">
      <h2>Waiting for an answer</h2>
      <Problem error={yes.error} />
      <ul className="log">
        {rows.map((r) => {
          const left = people.find((p) => p.id === r.employee_id)?.balance;
          return (
            <li key={r.id} className="split">
              <span>
                <b>{r.name}</b>, {LEAVE.find((x) => x[0] === r.kind)![1].toLowerCase()}, {trim(r.days)} {r.days === '1.0' ? 'day' : 'days'}
                <small>
                  {date(r.starts)}
                  {r.ends !== r.starts && ` to ${date(r.ends)}`}
                  {r.kind === 'annual' && left && `. ${trim(left)} days left before this`}
                </small>
                {r.note && <small>“{r.note}”</small>}
              </span>
              {edit && (!r.mine || owner) && (
                <span className="nowrap">
                  <button
                    onClick={() => {
                      setWhy('');
                      setNo(r);
                    }}
                  >
                    Decline
                  </button>{' '}
                  <button className="primary" disabled={yes.isPending} onClick={() => yes.mutate(r.id)}>
                    Approve
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {no && (
        <Dialog title={`Decline leave for ${no.name}`} onClose={() => setNo(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              decline.mutate(undefined);
            }}
          >
            <Text label="Why (optional)" value={why} set={setWhy} maxLength={200} hint="They see this with your answer." />
            <Problem error={decline.error} />
            <div className="form-actions">
              <button className="danger" disabled={decline.isPending}>
                Decline
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
function Terms({ e, onClose }: { e: any; onClose: () => void }) {
  const [days, setDays] = useState(trim(e.leave_days)),
    [from, setFrom] = useState<string>(e.leave_from),
    [opening, setOpening] = useState(trim(e.leave_opening)),
    send = useSend(() => api('PUT', `/leave/terms/${e.id}`, { days: days.trim(), from, opening: opening.trim() }), onClose);
  return (
    <Dialog title={`Leave for ${e.name}`} onClose={onClose}>
      <form
        onSubmit={(x) => {
          x.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Working days a year" value={days} set={setDays} required inputMode="decimal" />
        <div className="grid2">
          <Text label="Count from" type="date" value={from} set={setFrom} min={e.start_date} required />
          <Text label="Days already owed on that date" value={opening} set={setOpening} required />
        </div>
        <p className="muted">If leave was kept elsewhere until now, enter today's date and the days still owed.</p>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
