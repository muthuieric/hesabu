import { useEffect, useState } from 'react';
import { Empty, LinkButton, Load, Page, Problem, Select, useAccounts, useCanEdit, useCanSee, useOrg } from '../../components/ui';
import { api, Decimal, isNumber, money, today, trim, useGet, useSend } from '../../lib/api';

interface Row {
  accountId: string;
  months: string[];
}
const short = (m: string) => new Date(`${m.slice(0, 7)}-02`).toLocaleDateString('en-GB', { month: 'short' });
export function Budgets() {
  const org = useOrg(),
    now = today(),
    y = Number(now.slice(0, 4)) - (Number(now.slice(5, 7)) >= org.fiscal_start_month ? 0 : 1),
    pad = String(org.fiscal_start_month).padStart(2, '0');
  const [year, setYear] = useState(String(y)),
    q = useGet<{ months: string[]; rows: Row[] }>(`/budgets?start=${year}-${pad}`);
  const reports = useCanSee('reports');
  return (
    <Page title="Budgets" actions={reports && <LinkButton to="/reports?r=budget">Compare with actual</LinkButton>}>
      <div className="filters">
        <Select
          label={org.fiscal_start_month === 1 ? 'Year' : 'Year starting in'}
          value={year}
          set={setYear}
          options={[y - 1, y, y + 1, y + 2].map((v) => [String(v), String(v)])}
        />
      </div>
      <Load q={q}>{(d) => <Grid key={year} start={`${year}-${pad}`} saved={d} />}</Load>
    </Page>
  );
}
function Grid({ start, saved }: { start: string; saved: { months: string[]; rows: Row[] } }) {
  const { all } = useAccounts(),
    edit = useCanEdit('accounting'),
    usable = all.filter((a) => (a.type === 'income' || a.type === 'expense') && a.is_active);
  const tidy = (r: Row[]) => r.map((x) => ({ ...x, months: x.months.map((m) => (Number(m) ? trim(m) : '')) }));
  const [rows, setRows] = useState<Row[]>(() => tidy(saved.rows)),
    [changed, setChanged] = useState(false);
  useEffect(() => {
    if (!changed) setRows(tidy(saved.rows));
  }, [saved]);
  const change = (r: Row[]) => {
    setChanged(true);
    setRows(r);
  };
  const save = useSend(
    () =>
      api('PUT', '/budgets', { start, rows: rows.map((r) => ({ accountId: r.accountId, months: r.months.map((m) => m.trim() || '0') })) }),
    () => setChanged(false),
  );
  const total = (r: Row) => r.months.reduce((s, m) => (isNumber(m) ? s.plus(m) : s), new Decimal(0)).toFixed(2),
    sorted = [...rows].sort((a, b) =>
      (all.find((x) => x.id === a.accountId)?.code ?? '').localeCompare(all.find((x) => x.id === b.accountId)?.code ?? ''),
    );
  const set = (id: string, months: string[]) => change(rows.map((r) => (r.accountId === id ? { ...r, months } : r)));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      {rows.length === 0 ? (
        <Empty>No budget for this year yet. {edit && 'Add the accounts you want to plan for.'}</Empty>
      ) : (
        <div className="scroll">
          <table className="budget">
            <thead>
              <tr>
                <th>Account</th>
                {saved.months.map((m) => (
                  <th key={m} className="r">
                    {short(m)}
                  </th>
                ))}
                <th className="r">Year</th>
                {edit && (
                  <th>
                    <span className="sr">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const name = all.find((a) => a.id === r.accountId)?.name;
                return (
                  <tr key={r.accountId}>
                    <td>{name}</td>
                    {r.months.map((m, i) => (
                      <td key={i}>
                        <input
                          className="r"
                          disabled={!edit}
                          aria-label={`${name}, ${short(saved.months[i])}`}
                          inputMode="decimal"
                          pattern="\s*\d*(\.\d{1,2})?\s*"
                          value={m}
                          onChange={(e) =>
                            set(
                              r.accountId,
                              r.months.map((x, j) => (j === i ? e.target.value : x)),
                            )
                          }
                        />
                      </td>
                    ))}
                    <td className="r num">{money(total(r))}</td>
                    {edit && (
                      <td className="nowrap">
                        <button
                          type="button"
                          className="quiet"
                          onClick={() =>
                            set(
                              r.accountId,
                              r.months.map(() => r.months[0]),
                            )
                          }
                        >
                          Copy first month across
                        </button>
                        <button type="button" className="quiet" onClick={() => change(rows.filter((x) => x.accountId !== r.accountId))}>
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <div className="filters">
          <Select
            label="Add an account"
            value=""
            required={false}
            placeholder="Choose…"
            set={(id) => id && change([...rows, { accountId: id, months: Array(12).fill('') }])}
            options={usable.filter((a) => !rows.some((r) => r.accountId === a.id)).map((a) => [a.id, `${a.code} ${a.name}`])}
          />
          <button className="primary" disabled={!changed || save.isPending}>
            Save budget
          </button>
          {changed ? <p>Not saved yet</p> : save.isSuccess && <p role="status">Budget saved</p>}
        </div>
      )}
      <Problem error={save.error} />
    </form>
  );
}
