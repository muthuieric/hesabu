import { useState } from 'react';
import { Link } from 'react-router-dom';
import { arrange, Filters, NoMatch, Th, useList } from '../../components/list';
import {
  Badge,
  BranchSelect,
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
  Stack,
} from '../../components/ui';
import { api, date, money, today, useGet, useSend } from '../../lib/api';

const AMOUNT = { inputMode: 'decimal', pattern: '\\s*\\d+(\\.\\d{1,2})?\\s*', title: 'An amount like 1500.00, without commas' };
/** Things the business keeps and uses for years. Their cost is spread over the time they last. */
export function Assets() {
  const q = useGet('/assets'),
    edit = useCanEdit('accounting'),
    list = useList('number', 'asc'),
    [open, setOpen] = useState<{ what: 'new' | 'edit' | 'sell' | 'see'; a?: any } | null>(null),
    close = () => setOpen(null);
  const run = useSend(() => api('POST', '/assets/depreciate')),
    drop = useSend((id: string) => api('DELETE', `/assets/${id}`)),
    undo = useSend((id: string) => api('POST', `/assets/${id}/unsell`));
  return (
    <Page
      title="Assets"
      actions={
        edit && (
          <button className="primary" onClick={() => setOpen({ what: 'new' })}>
            New asset
          </button>
        )
      }
    >
      <Problem error={run.error ?? drop.error ?? undo.error} />
      <Load q={q}>
        {(d) => {
          if (!d.rows.length)
            return (
              <Empty>
                No assets yet. Add vehicles, machines, furniture and computers, and their depreciation is posted every month by itself.
              </Empty>
            );
          const a = arrange<any>(
            d.rows,
            list,
            (x) => [x.number, x.name, x.serial, x.location],
            {
              number: (x) => x.number,
              name: (x) => x.name,
              bought: (x) => x.bought_on,
              cost: (x) => x.cost,
              worth: (x) => x.worth,
              next: (x) => x.next,
            },
            ['cost', 'worth', 'next'],
          );
          return (
            <>
              <p>
                You own assets that cost <b>{money(d.cost)}</b> and are now worth <b>{money(d.worth)}</b> in the books. Depreciation for a
                month is posted after it ends.{' '}
                {edit && (
                  <button className="link" disabled={run.isPending} onClick={() => run.mutate(undefined)}>
                    Post what is due now
                  </button>
                )}{' '}
                {run.data && (
                  <span role="status">
                    {run.data.months ? `${run.data.months} ${run.data.months === 1 ? 'month' : 'months'} posted.` : 'Nothing was due.'}
                  </span>
                )}
              </p>
              <Filters list={list} find="Name, number, serial or branch" />
              {a.total === 0 ? (
                <NoMatch list={list} />
              ) : (
                <div className="scroll">
                  <Stack top={1} amount={4}>
                    <thead>
                      <tr>
                        <Th list={list} k="number">
                          Number
                        </Th>
                        <Th list={list} k="name">
                          Name
                        </Th>
                        <Th list={list} k="bought" date>
                          Bought
                        </Th>
                        <Th list={list} k="cost" right>
                          Cost
                        </Th>
                        <Th list={list} k="worth" right>
                          Worth now
                        </Th>
                        <Th list={list} k="next" right>
                          Next month
                        </Th>
                        <th>
                          <span className="sr">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.rows.map((x: any) => (
                        <tr key={x.id}>
                          <td>{x.number}</td>
                          <td>
                            {x.name} {x.status === 'sold' && <Badge s={[`Sold ${date(x.sold_on)}`, 'plain']} />}
                            <small>{[x.account, x.serial, x.location].filter(Boolean).join(', ')}</small>
                          </td>
                          <td>{date(x.bought_on)}</td>
                          <td className="r">
                            <Money v={x.cost} />
                          </td>
                          <td className="r">{x.status === 'active' && <Money v={x.worth} />}</td>
                          <td className="r">{x.status === 'active' && <Money v={x.next} />}</td>
                          <td className="r">
                            <RowMenu name={x.name}>
                              <button onClick={() => setOpen({ what: 'see', a: x })}>Months posted</button>
                              {edit && x.status === 'active' && <button onClick={() => setOpen({ what: 'edit', a: x })}>Edit</button>}
                              {edit && x.status === 'active' && (
                                <button onClick={() => setOpen({ what: 'sell', a: x })}>Sold or thrown away</button>
                              )}
                              {edit && x.status === 'sold' && (
                                <button onClick={() => window.confirm(`Undo the sale of ${x.name}?`) && undo.mutate(x.id)}>
                                  Undo the sale
                                </button>
                              )}
                              {edit && x.status === 'active' && !x.entry_id && !/[1-9]/.test(x.depreciated) && (
                                <button className="late" onClick={() => window.confirm(`Delete ${x.name}?`) && drop.mutate(x.id)}>
                                  Delete
                                </button>
                              )}
                            </RowMenu>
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
        }}
      </Load>
      {(open?.what === 'new' || open?.what === 'edit') && <Edit a={open.a} onClose={close} />}
      {open?.what === 'sell' && <Sell a={open.a} onClose={close} />}
      {open?.what === 'see' && <Months a={open.a} onClose={close} />}
    </Page>
  );
}
function Edit({ a, onClose }: { a?: any; onClose: () => void }) {
  const { all, bank, ready } = useAccounts(),
    fixed = all.filter((x) => x.type === 'asset' && x.subtype === 'fixed' && x.is_active && !x.system_key),
    opt = (l: typeof all) => l.map((x) => [x.id, `${x.code} ${x.name}`] as [string, string]);
  const written = fixed.find((x) => /deprec/i.test(x.name))?.id ?? '',
    cost = fixed.find((x) => !/deprec/i.test(x.name))?.id ?? '',
    expense = all.find((x) => x.type === 'expense' && /deprec/i.test(x.name) && x.is_active)?.id ?? '';
  const locked = !!a && (a.done_through || a.entry_id);
  const [f, setF] = useState({
      name: a?.name ?? '',
      serial: a?.serial ?? '',
      assetAccountId: a?.asset_account_id ?? '',
      depreciationAccountId: a?.depreciation_account_id ?? '',
      expenseAccountId: a?.expense_account_id ?? '',
      locationId: a?.location_id ?? '',
      boughtOn: a?.bought_on ?? today(),
      cost: a?.cost ?? '',
      residual: a?.residual ?? '0',
      method: a?.method ?? 'straight',
      years: a?.months ? String(a.months / 12) : '5',
      percent: a?.percent ? String(Number(a.percent)) : '25',
      starts: a?.starts?.slice(0, 7) ?? today().slice(0, 7),
      opening: a?.opening ?? '0',
      paidFromId: '',
    }),
    set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const send = useSend(
    () =>
      api(a ? 'PUT' : 'POST', `/assets${a ? `/${a.id}` : ''}`, {
        name: f.name,
        serial: f.serial,
        assetAccountId: f.assetAccountId || cost,
        depreciationAccountId: f.depreciationAccountId || written,
        expenseAccountId: f.expenseAccountId || expense,
        locationId: f.locationId || null,
        boughtOn: f.boughtOn,
        cost: f.cost.trim(),
        residual: f.residual.trim() || '0',
        method: f.method,
        months: f.method === 'straight' ? Math.round(Number(f.years) * 12) : null,
        percent: f.method === 'reducing' ? f.percent.trim() : null,
        starts: f.starts,
        opening: f.opening.trim() || '0',
        paidFromId: f.paidFromId || null,
      }),
    onClose,
  );
  if (!ready) return null;
  const others = all.filter(
    (x) => !x.system_key && x.is_active && (x.type === 'equity' || (x.type === 'liability' && x.subtype !== 'current')),
  );
  return (
    <Dialog title={a ? `Edit ${a.number}` : 'New asset'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={f.name} set={set('name')} required />
          <Text label="Serial or number plate" value={f.serial} set={set('serial')} />
        </div>
        {locked ? (
          <p className="muted">
            This is in the books already, so only its name can change. If the figures are wrong, record it as sold for nothing and add it
            again.
          </p>
        ) : (
          <>
            <div className="grid2">
              <Text label="Bought on" type="date" value={f.boughtOn} set={set('boughtOn')} required />
              <Text label="Cost" value={f.cost} set={set('cost')} required {...AMOUNT} />
              <Select
                label="How it loses value"
                value={f.method}
                set={set('method')}
                options={[
                  ['straight', 'The same amount every month'],
                  ['reducing', 'A percentage of what is left'],
                  ['none', 'It does not, such as land'],
                ]}
              />
              {f.method === 'straight' && (
                <Text label="Years it will last" value={f.years} set={set('years')} type="number" min={0.5} max={100} step={0.5} required />
              )}
              {f.method === 'reducing' && (
                <Text label="Percent a year" value={f.percent} set={set('percent')} required inputMode="decimal" />
              )}
              {f.method !== 'none' && <Text label="Worth at the end" value={f.residual} set={set('residual')} {...AMOUNT} />}
              {f.method !== 'none' && <Text label="First month to post" type="month" value={f.starts} set={set('starts')} required />}
              {f.method !== 'none' && (
                <Text
                  label="Already written off"
                  value={f.opening}
                  set={set('opening')}
                  hint="Depreciation from before the first month above."
                  {...AMOUNT}
                />
              )}
              <BranchSelect value={f.locationId} set={set('locationId')} />
            </div>
            {!a && (
              <Select
                label="Is the cost in your books yet?"
                value={f.paidFromId}
                set={set('paidFromId')}
                required={false}
                placeholder="Yes, on a bill, an expense or opening balances"
                options={[
                  ...bank.map(([v, l]) => [v, `No, paid from ${l}`] as [string, string]),
                  ...others.map((x) => [x.id, `No, record it against ${x.name}`] as [string, string]),
                ]}
              />
            )}
            <details>
              <summary>Accounts it uses</summary>
              <div className="grid2">
                <Select label="Cost" value={f.assetAccountId || cost} set={set('assetAccountId')} options={opt(fixed)} />
                <Select
                  label="Written off so far"
                  value={f.depreciationAccountId || written}
                  set={set('depreciationAccountId')}
                  options={opt(fixed)}
                />
                <Select
                  label="Monthly cost"
                  value={f.expenseAccountId || expense}
                  set={set('expenseAccountId')}
                  options={opt(all.filter((x) => x.type === 'expense' && x.is_active && !x.system_key))}
                />
              </div>
            </details>
          </>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save asset
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Sell({ a, onClose }: { a: any; onClose: () => void }) {
  const { bank } = useAccounts(),
    [on, setOn] = useState(today()),
    [amount, setAmount] = useState(''),
    [account, setAccount] = useState('');
  const got = /[1-9]/.test(amount);
  const send = useSend(
    () => api('POST', `/assets/${a.id}/sell`, { date: on, amount: amount.trim() || '0', accountId: got ? account : null }),
    onClose,
  );
  return (
    <Dialog title={`${a.name} is gone`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          It stands at {money(a.worth)} in the books. Depreciation up to the month before is posted first, and the difference from what you
          got is a gain or a loss. If you charge VAT, invoice the buyer as well, or ask your accountant.
        </p>
        <div className="grid2">
          <Text label="Date" type="date" value={on} set={setOn} required />
          <Text label="What you got for it" value={amount} set={setAmount} hint="Leave empty if it was lost or thrown away." {...AMOUNT} />
          {got && <Select label="Paid into" value={account} set={setAccount} placeholder="Choose…" options={bank} />}
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Record it
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Months({ a, onClose }: { a: any; onClose: () => void }) {
  const q = useGet(`/assets/${a.id}`);
  return (
    <Dialog title={a.name} onClose={onClose}>
      <Load q={q}>
        {(d) =>
          d.months.length === 0 ? (
            <p>No depreciation has been posted yet.</p>
          ) : (
            <table className="small">
              <tbody>
                {d.months.map((m: any) => (
                  <tr key={m.month}>
                    <td>
                      <Link to={`/journal/${m.entry_id}`}>
                        {new Date(`${m.month.slice(0, 7)}-15`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}
                      </Link>
                    </td>
                    <td className="r">
                      <Money v={m.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </Load>
    </Dialog>
  );
}
