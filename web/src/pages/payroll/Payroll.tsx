import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  Dialog,
  Empty,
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
  useCanSee,
  useOrg,
  VoidDialog,
  Stack,
} from '../../components/ui';
import { api, download, today, useGet, useSend, forget } from '../../lib/api';
import { clean, Item, Items } from './PayItems';
import { PayrollFiles } from './PayrollFiles';

const month = (p: string) => new Date(`${p.slice(0, 7)}-02`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
const STATUS: Record<string, [string, string]> = { draft: ['Draft', 'plain'], posted: ['Posted', 'good'], void: ['Void', 'plain'] };

export function Payroll() {
  const edit = useCanEdit('payroll'),
    q = useGet<any[]>('/payroll/runs'),
    list = useList('period', 'desc', ['status', 'year']),
    [adding, setAdding] = useState(false);
  return (
    <Page
      title="Payroll"
      actions={
        edit && (
          <button className="primary" onClick={() => setAdding(true)}>
            Run payroll
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>
              No payroll yet. <Link to="/payroll/employees">Add your employees</Link>, then run the month.
            </Empty>
          ) : (
            (() => {
              const a = arrange(
                rows.filter(
                  (r) =>
                    (!list.get('status') || r.status === list.get('status')) &&
                    (!list.get('year') || r.period.startsWith(list.get('year'))),
                ),
                list,
                (r) => [month(r.period)],
                {
                  period: (r) => r.period,
                  people: (r) => r.people,
                  gross: (r) => r.gross,
                  paye: (r) => r.paye,
                  net: (r) => r.net,
                  cost: (r) => r.cost,
                },
                ['people', 'gross', 'paye', 'net', 'cost'],
              );
              return (
                <>
                  <Filters list={list} find="Month, such as March">
                    <Pick
                      list={list}
                      k="year"
                      label="Year"
                      all="All"
                      options={[...new Set(rows.map((r) => r.period.slice(0, 4) as string))].map((y) => [y, y])}
                    />
                    <Pick list={list} k="status" label="Status" all="All" options={Object.entries(STATUS).map(([k, v]) => [k, v[0]])} />
                  </Filters>
                  {a.total === 0 ? (
                    <NoMatch list={list} />
                  ) : (
                    <div className="scroll">
                      <Stack amount={5}>
                        <thead>
                          <tr>
                            <Th list={list} k="period" date>
                              Month
                            </Th>
                            <th>Status</th>
                            <Th list={list} k="people" right>
                              People
                            </Th>
                            <Th list={list} k="gross" right>
                              Gross pay
                            </Th>
                            <Th list={list} k="paye" right>
                              PAYE
                            </Th>
                            <Th list={list} k="net" right>
                              Net pay
                            </Th>
                            <Th list={list} k="cost" right>
                              Total cost to you
                            </Th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((r) => (
                            <tr key={r.id}>
                              <td>
                                <Link to={`/payroll/${r.id}`}>{month(r.period)}</Link>
                              </td>
                              <td>
                                <Badge s={STATUS[r.status]} />
                              </td>
                              <td className="r num">{r.people}</td>
                              <td className="r">
                                <Money v={r.gross} />
                              </td>
                              <td className="r">
                                <Money v={r.paye} />
                              </td>
                              <td className="r">
                                <Money v={r.net} />
                              </td>
                              <td className="r">
                                <Money v={r.cost} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Stack>
                    </div>
                  )}
                  <Pager {...a} />
                </>
              );
            })()
          )
        }
      </Load>
      {adding && <NewRun onClose={() => setAdding(false)} />}
    </Page>
  );
}
function NewRun({ onClose }: { onClose: () => void }) {
  const nav = useNavigate(),
    { all } = useAccounts();
  const wages = all.filter((a) => a.type === 'expense' && a.is_active && !a.system_key);
  const [period, setPeriod] = useState(today().slice(0, 7)),
    [picked, setPicked] = useState('');
  const account = picked || (wages.find((a) => /salar|wage/i.test(a.name)) ?? wages[0])?.id || '';
  const send = useSend(
    () => api('POST', '/payroll/runs', { period, wageAccountId: account }),
    (r) => nav(`/payroll/${r.id}`),
  );
  return (
    <Dialog title="Run payroll" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>This prepares a draft for everyone employed that month. Nothing is posted until you check it.</p>
        <div className="grid2">
          <Text label="Month" type="month" value={period} set={setPeriod} required />
          <Select label="Record pay under" value={account} set={setPicked} options={wages.map((a) => [a.id, `${a.code} ${a.name}`])} />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Prepare draft
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function PayrollRun() {
  const { id } = useParams(),
    nav = useNavigate(),
    org = useOrg(),
    q = useGet(`/payroll/runs/${id}`),
    r = q.data;
  const [editing, setEditing] = useState<any>(null),
    [voiding, setVoiding] = useState(false);
  const act = useSend((what: string) => api('POST', `/payroll/runs/${id}/${what}`)),
    file = useSend((v: { path: string; name: string }) => download(v.path, v.name));
  const remove = useSend(async () => {
    await api('DELETE', `/payroll/runs/${id}`);
    forget(`/payroll/runs/${id}`);
    nav('/payroll', { replace: true });
  });
  const slug = r?.period.slice(0, 7),
    edit = useCanEdit('payroll'),
    books = useCanSee('accounting'),
    draft = r?.status === 'draft' && edit;
  return (
    <Page
      title={r ? `Payroll, ${month(r.period)}` : 'Payroll'}
      actions={
        r && (
          <>
            <PayrollFiles id={id!} slug={slug} posted={r.status === 'posted'} slips={r.slips} />
            {draft && (
              <>
                <button onClick={() => window.confirm('Delete this draft?') && remove.mutate(undefined)}>Delete draft</button>
                <button
                  disabled={act.isPending}
                  onClick={() =>
                    window.confirm('Start again from the employee records? Changes made here are lost.') && act.mutate('refresh')
                  }
                >
                  Start again
                </button>
                <button
                  className="primary"
                  disabled={act.isPending}
                  onClick={() => window.confirm(`Post payroll for ${month(r.period)}?`) && act.mutate('post')}
                >
                  Post payroll
                </button>
              </>
            )}
            {r.status === 'posted' && edit && (
              <>
                <button onClick={() => setVoiding(true)}>Void</button>
                <LinkButton primary to="/taxes">
                  Pay wages and taxes
                </LinkButton>
              </>
            )}
          </>
        )
      }
    >
      <Problem error={act.error ?? remove.error ?? file.error} />
      <Load q={q}>
        {(r) => (
          <>
            {r.ratesNeedChecking && (
              <p className="notice warn">
                The rates in this software were last checked for payrolls up to January 2027. NSSF limits can change by government notice,
                so confirm the current ones before posting.
              </p>
            )}
            <div className="scroll after">
              <Stack amount={7}>
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th className="r">Gross</th>
                    <th className="r">NSSF</th>
                    <th className="r">SHIF</th>
                    <th className="r">Housing Levy</th>
                    <th className="r">PAYE</th>
                    <th className="r">Other</th>
                    <th className="r">Net pay</th>
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {r.slips.map((s: any) => {
                    const part =
                      s.employee.start_date > r.period || (s.employee.end_date && s.employee.end_date.slice(0, 7) === r.period.slice(0, 7));
                    return (
                      <tr key={s.id}>
                        <td>
                          {s.employee.name}
                          <small>
                            {s.employee.staff_no}
                            {s.employee.job_title && `, ${s.employee.job_title}`}
                          </small>
                          {draft && part && <small className="late">Worked part of this month. Check the basic pay.</small>}
                        </td>
                        {['gross', 'nssf', 'shif', 'ahl', 'paye'].map((k) => (
                          <td key={k} className="r">
                            <Money v={s[k]} />
                          </td>
                        ))}
                        <td className="r">
                          <Money v={(Number(s.pension) + Number(s.deductions) - Number(s.reimbursed)).toFixed(2)} />
                        </td>
                        <td className="r">
                          <b>
                            <Money v={s.net} />
                          </b>
                        </td>
                        <td className="r nowrap">
                          {draft && (
                            <button className="quiet" onClick={() => setEditing(s)}>
                              Edit
                            </button>
                          )}
                          <button
                            className="quiet"
                            onClick={() =>
                              file.mutate({
                                path: `/payroll/runs/${id}/payslips/${s.id}/pdf`,
                                name: `payslip-${s.employee.staff_no}-${slug}.pdf`,
                              })
                            }
                          >
                            Payslip
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="total">
                    <td>Total {org.currency}</td>
                    {['gross', 'nssf', 'shif', 'ahl', 'paye'].map((k) => (
                      <td key={k} className="r">
                        <Money v={r.totals[k]} />
                      </td>
                    ))}
                    <td className="r">
                      <Money v={(Number(r.totals.pension) + Number(r.totals.deductions) - Number(r.totals.reimbursed)).toFixed(2)} />
                    </td>
                    <td className="r">
                      <Money v={r.totals.net} />
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </Stack>
            </div>
            <table className="sums after">
              <tbody>
                <tr>
                  <td>Your NSSF share</td>
                  <td className="r">
                    <Money v={r.totals.employer_nssf} />
                  </td>
                </tr>
                <tr>
                  <td>Your Housing Levy share</td>
                  <td className="r">
                    <Money v={r.totals.employer_ahl} />
                  </td>
                </tr>
                <tr>
                  <td>NITA levy</td>
                  <td className="r">
                    <Money v={r.totals.nita} />
                  </td>
                </tr>
              </tbody>
            </table>
            {r.entry_id && books && (
              <p>
                <Link to={`/journal/${r.entry_id}`}>See how this was recorded in the books</Link>
              </p>
            )}
          </>
        )}
      </Load>
      {editing && <SlipDialog run={id!} slip={editing} onClose={() => setEditing(null)} />}
      {voiding && <VoidDialog what="payroll" path={`/payroll/runs/${id}/void`} onClose={() => setVoiding(false)} />}
    </Page>
  );
}

function SlipDialog({ run, slip, onClose }: { run: string; slip: any; onClose: () => void }) {
  const [basic, setBasic] = useState<string>(slip.basic),
    [items, setItems] = useState<Item[]>(slip.items);
  const send = useSend(() => api('PUT', `/payroll/runs/${run}/payslips/${slip.id}`, { basic: basic.trim(), items: clean(items) }), onClose);
  return (
    <Dialog title={slip.employee.name} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p className="muted">
          Changes here are for this month only. An hour of overtime is the basic pay divided by 225, and the amount is worked out when you
          save.
        </p>
        <Text label="Basic pay this month" value={basic} set={setBasic} required inputMode="decimal" pattern="\s*\d+(\.\d{1,2})?\s*" />
        <Items items={items} set={setItems} absence />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save payslip
          </button>
        </div>
      </form>
    </Dialog>
  );
}
