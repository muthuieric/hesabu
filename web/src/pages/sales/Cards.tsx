import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Dialog, Empty, Load, Money, Page, Paged, Pager, Problem, Select, useCanEdit } from '../../components/ui';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import { api, date, money, useGet, useSend } from '../../lib/api';

export function CardPayments() {
  const q = useGet('/cards'),
    edit = useCanEdit('sales'),
    [picked, setPicked] = useState<any>(null);
  const dismiss = useSend((id: string) => api('POST', `/cards/${id}/dismiss`));
  return (
    <Page title="Card payments">
      <Problem error={dismiss.error} />
      <Load q={q}>
        {(d) => (
          <>
            <section>
              <h2>Needs your attention</h2>
              {d.waiting.length === 0 ? (
                <Empty>Nothing is waiting. Card payments are recorded by themselves.</Empty>
              ) : (
                <Paged rows={d.waiting as any[]}>
                  {(rows) => (
                    <div className="scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>For</th>
                            <th>Customer</th>
                            <th className="r">Amount</th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r: any) => (
                            <tr key={r.id}>
                              <td>{date(r.paid_on)}</td>
                              <td>
                                {r.invoice}
                                {r.detail && <small className="late">{r.detail}</small>}
                              </td>
                              <td>{r.contact}</td>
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
                                      disabled={dismiss.isPending}
                                      onClick={() =>
                                        window.confirm(
                                          'Dismiss this? Do so only if you refunded it on Paystack, or it is already in your books.',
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
          </>
        )}
      </Load>
      <Recorded />
      {picked && <Allocate r={picked} onClose={() => setPicked(null)} />}
    </Page>
  );
}
function Allocate({ r, onClose }: { r: any; onClose: () => void }) {
  const q = useGet('/documents?kind=invoice&status=open&size=500'),
    [id, setId] = useState('');
  const send = useSend(() => api('POST', `/cards/${r.id}/allocate`, { documentId: id }), onClose);
  return (
    <Dialog title={`${money(r.amount)} from ${r.contact}`} onClose={onClose}>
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
                <p>No unpaid invoice is large enough. If the invoice was paid another way, refund this on Paystack and dismiss it.</p>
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

/** Everything recorded so far, searched and sorted by the server. */
function Recorded() {
  const list = useList('date', 'desc', ['show']),
    q = useGet(`/cards/recorded?${list.query.slice(1)}`, true);
  return (
    <section className="after">
      <h2>Recorded</h2>
      {(list.filtered || (q.data?.total ?? 0) > 5) && (
        <Filters list={list} find="Invoice, customer, payment or amount" dates>
          <Pick list={list} k="show" label="Show" all="Live payments" options={[['test', 'Test payments']]} />
        </Filters>
      )}
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            list.filtered ? (
              <NoMatch list={list} />
            ) : (
              <Empty>
                No card payments have come in yet. <Link to="/connections">Check the connection</Link>
              </Empty>
            )
          ) : (
            <>
              <div className="scroll">
                <table className="cards">
                  <thead>
                    <tr>
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      <Th list={list} k="invoice" date>
                        For
                      </Th>
                      <Th list={list} k="contact">
                        Customer
                      </Th>
                      <Th list={list} k="number" date>
                        Payment
                      </Th>
                      <Th list={list} k="fee" right>
                        Fee
                      </Th>
                      <Th list={list} k="amount" right>
                        Amount
                      </Th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r: any) => (
                      <tr key={r.id}>
                        <td className="c-b">{date(r.paid_on)}</td>
                        <td className="c-a">{r.invoice}</td>
                        <td className="c-top">{r.contact}</td>
                        <td className="c-st">
                          {r.is_live ? r.number : <Badge s={['Test, not in your books', 'warn']} />}{' '}
                          {r.status === 'void' && <Badge s={['Void', 'plain']} />}
                        </td>
                        <td className="r c-no">
                          <Money v={r.fee} />
                        </td>
                        <td className="r c-amt">
                          <Money v={r.amount} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager {...d} size={list.size} set={list.turn} />
            </>
          )
        }
      </Load>
    </section>
  );
}
