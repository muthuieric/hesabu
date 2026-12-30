import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Filters, NoMatch, Pick, useList } from '../../components/list';
import { Badge, Dialog, Load, Money, Page, Paged, Problem, Select, Text, useCanEdit, Stack } from '../../components/ui';
import { Account, api, date, monthRange, today, useGet, useSend } from '../../lib/api';

const TYPES: [string, string][] = [
  ['asset', 'Assets'],
  ['liability', 'Liabilities'],
  ['equity', 'Equity'],
  ['income', 'Income'],
  ['expense', 'Expenses'],
];
const GROUPS: Record<string, [string, string][]> = {
  asset: [
    ['bank', 'Bank, M-Pesa or cash'],
    ['current', 'Current asset'],
    ['fixed', 'Fixed asset'],
  ],
  liability: [
    ['current', 'Current liability'],
    ['long-term', 'Long-term liability'],
  ],
  equity: [['equity', 'Equity']],
  income: [
    ['operating', 'Sales and services'],
    ['other', 'Other income'],
  ],
  expense: [
    ['operating', 'Running costs'],
    ['cost-of-sales', 'Cost of sales'],
  ],
};
function Edit({ a, onClose }: { a?: Account; onClose: () => void }) {
  const [code, setCode] = useState(a?.code ?? ''),
    [name, setName] = useState(a?.name ?? ''),
    [type, setType] = useState(a?.type ?? 'expense'),
    [sub, setSub] = useState(a?.subtype ?? 'operating'),
    [active, setActive] = useState(a?.is_active ?? true);
  const send = useSend(
    () =>
      a ? api('PATCH', `/accounts/${a.id}`, { name, isActive: active }) : api('POST', '/accounts', { code, name, type, subtype: sub }),
    onClose,
  );
  return (
    <Dialog title={a ? 'Edit account' : 'New account'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Name" value={name} set={setName} required />
        {!a ? (
          <div className="grid2">
            <Text label="Code" value={code} set={setCode} required />
            <Select
              label="Type"
              value={type}
              set={(v) => {
                setType(v);
                setSub(GROUPS[v][0][0]);
              }}
              options={TYPES}
            />
            <Select label="Group" value={sub} set={setSub} options={GROUPS[type]} />
          </div>
        ) : (
          !a.system_key && (
            <label className="check">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Available for new transactions
            </label>
          )
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save account
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function Accounts() {
  const q = useGet<Account[]>('/accounts'),
    list = useList('code', 'asc', ['type', 'state']),
    [editing, setEditing] = useState<Account | 'new' | null>(null),
    edit = useCanEdit('accounting');
  return (
    <Page
      title="Accounts"
      actions={
        edit && (
          <button className="primary" onClick={() => setEditing('new')}>
            New account
          </button>
        )
      }
    >
      <Filters list={list} find="Name or code">
        <Pick list={list} k="type" label="Type" all="All" options={TYPES} />
        <Pick
          list={list}
          k="state"
          label="Show"
          all="All"
          options={[
            ['used', 'With a balance'],
            ['off', 'Switched off'],
          ]}
        />
      </Filters>
      <Load q={q}>
        {(every) => {
          const want = list.get('q').toLowerCase(),
            state = list.get('state'),
            all = every.filter(
              (a) =>
                `${a.code} ${a.name}`.toLowerCase().includes(want) &&
                (!list.get('type') || a.type === list.get('type')) &&
                (!state || (state === 'off' ? !a.is_active : /[1-9]/.test(a.balance ?? ''))),
            );
          return !all.length ? (
            <NoMatch list={list} />
          ) : (
            <div className="scroll">
              <table className="grouped">
                {TYPES.filter(([t]) => all.some((a) => a.type === t)).map(([t, l]) => (
                  <tbody key={t}>
                    <tr className="group">
                      <th colSpan={4}>{l}</th>
                    </tr>
                    {all
                      .filter((a) => a.type === t)
                      .map((a) => (
                        <tr key={a.id}>
                          <td className="code num">{a.code}</td>
                          <td className="c-top">
                            <Link to={`/accounts/${a.id}`}>{a.name}</Link> {!a.is_active && <Badge s={['Off', 'plain']} />}
                          </td>
                          <td className="r">
                            <Money v={a.balance} />
                          </td>
                          <td className="r">
                            {edit && (
                              <button className="quiet" onClick={() => setEditing(a)}>
                                Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                ))}
              </table>
            </div>
          );
        }}
      </Load>
      {editing && <Edit a={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}
export function AccountLedger() {
  const { id } = useParams(),
    [params] = useSearchParams();
  const [from, setFrom] = useState(params.get('from') ?? monthRange(-11).from),
    [to, setTo] = useState(params.get('to') ?? today());
  const q = useGet(from && to ? `/reports/account/${id}?from=${from}&to=${to}` : null);
  return (
    <Page title={q.data ? `${q.data.account.code} ${q.data.account.name}` : 'Account'}>
      <div className="filters">
        <Text label="From" type="date" value={from} set={setFrom} />
        <Text label="To" type="date" value={to} set={setTo} />
      </div>
      <Load q={q}>
        {(d) => (
          <Paged key={`${from}${to}`} rows={d.rows as any[]}>
            {(rows, at) => (
              <div className="scroll">
                <Stack top={2} amount={5}>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Entry</th>
                      <th>Description</th>
                      <th className="r">Debit</th>
                      <th className="r">Credit</th>
                      <th className="r">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {at.first && (
                      <tr>
                        <td colSpan={5}>Opening balance</td>
                        <td className="r">
                          <Money v={d.opening} />
                        </td>
                      </tr>
                    )}
                    {rows.map((r: any, i: number) => (
                      <tr key={i}>
                        <td>{date(r.entry_date)}</td>
                        <td>
                          <Link to={`/journal/${r.entry_id}`}>{r.entry_no}</Link>
                        </td>
                        <td>{r.memo}</td>
                        <td className="r">{/[1-9]/.test(r.debit) && <Money v={r.debit} />}</td>
                        <td className="r">{/[1-9]/.test(r.credit) && <Money v={r.credit} />}</td>
                        <td className="r">
                          <Money v={r.balance} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {at.last && (
                    <tfoot>
                      <tr className="total">
                        <td colSpan={5}>Closing balance</td>
                        <td className="r">
                          <Money v={d.closing} />
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </Stack>
              </div>
            )}
          </Paged>
        )}
      </Load>
    </Page>
  );
}
