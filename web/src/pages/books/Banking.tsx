import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import { Dialog, Empty, Load, Money, Page, Pager, Problem, Select, Text, useAccounts, useCanEdit, useOrg } from '../../components/ui';
import { api, date, Decimal, money, today, useGet, useSend } from '../../lib/api';
import { convert, guess, Mapping, readTable, Table } from '../../lib/statement';

export function Banking() {
  const q = useGet<any[]>('/banking');
  return (
    <Page title="Banking">
      <Load q={q}>
        {(rows) => (
          <div className="scroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>To review</th>
                  <th>Statement up to</th>
                  <th>Reconciled up to</th>
                  <th className="r">Balance in your books</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
                    <td className="c-top">
                      <Link to={`/banking/${a.id}`}>{a.name}</Link>
                    </td>
                    <td className="c-more">
                      {a.unmatched ? (
                        <b>
                          {a.unmatched} {a.unmatched === 1 ? 'line' : 'lines'}
                        </b>
                      ) : a.last_line ? (
                        'All done'
                      ) : (
                        'No statement yet'
                      )}
                    </td>
                    <td className="c-no">{a.last_line && date(a.last_line)}</td>
                    <td className="c-no">{a.reconciled_to ? date(a.reconciled_to) : 'Never'}</td>
                    <td className="r c-amt">
                      <Money v={a.balance} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Load>
      <p className="muted after">
        Import a statement, match each line to your books, then reconcile to prove that both agree. Add more bank accounts under{' '}
        <Link to="/accounts">Accounts</Link>.
      </p>
    </Page>
  );
}

const TABS: [string, string][] = [
  ['unmatched', 'To review'],
  ['reconcile', 'Reconcile'],
  ['matched', 'History'],
];
const PAST: [string, string][] = [
  ['matched', 'Matched lines'],
  ['ignored', 'Ignored lines'],
  ['imports', 'Imported files'],
];
export function BankAccount() {
  const { id } = useParams(),
    [params, setParams] = useSearchParams(),
    edit = useCanEdit('banking');
  const tab = params.get('tab') ?? 'unmatched',
    all = useGet<any[]>('/banking'),
    a = all.data?.find((x) => x.id === id);
  const past = PAST.some((p) => p[0] === tab);
  const [importing, setImporting] = useState(false),
    [note, setNote] = useState('');
  return (
    <Page
      title={a?.name ?? 'Banking'}
      actions={
        edit && (
          <button
            className="primary"
            onClick={() => {
              setNote('');
              setImporting(true);
            }}
          >
            Import statement
          </button>
        )
      }
    >
      {note && (
        <p className="notice good" role="status">
          {note}
        </p>
      )}
      <div className="tabs" role="group" aria-label="View">
        {TABS.map(([v, l]) => (
          <button key={v} aria-pressed={v === tab || (v === 'matched' && past)} onClick={() => setParams({ tab: v })}>
            {l}
            {v === 'unmatched' && a?.unmatched ? ` (${a.unmatched})` : ''}
          </button>
        ))}
      </div>
      {past && (
        <div className="filters inline">
          <Select label="Show" value={tab} set={(v) => setParams({ tab: v })} options={PAST} />
        </div>
      )}
      {tab === 'reconcile' ? (
        <Reconcile id={id!} />
      ) : tab === 'imports' ? (
        <Imports id={id!} />
      ) : (
        <StatementLines key={tab} id={id!} status={tab} />
      )}
      {importing && (
        <Import
          id={id!}
          onClose={() => setImporting(false)}
          done={(m) => {
            setImporting(false);
            setNote(m);
            setParams({ tab: 'unmatched' });
          }}
        />
      )}
    </Page>
  );
}

function Import({ id, onClose, done }: { id: string; onClose: () => void; done: (m: string) => void }) {
  const [file, setFile] = useState<{ name: string; table: Table } | null>(null),
    [map, setMap] = useState<Mapping | null>(null),
    [bad, setBad] = useState('');
  const result = useMemo(() => (file && map ? convert(file.table, map) : null), [file, map]);
  const read = async (f?: File) => {
    setBad('');
    setFile(null);
    if (!f) return;
    if (/\.(xlsx?|pdf)$/i.test(f.name)) return setBad('Save the statement as CSV first. In Excel or LibreOffice: File, Save As, CSV.');
    try {
      const table = readTable(await f.text());
      setFile({ name: f.name, table });
      setMap(guess(table));
    } catch (e: any) {
      setBad(e.message);
    }
  };
  const send = useSend(
    () => api('POST', `/banking/${id}/import`, { filename: file!.name.slice(0, 200), rows: result!.rows }),
    (r) =>
      done(
        `${r.added} new ${r.added === 1 ? 'line' : 'lines'} imported.${r.repeats ? ` ${r.repeats} were already here.` : ''}${r.beforeReconciled ? ` ${r.beforeReconciled} fall in a period you already reconciled, so they were left out.` : ''}`,
      ),
  );
  const cols: [string, string][] = file?.table.headers.map((h, i) => [String(i), h]) ?? [];
  const col = (label: string, k: keyof Mapping, optional = false) => (
    <Select
      label={label}
      value={String(map![k])}
      set={(v) => setMap({ ...map!, [k]: Number(v) })}
      options={optional ? [['-1', 'None'], ...cols] : cols}
      placeholder={Number(map![k]) < 0 && !optional ? 'Choose…' : undefined}
    />
  );
  const ready = map && map.date >= 0 && (map.mode === 'split' ? map.moneyIn >= 0 && map.moneyOut >= 0 : map.amount >= 0);
  const add = (positive: boolean) =>
    result!.rows
      .reduce((s, r) => (r.amount.startsWith('-') !== positive ? s.plus(r.amount) : s), new Decimal(0))
      .abs()
      .toFixed(2);
  return (
    <Dialog title="Import statement" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="field">
          <label htmlFor="csv">M-Pesa or bank statement, as a CSV file</label>
          <input id="csv" type="file" accept=".csv,text/csv,.xlsx,.xls,.pdf" onChange={(e) => read(e.target.files?.[0])} />
        </div>
        {bad && (
          <p className="notice bad" role="alert">
            {bad}
          </p>
        )}
        {file && map && result && (
          <>
            <div className="grid2">
              {col('Date', 'date')}
              {col('Description', 'description')}
              {col('Receipt or reference', 'reference', true)}
              <Select
                label="Amounts are in"
                value={map.mode}
                set={(v) => setMap({ ...map, mode: v as 'split' | 'signed' })}
                options={[
                  ['split', 'Two columns, in and out'],
                  ['signed', 'One column, minus means out'],
                ]}
              />
              {map.mode === 'split' ? (
                <>
                  {col('Money in', 'moneyIn')}
                  {col('Money out', 'moneyOut')}
                </>
              ) : (
                col('Amount', 'amount')
              )}
              <Select
                label="Dates like 03/04 mean"
                value={map.order}
                set={(v) => setMap({ ...map, order: v as 'dmy' | 'mdy' })}
                options={[
                  ['dmy', '3 April'],
                  ['mdy', '4 March'],
                ]}
              />
            </div>
            {ready && (
              <>
                <p>
                  <b>{result.rows.length} transactions.</b> Money in {money(add(true))}, money out {money(add(false))}.
                  {result.skipped ? ` ${result.skipped} rows skipped (failed, zero or totals).` : ''}
                </p>
                {result.problems.length > 0 && (
                  <p className="notice bad">
                    {result.problems.length} {result.problems.length === 1 ? 'row cannot' : 'rows cannot'} be read. {result.problems[0]}.
                    Check the columns above.
                  </p>
                )}
                <div className="scroll">
                  <table className="small">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Description</th>
                        <th className="r">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.slice(0, 5).map((r, i) => (
                        <tr key={i}>
                          <td className="nowrap">{date(r.date)}</td>
                          <td>
                            {r.description}
                            <small>{r.reference}</small>
                          </td>
                          <td className="r">
                            <Money v={r.amount} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={!ready || !result?.rows.length || result.problems.length > 0 || send.isPending}>
            Import{result?.rows.length ? ` ${result.rows.length} lines` : ''}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function StatementLines({ id, status }: { id: string; status: string }) {
  const list = useList('date', 'asc', ['side']),
    page = list.page,
    edit = useCanEdit('banking'),
    review = status === 'unmatched';
  const q = useGet(`/banking/${id}/lines?status=${status}${list.query}`, true);
  const [picked, setPicked] = useState<string[]>([]),
    [recording, setRecording] = useState<any[] | null>(null);
  const refresh = () => setPicked([]);
  const match = useSend((pairs: object[]) => api('POST', '/banking/match', { pairs }), refresh);
  const pay = useSend(
    (v: { id: string; d: any; amount: string }) =>
      api('POST', `/banking/lines/${v.id}/pay`, {
        contactId: v.d.contactId,
        allocations: [{ documentId: v.d.id, amount: v.amount.replace('-', '') }],
      }),
    refresh,
  );
  const act = useSend((v: { id: string; what: string }) => api('POST', `/banking/lines/${v.id}/${v.what}`), refresh);
  const again = useSend(
    (v: { id: string; b: any }) =>
      api('POST', '/banking/categorise', { lineIds: [v.id], accountId: v.b.accountId, taxRateId: v.b.taxRateId }),
    refresh,
  );
  const busy = again.isPending || match.isPending || pay.isPending || act.isPending;
  return (
    <>
      <Filters list={list} find="Words, code or amount" dates>
        <Pick
          list={list}
          k="side"
          label="Money"
          all="In and out"
          options={[
            ['in', 'Money in'],
            ['out', 'Money out'],
          ]}
        />
      </Filters>
      <Load q={q}>
        {(d) => {
          if (!d.rows.length)
            return page <= 1 && list.filtered ? (
              <NoMatch list={list} />
            ) : page > 1 ? (
              <Empty>
                Nothing left on this page.{' '}
                <button className="link" onClick={() => list.set({ page: '' })}>
                  Go to the first page
                </button>
              </Empty>
            ) : (
              <Empty>
                {review
                  ? 'Nothing to review. Import a statement to continue.'
                  : status === 'matched'
                    ? 'Nothing is matched yet.'
                    : 'Nothing is ignored.'}
              </Empty>
            );
          const found = d.rows.filter((r: any) => r.record),
            chosen = d.rows.filter((r: any) => picked.includes(r.id));
          return (
            <>
              <Problem error={match.error ?? pay.error ?? act.error ?? again.error} />
              {review && edit && (
                <div className="bulk">
                  <span>
                    {chosen.length ? `${chosen.length} selected` : 'Select several lines to record them together, such as M-Pesa charges.'}
                  </span>
                  {chosen.length > 0 && (
                    <button disabled={busy} onClick={() => setRecording(chosen)}>
                      Record selected
                    </button>
                  )}
                  {found.length > 1 && (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => match.mutate(found.map((r: any) => ({ bankLineId: r.id, journalLineIds: [r.record.id] })))}
                    >
                      Match all {found.length} found in your books
                    </button>
                  )}
                </div>
              )}
              <div className="scroll">
                <table className="bank">
                  <thead>
                    <tr>
                      {review && edit && (
                        <th>
                          <input
                            type="checkbox"
                            aria-label="Select all"
                            checked={chosen.length === d.rows.length}
                            onChange={(e) => setPicked(e.target.checked ? d.rows.map((r: any) => r.id) : [])}
                          />
                        </th>
                      )}
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      <Th list={list} k="description">
                        Statement says
                      </Th>
                      <Th list={list} k="amount" right>
                        Amount
                      </Th>
                      <th>{review ? 'What it is' : status === 'matched' ? 'Matched to' : ''}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r: any) => (
                      <tr key={r.id}>
                        {review && edit && (
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${r.description}`}
                              checked={picked.includes(r.id)}
                              onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))}
                            />
                          </td>
                        )}
                        <td className="nowrap">{date(r.line_date)}</td>
                        <td>
                          {r.description}
                          <small>{r.reference}</small>
                        </td>
                        <td className="r">
                          <Money v={r.amount} />
                        </td>
                        <td className="what">
                          {review ? (
                            edit && (
                              <>
                                {r.record ? (
                                  <div>
                                    <p>
                                      Already in your books: {r.record.memo}, {date(r.record.entry_date)}
                                    </p>
                                    <button
                                      className="primary"
                                      disabled={busy}
                                      onClick={() => match.mutate([{ bankLineId: r.id, journalLineIds: [r.record.id] }])}
                                    >
                                      Match
                                    </button>
                                  </div>
                                ) : (
                                  r.likely && (
                                    <div>
                                      <p>
                                        Looks like {r.documents[0].number}, {r.documents[0].contact}
                                        {r.documents[0].balance !== r.amount.replace('-', '') &&
                                          ` (${money(r.documents[0].balance)} left to pay)`}
                                      </p>
                                      <button
                                        className="primary"
                                        disabled={busy}
                                        onClick={() => pay.mutate({ id: r.id, d: r.documents[0], amount: r.amount })}
                                      >
                                        Record payment
                                      </button>
                                    </div>
                                  )
                                )}
                                {!r.record && r.before && (
                                  <div>
                                    <p>{r.before.name}, as last time</p>
                                    <button className="primary" disabled={busy} onClick={() => again.mutate({ id: r.id, b: r.before })}>
                                      Record
                                    </button>
                                  </div>
                                )}
                                <div className="other">
                                  {!r.record && r.documents.length > (r.likely ? 1 : 0) && (
                                    <select
                                      aria-label={`Payment for ${r.description}`}
                                      value=""
                                      disabled={busy}
                                      onChange={(e) => {
                                        const doc = r.documents.find((x: any) => x.id === e.target.value);
                                        if (window.confirm(`Record this as a payment for ${doc.number}, ${doc.contact}?`))
                                          pay.mutate({ id: r.id, d: doc, amount: r.amount });
                                      }}
                                    >
                                      <option value="">Payment for…</option>
                                      {r.documents.map((x: any) => (
                                        <option key={x.id} value={x.id}>
                                          {x.number}, {x.contact}, {money(x.balance)}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                  <button disabled={busy} onClick={() => setRecording([r])}>
                                    Something else
                                  </button>
                                  <button className="quiet" disabled={busy} onClick={() => act.mutate({ id: r.id, what: 'ignore' })}>
                                    Ignore
                                  </button>
                                </div>
                              </>
                            )
                          ) : (
                            <div>
                              <p>{r.matched_to}</p>
                              {edit && (
                                <button
                                  className="quiet"
                                  disabled={busy}
                                  onClick={() => act.mutate({ id: r.id, what: status === 'matched' ? 'unmatch' : 'restore' })}
                                >
                                  {status === 'matched' ? 'Undo match' : 'Restore'}
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager
                {...d}
                size={list.size}
                set={(n, size) => {
                  list.turn(n, size);
                  setPicked([]);
                }}
              />
              {recording && (
                <Record
                  bank={id}
                  lines={recording}
                  onClose={() => {
                    setRecording(null);
                    setPicked([]);
                  }}
                />
              )}
            </>
          );
        }}
      </Load>
    </>
  );
}

function Record({ bank, lines, onClose }: { bank: string; lines: any[]; onClose: () => void }) {
  const { all } = useAccounts(),
    rates = useGet<{ id: string; name: string }[]>('/tax-rates');
  const [accountId, setAccount] = useState(''),
    [tax, setTax] = useState('');
  const out = lines.every((l) => l.amount.startsWith('-')),
    a = all.find((x) => x.id === accountId);
  const spending = out && a && !a.system_key && (a.type === 'expense' || (a.type === 'asset' && a.subtype !== 'bank'));
  const total = lines.reduce((s, l) => s.plus(l.amount), new Decimal(0)).toFixed(2);
  const GROUPS: [string, (x: any) => boolean][] = [
    ['Expenses', (x) => x.type === 'expense'],
    ['Income', (x) => x.type === 'income'],
    ['Transfer to or from', (x) => x.subtype === 'bank'],
    ['Owner and equity', (x) => x.type === 'equity'],
    ['Loans and liabilities', (x) => x.type === 'liability'],
    ['Other assets', (x) => x.type === 'asset' && x.subtype !== 'bank' && x.system_key !== 'stock'],
  ];
  const order = out ? GROUPS : [GROUPS[1], GROUPS[2], GROUPS[3], GROUPS[4], GROUPS[0], GROUPS[5]];
  const send = useSend(
    () => api('POST', '/banking/categorise', { lineIds: lines.map((l) => l.id), accountId, taxRateId: spending && tax ? tax : null }),
    onClose,
  );
  return (
    <Dialog title={lines.length === 1 ? 'Record this line' : `Record ${lines.length} lines`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          {lines.length === 1 ? `${lines[0].description}, ` : 'Total '}
          <Money v={total} />
        </p>
        <div className="field">
          <label htmlFor="acc">What was it?</label>
          <select id="acc" required value={accountId} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Choose…</option>
            {order.map(([l, f]) => (
              <optgroup key={l} label={l}>
                {all
                  .filter((x) => x.is_active && !['receivable', 'payable', 'stock'].includes(x.system_key ?? '') && x.id !== bank && f(x))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} {x.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
        {spending && (
          <Select
            label="VAT in this amount"
            value={tax}
            set={setTax}
            options={(rates.data ?? []).map((r) => [r.id, r.name])}
            placeholder="No VAT"
            required={false}
          />
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Record and match
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Reconcile({ id }: { id: string }) {
  const org = useOrg(),
    edit = useCanEdit('banking'),
    [on, setOn] = useState(today()),
    [balance, setBalance] = useState(''),
    [picked, setPicked] = useState<string[]>([]);
  const q = useGet(on ? `/banking/${id}/reconcile?date=${on}` : null),
    out = useGet<{ waiting: any[]; byHand: any[] }>(`/banking/${id}/outstanding`);
  const typed = balance.replace(/,/g, '').trim(),
    ok = /^-?\d+(\.\d{1,2})?$/.test(typed);
  const save = useSend(
    () => api('POST', `/banking/${id}/reconcile`, { date: on, balance: typed }),
    () => setBalance(''),
  );
  const undo = useSend(() => api('POST', `/banking/${id}/reconcile/undo`));
  const tick = useSend(
    (v: { path: string; ids: string[] }) => api('POST', `/banking/${id}/${v.path}`, { journalLineIds: v.ids }),
    () => setPicked([]),
  );
  const waiting = out.data?.waiting.filter((w) => w.entry_date <= on) ?? [];
  return (
    <div className="settings">
      <section>
        <h2>Check against the statement</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <div className="grid2">
            <Text label="Statement end date" type="date" value={on} set={setOn} required />
            <Text label="Closing balance on the statement" value={balance} set={setBalance} inputMode="decimal" required />
          </div>
          <Load q={q}>
            {(d) => {
              const gap = ok ? new Decimal(typed).minus(d.cleared) : null;
              return (
                <>
                  <table>
                    <tbody>
                      <tr>
                        <td>Confirmed by the bank up to this date</td>
                        <td className="r">
                          <Money v={d.cleared} />
                        </td>
                      </tr>
                      <tr>
                        <td>Statement balance</td>
                        <td className="r">{ok && <Money v={new Decimal(typed).toFixed(2)} />}</td>
                      </tr>
                    </tbody>
                    <tfoot>
                      <tr className="total">
                        <td>Difference {org.currency}</td>
                        <td className="r">{gap && <Money v={gap.toFixed(2)} />}</td>
                      </tr>
                    </tfoot>
                  </table>
                  <p className="muted">
                    Your books show {money(d.ledger)} on this date. Records the bank has not confirmed explain any gap.
                  </p>
                  {d.unmatched > 0 && (
                    <p className="notice warn">
                      {d.unmatched} statement {d.unmatched === 1 ? 'line' : 'lines'} up to this date still{' '}
                      {d.unmatched === 1 ? 'needs' : 'need'} reviewing.
                    </p>
                  )}
                  <Problem error={save.error} />
                  {edit && (
                    <div className="form-actions">
                      <button className="primary" disabled={save.isPending || !gap?.isZero() || d.unmatched > 0}>
                        Finish reconciliation
                      </button>
                    </div>
                  )}
                </>
              );
            }}
          </Load>
        </form>
        {q.data?.history.length > 0 && (
          <>
            <h2>Finished</h2>
            <table>
              <tbody>
                {q.data.history.map((h: any, i: number) => (
                  <tr key={h.id}>
                    <td>
                      {date(h.end_date)}
                      <small>{h.user}</small>
                    </td>
                    <td className="r">
                      <Money v={h.balance} />
                    </td>
                    <td className="r">
                      {i === 0 && org.role === 'owner' && (
                        <button
                          className="quiet"
                          disabled={undo.isPending}
                          onClick={() => window.confirm('Reopen this period?') && undo.mutate(undefined)}
                        >
                          Undo
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Problem error={undo.error} />
          </>
        )}
      </section>
      <section>
        <h2>In your books, not confirmed by the bank</h2>
        <p className="muted">
          Usually these wait for the next statement. Tick off an opening balance here, or records in a cash account that has no statement.
        </p>
        <Load q={out}>
          {(o) => (
            <>
              {o.waiting.length > 0 && o.waiting[0].total > o.waiting.length && (
                <p className="notice">
                  Only the oldest {o.waiting.length} of {o.waiting[0].total} records are listed. The rest appear as you confirm these.
                </p>
              )}
              {waiting.length === 0 ? (
                <Empty small>Nothing is waiting up to this date.</Empty>
              ) : (
                <div className="scroll">
                  <table>
                    <tbody>
                      {waiting.map((w) => (
                        <tr key={w.id}>
                          {edit && (
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${w.memo}`}
                                checked={picked.includes(w.id)}
                                onChange={(e) => setPicked(e.target.checked ? [...picked, w.id] : picked.filter((x) => x !== w.id))}
                              />
                            </td>
                          )}
                          <td className="nowrap">{date(w.entry_date)}</td>
                          <td>
                            <Link to={`/journal/${w.entry_id}`}>{w.memo}</Link>
                          </td>
                          <td className="r">
                            <Money v={w.amount} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <Problem error={tick.error} />
              {picked.length > 0 && (
                <button disabled={tick.isPending} onClick={() => tick.mutate({ path: 'clear', ids: picked })}>
                  Tick off {picked.length}
                </button>
              )}
              {o.byHand.length > 0 && (
                <>
                  <h2>Ticked off by hand</h2>
                  <table>
                    <tbody>
                      {o.byHand.map((w) => (
                        <tr key={w.id}>
                          <td className="nowrap">{date(w.entry_date)}</td>
                          <td>{w.memo}</td>
                          <td className="r">
                            <Money v={w.amount} />
                          </td>
                          <td className="r">
                            {edit && (
                              <button className="quiet" onClick={() => tick.mutate({ path: 'unclear', ids: [w.id] })}>
                                Undo
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </>
          )}
        </Load>
      </section>
    </div>
  );
}

function Imports({ id }: { id: string }) {
  const q = useGet<any[]>(`/banking/${id}/imports`),
    edit = useCanEdit('banking'),
    undo = useSend((i: string) => api('DELETE', `/banking/imports/${i}`));
  return (
    <Load q={q}>
      {(rows) =>
        rows.length === 0 ? (
          <Empty small>No statements imported yet.</Empty>
        ) : (
          <>
            <Problem error={undo.error} />
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Imported</th>
                    <th className="r">Lines</th>
                    <th className="r">Matched</th>
                    <th>
                      <span className="sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.id}>
                      <td>{i.filename}</td>
                      <td>
                        {new Date(i.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                        <small>{i.user}</small>
                      </td>
                      <td className="r num">{i.lines}</td>
                      <td className="r num">{i.matched}</td>
                      <td className="r">
                        {edit && i.matched === 0 && (
                          <button className="quiet" onClick={() => window.confirm(`Remove ${i.filename}?`) && undo.mutate(i.id)}>
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )
      }
    </Load>
  );
}
