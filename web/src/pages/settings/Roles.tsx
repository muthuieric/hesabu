import { useState } from 'react';
import { Dialog, Load, Menu, Problem, Select, Text } from '../../components/ui';
import { api, useGet, useSend } from '../../lib/api';
export const AREAS: [string, string, string][] = [
  ['sales', 'Sales', 'Invoices, quotes, credit notes, customers, money received'],
  ['purchases', 'Purchases', 'Expenses, bills, suppliers, money paid'],
  ['banking', 'Banking', 'Statements, matching, reconciling'],
  ['stock', 'Products', 'Prices, stock counts, adjustments'],
  ['payroll', 'Payroll and tax', 'Pay, payslips, taxes to pay'],
  ['accounting', 'Accounting', 'Accounts, journal, budgets, activity'],
  ['reports', 'Reports', 'Profit, balance sheet, VAT, who owes what'],
];
export interface Role {
  id: string;
  name: string;
  about?: string;
  can: Record<string, string>;
  people?: number;
}
export interface Roles {
  ready: Role[];
  own: Role[];
}
const LEVELS: [string, string][] = [
  ['none', 'No access'],
  ['view', 'Can view'],
  ['edit', 'Can change'],
];

export function RolesPage() {
  const q = useGet<Roles>('/roles'),
    [open, setOpen] = useState<Role | 'new' | null>(null),
    remove = useSend((id: string) => api('DELETE', `/roles/${id}`));
  return (
    <Load q={q}>
      {(d) => (
        <>
          <section>
            <p>
              A role decides which parts of the business someone can view or change. Settings, people and connections are always for owners
              only.
            </p>
            <Problem error={remove.error} />
            <div className="scroll">
              <table className="roles">
                <thead>
                  <tr>
                    <th>Role</th>
                    {AREAS.map(([a, n]) => (
                      <th key={a}>{n}</th>
                    ))}
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[...d.ready, ...d.own].map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.name}
                        {r.people !== undefined && <small>{r.people === 1 ? '1 person' : `${r.people} people`}</small>}
                      </td>
                      {AREAS.map(([a]) => (
                        <td key={a} className={r.can[a]}>
                          {r.can[a] === 'edit' ? 'Change' : r.can[a] === 'view' ? 'View' : <span aria-label="No access">–</span>}
                        </td>
                      ))}
                      <td className="r nowrap">
                        {r.people !== undefined && (
                          <Menu label="Edit" className="right small-menu">
                            <button onClick={() => setOpen(r)}>Change this role</button>
                            <button className="late" onClick={() => window.confirm(`Delete the role ${r.name}?`) && remove.mutate(r.id)}>
                              Delete
                            </button>
                          </Menu>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <button className="primary" onClick={() => setOpen('new')}>
                New role
              </button>
            </div>
          </section>
          {open && <Edit r={open === 'new' ? undefined : open} ready={d.ready} onClose={() => setOpen(null)} />}
        </>
      )}
    </Load>
  );
}
function Edit({ r, ready, onClose }: { r?: Role; ready: Role[]; onClose: () => void }) {
  const [name, setName] = useState(r?.name ?? ''),
    [can, setCan] = useState<Record<string, string>>(r?.can ?? Object.fromEntries(AREAS.map(([a]) => [a, 'none'])));
  const send = useSend(() => api(r ? 'PUT' : 'POST', `/roles${r ? `/${r.id}` : ''}`, { name, can }), onClose);
  return (
    <Dialog title={r ? 'Change role' : 'New role'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={name} set={setName} required maxLength={40} placeholder="Such as Cashier" />
          {!r && (
            <Select
              label="Start from"
              value=""
              set={(id) => {
                const x = ready.find((y) => y.id === id);
                if (x) setCan(x.can);
              }}
              required={false}
              placeholder="Nothing"
              options={ready.filter((x) => x.id !== 'owner').map((x) => [x.id, x.name])}
            />
          )}
        </div>
        <div className="levels">
          {AREAS.map(([a, n, about]) => (
            <div key={a}>
              <label htmlFor={`can-${a}`}>
                {n}
                <small>{about}</small>
              </label>
              <select id={`can-${a}`} value={can[a]} onChange={(e) => setCan({ ...can, [a]: e.target.value })}>
                {LEVELS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
        {r && <p className="muted">This applies at once to everyone with this role.</p>}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save role
          </button>
        </div>
      </form>
    </Dialog>
  );
}
