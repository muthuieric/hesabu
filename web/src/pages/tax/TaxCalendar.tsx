import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Dialog, Empty, Load, Money, Problem, Text, useCanEdit, useOrg, Stack } from '../../components/ui';
import { api, date, today, useGet, useSend } from '../../lib/api';
interface Duty {
  tax: string;
  name: string;
  to: string;
  period: string;
  label: string;
  due: string;
  payBy: string;
  amount: string | null;
  note?: string;
  filed_on: string | null;
  reference: string | null;
}
export function TaxCalendar() {
  const org = useOrg(),
    edit = useCanEdit('payroll'),
    now = today(),
    q = useGet<Duty[]>(`/taxes/calendar?today=${now}`),
    [filing, setFiling] = useState<Duty | null>(null);
  const undo = useSend((d: Duty) => api('PUT', '/taxes/calendar', { tax: d.tax, period: d.period, filedOn: null, reference: null }));
  const table = (rows: Duty[]) => (
    <div className="scroll">
      <Stack amount={3}>
        <thead>
          <tr>
            <th>Return</th>
            <th>For</th>
            <th>Due</th>
            <th className="r">Amount, {org.currency}</th>
            <th>
              <span className="sr">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.tax + d.period}>
              <td>
                {d.name}
                <small>{d.to}</small>
              </td>
              <td>
                {d.label}
                {d.note && <small>{d.note}</small>}
              </td>
              <td>
                {date(d.due)}{' '}
                {!d.filed_on && d.due < now ? (
                  <Badge s={['Late', 'bad']} />
                ) : (
                  !d.filed_on && d.payBy !== d.due && <small>Falls on a weekend. Pay by {date(d.payBy)}.</small>
                )}
              </td>
              <td className="r">{d.amount ? <Money v={d.amount} /> : ''}</td>
              <td className="r nowrap">
                {d.filed_on ? (
                  <>
                    <span>
                      Filed {date(d.filed_on)}
                      {d.reference && <small>{d.reference}</small>}
                    </span>{' '}
                    {edit && (
                      <button className="quiet" onClick={() => undo.mutate(d)}>
                        Undo
                      </button>
                    )}
                  </>
                ) : (
                  edit && <button onClick={() => setFiling(d)}>Mark as filed</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Stack>
    </div>
  );
  return (
    <section>
      <h2>Returns to file</h2>
      <Problem error={undo.error} />
      <Load q={q}>
        {(all) => {
          const open = all.filter((d) => !d.filed_on),
            done = all.filter((d) => d.filed_on);
          return (
            <>
              {open.length === 0 ? <Empty small>No returns are due in the next 35 days.</Empty> : table(open)}
              {done.length > 0 && (
                <details className="after">
                  <summary>Filed lately ({done.length})</summary>
                  {table(done)}
                </details>
              )}
            </>
          );
        }}
      </Load>
      <p className="muted">
        Amounts come from your books. Public holidays are not counted, so near one the real date can be later. Hesabu does not file returns
        for you. {org.role === 'owner' && <Link to="/settings/vat">Change which taxes you pay</Link>}
      </p>
      {filing && <Filed d={filing} onClose={() => setFiling(null)} />}
    </section>
  );
}
function Filed({ d, onClose }: { d: Duty; onClose: () => void }) {
  const [on, setOn] = useState(today()),
    [ref, setRef] = useState(''),
    send = useSend(() => api('PUT', '/taxes/calendar', { tax: d.tax, period: d.period, filedOn: on, reference: ref }), onClose);
  return (
    <Dialog title={`${d.name}, ${d.label}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>This is a note for you. It sends nothing to {d.to} and records no payment.</p>
        <div className="grid2">
          <Text label="Filed on" type="date" value={on} set={setOn} max={today()} required />
          <Text label="Acknowledgement number" value={ref} set={setRef} maxLength={60} />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Mark as filed
          </button>
        </div>
      </form>
    </Dialog>
  );
}
