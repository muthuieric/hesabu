import { useState } from 'react';
import { Badge, Load, Money, Page, Paged, Problem } from '../../components/ui';
import { api, date, download, today, trim, useGet, useSend } from '../../lib/api';
import { AskLeave, LEAVE } from './Leave';

const ANSWER: Record<string, [string, string]> = {
  waiting: ['Waiting', 'warn'],
  approved: ['Approved', 'good'],
  declined: ['Declined', 'bad'],
  cancelled: ['Cancelled', 'plain'],
};
const month = (d: string) =>
  new Date(`${d.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** What someone on the payroll sees about themselves, and nobody else. */
export function Mine() {
  const q = useGet(`/mine?today=${today()}`),
    [asking, setAsking] = useState(false),
    cancel = useSend((id: string) => api('POST', `/mine/leave/${id}/cancel`)),
    pdf = useSend((s: any) => download(`/mine/payslips/${s.id}`, `payslip-${s.period.slice(0, 7)}.pdf`));
  return (
    <Page
      title="My leave and payslips"
      actions={
        q.data?.leave && (
          <button className="primary" onClick={() => setAsking(true)}>
            Ask for leave
          </button>
        )
      }
    >
      <Load q={q}>
        {(d) => (
          <>
            {d.leave && (
              <>
                <dl className="tiles">
                  <div>
                    <dt>Days left</dt>
                    <dd className={`num${d.leave.balance.startsWith('-') ? ' neg' : ''}`}>{trim(d.leave.balance)}</dd>
                  </div>
                  <div>
                    <dt>Taken</dt>
                    <dd className="num">{trim(d.leave.taken)}</dd>
                  </div>
                  <div>
                    <dt>Days a year</dt>
                    <dd className="num">{trim(d.leave.year)}</dd>
                  </div>
                </dl>
                <section className="after">
                  <h2>Leave you asked for</h2>
                  <Problem error={cancel.error} />
                  {d.requests.length === 0 ? (
                    <p className="muted">Nothing yet. When you ask, whoever runs payroll sees it and answers here.</p>
                  ) : (
                    <Paged rows={d.requests as any[]}>
                      {(rows) => (
                        <div className="scroll">
                          <table>
                            <thead>
                              <tr>
                                <th>Dates</th>
                                <th>Kind</th>
                                <th className="r">Days</th>
                                <th>Answer</th>
                                <th>
                                  <span className="sr">Actions</span>
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((r) => (
                                <tr key={r.id}>
                                  <td>
                                    {date(r.starts)}
                                    {r.ends !== r.starts && ` to ${date(r.ends)}`}
                                  </td>
                                  <td>{LEAVE.find((x) => x[0] === r.kind)![1]}</td>
                                  <td className="r num">{trim(r.days)}</td>
                                  <td>
                                    <Badge s={ANSWER[r.status]} />
                                    {r.answer && <small>{r.answer}</small>}
                                  </td>
                                  <td className="r">
                                    {r.status === 'waiting' && (
                                      <button
                                        className="quiet"
                                        disabled={cancel.isPending}
                                        onClick={() => window.confirm('Take back this request?') && cancel.mutate(r.id)}
                                      >
                                        Take back
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </Paged>
                  )}
                </section>
              </>
            )}
            <section className="after">
              <h2>Payslips</h2>
              <Problem error={pdf.error} />
              {d.payslips.length === 0 ? (
                <p className="muted">Your payslips appear here once a month's payroll is posted.</p>
              ) : (
                <Paged rows={d.payslips as any[]}>
                  {(rows) => (
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Month</th>
                            <th className="r">Gross pay</th>
                            <th className="r">Take home</th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((s) => (
                            <tr key={s.id}>
                              <td>{month(s.period)}</td>
                              <td className="r">
                                <Money v={s.gross} />
                              </td>
                              <td className="r">
                                <b>
                                  <Money v={s.net} />
                                </b>
                              </td>
                              <td className="r">
                                <button className="quiet" disabled={pdf.isPending} onClick={() => pdf.mutate(s)}>
                                  Download
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Paged>
              )}
            </section>
            {asking && <AskLeave left={d.leave.balance} onClose={() => setAsking(false)} />}
          </>
        )}
      </Load>
    </Page>
  );
}
