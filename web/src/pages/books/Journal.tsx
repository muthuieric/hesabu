import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  Empty,
  LinkButton,
  Load,
  Money,
  Page,
  Pager,
  Problem,
  Text,
  useAccounts,
  useCanEdit,
  VoidDialog,
  Stack,
} from '../../components/ui';
import { api, date, Decimal, isNumber, isWaiting, money, today, useGet, useSend } from '../../lib/api';

const SOURCE: Record<string, string> = {
  manual: 'Manual',
  invoice: 'Invoice',
  bill: 'Bill',
  payment: 'Payment',
  expense: 'Expense',
  credit_note: 'Credit note',
  supplier_credit: 'Supplier credit',
  asset: 'Asset',
  loan: 'Staff loan',
  till: 'Till',
  opening: 'Opening balances',
  payroll: 'Payroll',
};
export function Journal() {
  const list = useList('date', 'desc', ['source']),
    q = useGet(`/journal?${list.query.slice(1)}`, true),
    edit = useCanEdit('accounting');
  return (
    <Page
      title="Journal"
      actions={
        edit && (
          <LinkButton to="/journal/new" primary>
            New journal entry
          </LinkButton>
        )
      }
    >
      <Filters list={list} find="Entry number, description or amount" dates>
        <Pick list={list} k="source" label="Source" all="All" options={Object.entries(SOURCE)} />
      </Filters>
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            list.filtered ? (
              <NoMatch list={list} />
            ) : (
              <Empty>The journal is empty. Everything you post appears here automatically.</Empty>
            )
          ) : (
            <>
              <div className="scroll">
                <Stack top={2} amount={5}>
                  <thead>
                    <tr>
                      <Th list={list} k="number" date>
                        Entry
                      </Th>
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      <Th list={list} k="memo">
                        Description
                      </Th>
                      <Th list={list} k="source">
                        Source
                      </Th>
                      <Th list={list} k="by">
                        By
                      </Th>
                      <Th list={list} k="total" right>
                        Amount
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((e: any) => (
                      <tr key={e.id}>
                        <td>
                          <Link to={`/journal/${e.id}`}>{e.entry_no}</Link>
                        </td>
                        <td>{date(e.entry_date)}</td>
                        <td>
                          {e.memo} {e.reversed && <Badge s={['Reversed', 'plain']} />}
                        </td>
                        <td>{SOURCE[e.source_type]}</td>
                        <td>{e.created_by}</td>
                        <td className="r">
                          <Money v={e.total} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Stack>
              </div>
              <Pager {...d} size={list.size} set={list.turn} />
            </>
          )
        }
      </Load>
    </Page>
  );
}
export function JournalView() {
  const { id } = useParams(),
    q = useGet(`/journal/${id}`),
    edit = useCanEdit('accounting'),
    [rev, setRev] = useState(false),
    e = q.data;
  return (
    <Page
      title={e ? `Journal entry ${e.entry_no}` : 'Journal entry'}
      actions={
        edit && e?.source_type === 'manual' && !e.reversed && !e.reversal_of && <button onClick={() => setRev(true)}>Reverse</button>
      }
    >
      <Load q={q}>
        {(e) => (
          <>
            <p>
              {date(e.entry_date)}. {e.memo}. Recorded by {e.created_by}. {e.reversed && <Badge s={['Reversed', 'plain']} />}{' '}
              {e.reversal_of && <Link to={`/journal/${e.reversal_of}`}>See the original entry</Link>}
            </p>
            <div className="scroll">
              <Stack>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Details</th>
                    <th className="r">Debit</th>
                    <th className="r">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {e.lines.map((l: any) => (
                    <tr key={l.line_no}>
                      <td>
                        <Link to={`/accounts/${l.account_id}`}>
                          {l.code} {l.account}
                        </Link>
                      </td>
                      <td>{[l.contact, l.description].filter(Boolean).join(', ')}</td>
                      <td className="r">{/[1-9]/.test(l.debit) && <Money v={l.debit} />}</td>
                      <td className="r">{/[1-9]/.test(l.credit) && <Money v={l.credit} />}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="total">
                    <td colSpan={2}>Total</td>
                    {['debit', 'credit'].map((k) => (
                      <td key={k} className="r">
                        <Money v={e.lines.reduce((a: Decimal, l: any) => a.plus(l[k]), new Decimal(0)).toFixed(2)} />
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </Stack>
            </div>
          </>
        )}
      </Load>
      {rev && <VoidDialog verb="Reverse" what="entry" path={`/journal/${id}/reverse`} onClose={() => setRev(false)} />}
    </Page>
  );
}
let key = 0;
export function JournalNew() {
  const nav = useNavigate(),
    { manual } = useAccounts();
  const blank = () => ({ key: ++key, accountId: '', description: '', debit: '', credit: '' });
  const [d, setD] = useState(today()),
    [memo, setMemo] = useState(''),
    [lines, setLines] = useState(() => [blank(), blank()]);
  const patch = (k: number, p: object) => setLines(lines.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const total = (k: 'debit' | 'credit') => lines.reduce((a, l) => (isNumber(l[k]) ? a.plus(l[k]) : a), new Decimal(0));
  const gap = total('debit').minus(total('credit'));
  const send = useSend(
    () =>
      api('POST', '/journal', {
        date: d,
        memo,
        lines: lines
          .filter((l) => l.accountId)
          .map((l) => ({
            accountId: l.accountId,
            description: l.description,
            debit: l.debit.trim() || '0',
            credit: l.credit.trim() || '0',
          })),
      }),
    (r) => nav(isWaiting(r) ? '/approvals' : `/journal/${r.id}`, { replace: true }),
  );
  return (
    <Page title="New journal entry">
      <form
        className="editor"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p className="muted">
          Use this for opening balances, owner's capital, depreciation and corrections. Invoices, bills, payments and expenses post
          themselves.
        </p>
        <div className="grid4">
          <Text label="Date" type="date" value={d} set={setD} required />
          <Text label="Description" value={memo} set={setMemo} required />
        </div>
        <div className="scroll">
          <table className="lines">
            <thead>
              <tr>
                <th>Account</th>
                <th>Details</th>
                <th className="r">Debit</th>
                <th className="r">Credit</th>
                <th>
                  <span className="sr">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.key}>
                  <td>
                    <select
                      aria-label={`Line ${i + 1} account`}
                      required
                      value={l.accountId}
                      onChange={(e) => patch(l.key, { accountId: e.target.value })}
                    >
                      <option value="">Choose…</option>
                      {manual.map(([v, n]) => (
                        <option key={v} value={v}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      aria-label={`Line ${i + 1} details`}
                      value={l.description}
                      onChange={(e) => patch(l.key, { description: e.target.value })}
                    />
                  </td>
                  {(['debit', 'credit'] as const).map((k) => (
                    <td key={k}>
                      <input
                        className="r"
                        aria-label={`Line ${i + 1} ${k}`}
                        inputMode="decimal"
                        pattern="\s*\d+(\.\d{1,2})?\s*"
                        title="An amount like 1500.00, without commas"
                        value={l[k]}
                        onChange={(e) => patch(l.key, { [k]: e.target.value, [k === 'debit' ? 'credit' : 'debit']: '' })}
                      />
                    </td>
                  ))}
                  <td>
                    <button
                      type="button"
                      className="quiet"
                      disabled={lines.length <= 2}
                      aria-label={`Remove line ${i + 1}`}
                      onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
                    >
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total">
                <td colSpan={2}>Total</td>
                <td className="r num">{money(total('debit').toFixed(2))}</td>
                <td className="r num">{money(total('credit').toFixed(2))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <button type="button" onClick={() => setLines([...lines, blank()])}>
          Add line
        </button>
        {!gap.isZero() && (
          <p className="notice warn" role="status">
            Out of balance by {money(gap.abs().toFixed(2))}. Debits and credits must be equal.
          </p>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending || !gap.isZero() || total('debit').isZero()}>
            Post entry
          </button>
        </div>
      </form>
    </Page>
  );
}
