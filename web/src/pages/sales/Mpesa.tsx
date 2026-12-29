import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Dialog, Empty, Load, Money, Page, Paged, Problem, Select, useCanEdit } from '../../components/ui';
import { api, date, money, useGet, useSend } from '../../lib/api';

export function MpesaReceipts() {
  const q = useGet('/mpesa/receipts'),
    edit = useCanEdit('sales'),
    [picked, setPicked] = useState<any>(null);
  const dismiss = useSend((id: string) => api('POST', `/mpesa/receipts/${id}/dismiss`));
  return (
    <Page title="M-Pesa payments">
      <Problem error={dismiss.error} />
      <Load q={q}>
        {(d) => (
          <>
            <section>
              <h2>Needs your attention</h2>
              {d.waiting.length === 0 ? (
                <Empty>Nothing is waiting. Payments that quote an invoice number are recorded by themselves.</Empty>
              ) : (
                <Paged rows={d.waiting as any[]}>
                  {(rows) => (
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Receipt</th>
                            <th>From</th>
                            <th>They typed</th>
                            <th className="r">Amount</th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r: any) => (
                            <tr key={r.id}>
                              <td>{date(r.received_on)}</td>
                              <td>
                                {r.trans_id.startsWith('PENDING') ? 'Number to follow' : r.trans_id}
                                {r.note && <small className="late">{r.note}</small>}
                              </td>
                              <td>{r.payer}</td>
                              <td>{r.reference}</td>
                              <td className="r">
                                <Money v={r.amount} />
                              </td>
                              <td className="r nowrap">
                                {edit && (
                                  <>
                                    <button className="primary" onClick={() => setPicked(r)}>
                                      Set against invoice
                                    </button>
                                    <button
                                      className="quiet"
                                      onClick={() =>
                                        window.confirm(
                                          'Dismiss this? Do so only if it is already in your books, or you will record it from the statement in Banking.',
                                        ) && dismiss.mutate(r.id)
                                      }
                                    >
                                      Dismiss
                                    </button>
                                  </>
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
            <section className="after">
              <h2>Recorded</h2>
              {d.recent.length === 0 ? (
                <Empty>
                  No M-Pesa payments have come in yet. <Link to="/connections">Check the connection</Link>
                </Empty>
              ) : (
                <Paged rows={d.recent as any[]}>
                  {(rows) => (
                    <div className="scroll">
                      <table>
                        <tbody>
                          {rows.map((r: any) => (
                            <tr key={r.id}>
                              <td>{date(r.received_on)}</td>
                              <td>{r.trans_id.startsWith('PENDING') ? 'Number to follow' : r.trans_id}</td>
                              <td>{r.contact}</td>
                              <td>
                                {r.number} {r.status === 'void' && <Badge s={['Void', 'plain']} />}
                              </td>
                              <td className="r">
                                <Money v={r.amount} />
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
      </Load>
      {picked && <Allocate r={picked} onClose={() => setPicked(null)} />}
    </Page>
  );
}
function Allocate({ r, onClose }: { r: any; onClose: () => void }) {
  const q = useGet('/documents?kind=invoice&status=open&size=500'),
    [id, setId] = useState('');
  const send = useSend(() => api('POST', `/mpesa/receipts/${r.id}/allocate`, { documentId: id }), onClose);
  return (
    <Dialog title={`${money(r.amount)} from ${r.payer ?? 'M-Pesa'}`} onClose={onClose}>
      <Load q={q}>
        {(d) => {
          const fit = d.rows.filter((x: any) => Number(x.balance) >= Number(r.amount));
          return (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send.mutate(undefined);
              }}
            >
              {fit.length === 0 ? (
                <p>No unpaid invoice is large enough. If this covers several invoices, dismiss it and use Payments received.</p>
              ) : (
                <Select
                  label="Invoice"
                  value={id}
                  set={setId}
                  placeholder="Choose…"
                  options={fit.map((x: any) => [x.id, `${x.number}, ${x.contact}, ${money(x.balance)} left`])}
                />
              )}
              <Problem error={send.error} />
              <div className="form-actions">
                <button className="primary" disabled={!id || send.isPending}>
                  Record payment
                </button>
              </div>
            </form>
          );
        }}
      </Load>
    </Dialog>
  );
}
