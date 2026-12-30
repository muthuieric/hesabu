import { useState } from 'react';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import { Badge, Dialog, Empty, Load, Money, Page, Pager, Problem, Select, Text, useCanEdit, PIN, Stack } from '../../components/ui';
import { api, date, today, useGet, useSend } from '../../lib/api';
import { Files } from '../sales/document-dialogs';
import { clean, Item, Items } from './PayItems';

export function Employees() {
  const edit = useCanEdit('payroll'),
    q = useGet<any[]>('/payroll/employees'),
    list = useList('no', 'asc', ['state']),
    [editing, setEditing] = useState<any>(null);
  return (
    <Page
      title="Employees"
      actions={
        edit && (
          <button className="primary" onClick={() => list.set({ new: '1' })}>
            New employee
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>No employees yet. Add each person you pay a salary.</Empty>
          ) : (
            (() => {
              const state = list.get('state'),
                a = arrange(
                  rows.filter((e) => !state || !e.end_date === (state === 'here')),
                  list,
                  (e) => [e.staff_no, e.name, e.job_title, e.kra_pin],
                  {
                    no: (e) => e.staff_no,
                    name: (e) => e.name,
                    job: (e) => e.job_title,
                    start: (e) => e.start_date,
                    pin: (e) => e.kra_pin,
                    basic: (e) => e.basic,
                  },
                  ['basic'],
                );
              return (
                <>
                  <Filters list={list} find="Name, number, job or PIN">
                    <Pick
                      list={list}
                      k="state"
                      label="Show"
                      all="Everyone"
                      options={[
                        ['here', 'Working here'],
                        ['left', 'Left'],
                      ]}
                    />
                  </Filters>
                  {a.total === 0 ? (
                    <NoMatch list={list} />
                  ) : (
                    <div className="scroll">
                      <Stack top={1} amount={5}>
                        <thead>
                          <tr>
                            <Th list={list} k="no">
                              Number
                            </Th>
                            <Th list={list} k="name">
                              Name
                            </Th>
                            <Th list={list} k="job">
                              Job
                            </Th>
                            <Th list={list} k="start" date>
                              Started
                            </Th>
                            <Th list={list} k="pin">
                              KRA PIN
                            </Th>
                            <Th list={list} k="basic" right>
                              Basic pay
                            </Th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((e) => (
                            <tr key={e.id}>
                              <td>{e.staff_no}</td>
                              <td>
                                {e.name} {e.end_date && <Badge s={[`Left ${date(e.end_date)}`, 'plain']} />}
                              </td>
                              <td>{e.job_title}</td>
                              <td>{date(e.start_date)}</td>
                              <td>{e.kra_pin ?? <span className="late">Missing</span>}</td>
                              <td className="r">
                                <Money v={e.basic} />
                              </td>
                              <td className="r">
                                {edit && (
                                  <button className="quiet" onClick={() => setEditing(e)}>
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
                </>
              );
            })()
          )
        }
      </Load>
      {edit && (list.get('new') || editing) && (
        <EmployeeDialog
          key={editing?.id}
          e={editing}
          onClose={() => {
            setEditing(null);
            list.set({ new: '' });
          }}
        />
      )}
    </Page>
  );
}
function EmployeeDialog({ e, onClose }: { e?: any; onClose: () => void }) {
  const [f, setF] = useState({
      staffNo: e?.staff_no ?? '',
      name: e?.name ?? '',
      idNumber: e?.id_number ?? '',
      kraPin: e?.kra_pin ?? '',
      nssfNo: e?.nssf_no ?? '',
      shaNo: e?.sha_no ?? '',
      jobTitle: e?.job_title ?? '',
      startDate: e?.start_date ?? today(),
      endDate: e?.end_date ?? '',
      basic: e?.basic ?? '',
      insurancePremium: e?.insurance_premium ?? '0',
      payMethod: e?.pay_method ?? 'bank',
      payDetails: e?.pay_details ?? '',
      taxExempt: e?.tax_exempt ?? '0',
      exemptCertificate: e?.exempt_certificate ?? '',
      exemptUntil: e?.exempt_until ?? '',
      userId: e?.user_id ?? '',
    }),
    members = useGet<any[]>('/orgs/current/members'),
    files = useGet<any[]>(e ? '/payroll/employees' : null).data?.find((x) => x.id === e.id)?.files ?? [],
    [exempt, setExempt] = useState(/[1-9]/.test(e?.tax_exempt ?? ''));
  const [relief, setRelief] = useState<boolean>(e?.personal_relief ?? true),
    [nssf, setNssf] = useState<boolean>(e?.pays_nssf ?? true),
    [items, setItems] = useState<Item[]>(e?.items ?? []);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const send = useSend(
    () =>
      api(e ? 'PUT' : 'POST', `/payroll/employees${e ? `/${e.id}` : ''}`, {
        ...f,
        basic: f.basic.trim(),
        insurancePremium: f.insurancePremium.trim() || '0',
        endDate: f.endDate || null,
        userId: f.userId || null,
        taxExempt: exempt ? f.taxExempt.trim() || '0' : '0',
        exemptUntil: (exempt && f.exemptUntil) || null,
        personalRelief: relief,
        paysNssf: nssf,
        items: clean(items),
      }),
    onClose,
  );
  return (
    <Dialog title={e ? 'Edit employee' : 'New employee'} onClose={onClose}>
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={f.name} set={set('name')} required />
          <Text label="Staff number" value={f.staffNo} set={set('staffNo')} required />
          <Text label="Job" value={f.jobTitle} set={set('jobTitle')} />
          <Text
            label="Basic pay a month"
            value={f.basic}
            set={set('basic')}
            required
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,2})?\s*"
            title="An amount like 45000.00, without commas"
          />
          <Text label="First day" type="date" value={f.startDate} set={set('startDate')} required />
          <Text label="Last day (if leaving)" type="date" value={f.endDate} set={set('endDate')} min={f.startDate} />
          <Text label="ID number" value={f.idNumber} set={set('idNumber')} />
          <Text label="KRA PIN" value={f.kraPin} set={set('kraPin')} {...PIN} />
          <Text label="NSSF number" value={f.nssfNo} set={set('nssfNo')} />
          <Text label="SHA number" value={f.shaNo} set={set('shaNo')} />
          <Select
            label="Paid by"
            value={f.payMethod}
            set={set('payMethod')}
            options={[
              ['bank', 'Bank'],
              ['mpesa', 'M-Pesa'],
              ['cash', 'Cash'],
            ]}
          />
          <Text label="Account or phone number" value={f.payDetails} set={set('payDetails')} />
          <Text
            label="Own insurance premium a month"
            value={f.insurancePremium}
            set={set('insurancePremium')}
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,2})?\s*"
            hint="Life, health or education cover. Gives tax relief."
          />
          <Select
            label="Signs in as"
            value={f.userId}
            set={set('userId')}
            required={false}
            placeholder="Does not sign in"
            options={(members.data ?? []).map((m) => [m.id, `${m.name}, ${m.email}`])}
          />
        </div>
        <p className="muted">
          Someone who signs in sees their own payslips and can ask for leave. Invite them under Settings, People, with the Staff role, then
          choose them here.
        </p>
        <label className="check">
          <input type="checkbox" checked={relief} onChange={(x) => setRelief(x.target.checked)} /> Gets personal relief here (untick for
          non-residents and second jobs)
        </label>
        <label className="check">
          <input type="checkbox" checked={nssf} onChange={(x) => setNssf(x.target.checked)} /> Contributes to NSSF
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={exempt}
            onChange={(x) => {
              setExempt(x.target.checked);
              if (x.target.checked && !/[1-9]/.test(f.taxExempt)) setF({ ...f, taxExempt: '150000' });
            }}
          />{' '}
          Has a KRA tax exemption certificate for disability
        </label>
        {exempt && (
          <div className="grid2">
            <Text
              label="Tax-free pay a month"
              value={f.taxExempt}
              set={set('taxExempt')}
              required
              inputMode="decimal"
              pattern="\s*\d+(\.\d{1,2})?\s*"
              hint="KSh 150,000 in the current rules. Use the amount on the certificate if it differs."
            />
            <Text label="Certificate number" value={f.exemptCertificate} set={set('exemptCertificate')} required />
            <Text label="Valid until" type="date" value={f.exemptUntil} set={set('exemptUntil')} required />
          </div>
        )}
        <div>
          <h2>Every month</h2>
          <p className="muted">Loans, HELB and SACCO are added under Loans and deductions, so their balances are followed.</p>
          <Items items={items} set={setItems} />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save employee
          </button>
        </div>
      </form>
      {e && <Files of={{ employeeId: e.id }} files={files} edit />}
    </Dialog>
  );
}
