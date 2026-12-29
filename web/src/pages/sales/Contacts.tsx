import { useState } from 'react';
import { Link } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import { Dialog, Empty, Load, Money, Page, Pager, Problem, Text, useCanEdit } from '../../components/ui';
import { t as say } from '../../lib/i18n';
import { api, date, tell, today, useGet, useSend } from '../../lib/api';

type Kind = 'customer' | 'supplier';
export function EditContact({ kind, c, onClose, saved }: { kind: Kind; c?: any; onClose: () => void; saved?: (id: string) => void }) {
  const [f, setF] = useState({
    name: c?.name ?? '',
    email: c?.email ?? '',
    phone: c?.phone ?? '',
    taxPin: c?.tax_pin ?? '',
    address: c?.address ?? '',
    creditLimit: c?.credit_limit ?? '',
  });
  const [quiet, setQuiet] = useState<boolean>(c?.no_reminders ?? false),
    body = { ...f, creditLimit: f.creditLimit.trim() || null, noReminders: quiet };
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const send = useSend(
    () => (c ? api('PUT', `/contacts/${c.id}`, body) : api('POST', '/contacts', { ...body, kind })),
    (r) => {
      tell(kind === 'customer' ? 'Customer saved' : 'Supplier saved');
      if (!c) saved?.(r.id);
      onClose();
    },
  );
  return (
    <Dialog title={c ? `Edit ${kind}` : `New ${kind}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Name" value={f.name} set={set('name')} required />
        <div className="grid2">
          <Text label="Email" type="email" value={f.email} set={set('email')} />
          <Text label="Phone" value={f.phone} set={set('phone')} />
          <Text label="KRA PIN" value={f.taxPin} set={set('taxPin')} />
          <Text label="Address" value={f.address} set={set('address')} />
          {kind === 'customer' && (
            <Text
              label="Credit limit"
              value={f.creditLimit}
              set={set('creditLimit')}
              inputMode="decimal"
              pattern="\s*\d+(\.\d{1,2})?\s*"
              title="An amount like 50000, without commas"
              hint="The most they may owe. Empty means no limit."
            />
          )}
        </div>
        {kind === 'customer' && (
          <label className="check">
            <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} /> Never send automatic payment reminders
          </label>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            {say(`Save ${kind}`)}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function Contacts({ kind }: { kind: Kind }) {
  const list = useList('name', 'asc', ['owing']),
    [editing, setEditing] = useState<any>(null),
    edit = useCanEdit(kind === 'customer' ? 'sales' : 'purchases');
  const customer = kind === 'customer',
    q = useGet<any[]>(`/contacts?kind=${kind}`);
  return (
    <Page
      title={customer ? 'Customers' : 'Suppliers'}
      actions={
        edit && (
          <button className="primary" onClick={() => list.set({ new: '1' })}>
            {say(`New ${kind}`)}
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>
              No {kind}s yet. Add one to start creating {customer ? 'invoices' : 'bills'}.
            </Empty>
          ) : (
            (() => {
              const a = arrange(
                rows.filter((c) =>
                  list.get('owing') === 'follow' ? c.follow_up && c.follow_up <= today() : !list.get('owing') || /[1-9]/.test(c.balance),
                ),
                list,
                (c) => [c.name, c.phone, c.email, c.tax_pin],
                { name: (c) => c.name, phone: (c) => c.phone, email: (c) => c.email, pin: (c) => c.tax_pin, balance: (c) => c.balance },
                ['balance'],
              );
              return (
                <>
                  <Filters key={kind} list={list} find="Name, phone, email or PIN">
                    <Pick
                      list={list}
                      k="owing"
                      label="Show"
                      all="Everyone"
                      options={[
                        ['yes', customer ? 'Owes you' : 'You owe'],
                        ['follow', 'To follow up'],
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
                            <Th list={list} k="phone">
                              Phone
                            </Th>
                            <Th list={list} k="email">
                              Email
                            </Th>
                            <Th list={list} k="pin">
                              KRA PIN
                            </Th>
                            <Th list={list} k="balance" right>
                              {customer ? 'Owes you' : 'You owe'}
                            </Th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((c) => (
                            <tr key={c.id}>
                              <td className="c-top">
                                <Link to={`/${kind}s/${c.id}`}>{c.name}</Link>
                                {c.follow_up && (
                                  <small className={c.follow_up <= today() ? 'late' : ''}>Follow up {date(c.follow_up)}</small>
                                )}
                              </td>
                              <td className="c-a">{c.phone}</td>
                              <td className="c-no">{c.email}</td>
                              <td className="c-no">{c.tax_pin}</td>
                              <td className="r c-amt">
                                <Money v={c.balance} />
                              </td>
                              <td className="r nowrap c-act">
                                {edit && (
                                  <>
                                    <button className="quiet" onClick={() => setEditing(c)}>
                                      Edit
                                    </button>{' '}
                                    <Link className="button quiet" to={`/${customer ? 'invoices' : 'bills'}/new?contact=${c.id}`}>
                                      {customer ? 'New invoice' : 'New bill'}
                                    </Link>
                                  </>
                                )}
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
      {list.get('new') && edit && <EditContact kind={kind} onClose={() => list.set({ new: '' })} />}
      {editing && <EditContact kind={kind} c={editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}
