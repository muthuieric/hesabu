import { useState } from 'react';
import { Empty, Load, Money, Page, Problem, Select, useOrg } from '../../components/ui';
import { download, today, useGet, useSend } from '../../lib/api';
export function P9() {
  const org = useOrg(),
    now = Number(today().slice(0, 4)),
    [year, setYear] = useState(String(today().slice(5, 7) < '03' ? now - 1 : now)),
    q = useGet<any[]>(`/payroll/p9?year=${year}`, true),
    get = useSend((e: any) => download(`/payroll/p9/${e.id}/pdf?year=${year}`, `p9-${year}-${e.staff_no}.pdf`));
  return (
    <Page title="P9 forms">
      <p className="muted lead">Give each employee theirs after the year ends. They need it to file their own return by 30 June.</p>
      <div className="filters">
        <Select
          label="Year"
          value={year}
          set={setYear}
          options={[now, now - 1, now - 2].filter((y) => y > 2024).map((y) => [String(y), String(y)])}
        />
      </div>
      <Problem error={get.error} />
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>No payroll was posted in {year}.</Empty>
          ) : (
            <>
              {(!org.tax_pin || rows.some((e) => !e.kra_pin)) && (
                <p className="notice warn">
                  {!org.tax_pin ? 'Add your business PIN under Settings. ' : ''}
                  {rows.some((e) => !e.kra_pin) && 'Some employees have no KRA PIN. Add it under Employees before the next payroll.'}
                </p>
              )}
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Employee</th>
                      <th>KRA PIN</th>
                      <th className="r">Months</th>
                      <th className="r">Gross pay</th>
                      <th className="r">Chargeable pay</th>
                      <th className="r">PAYE</th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((e) => (
                      <tr key={e.id}>
                        <td>
                          {e.name}
                          <small>{e.staff_no}</small>
                        </td>
                        <td>{e.kra_pin ?? <span className="late">Missing</span>}</td>
                        <td className="r num">{e.count}</td>
                        <td className="r">
                          <Money v={e.gross} />
                        </td>
                        <td className="r">
                          <Money v={e.chargeable} />
                        </td>
                        <td className="r">
                          <Money v={e.tax} />
                        </td>
                        <td className="r">
                          <button disabled={get.isPending} onClick={() => get.mutate(e)}>
                            Download P9
                          </button>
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
    </Page>
  );
}
