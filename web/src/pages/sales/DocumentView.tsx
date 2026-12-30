import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  docStatus,
  LinkButton,
  Load,
  Menu,
  METHODS,
  Money,
  Page,
  Problem,
  useCanEdit,
  useCanSee,
  useOrg,
  VoidDialog,
} from '../../components/ui';
import { t as say } from '../../lib/i18n';
import { api, date, daysTo, download, isWaiting, money, tell, trim, useGet, useSend, forget } from '../../lib/api';
import { EtimsDialog } from '../tax/Etims';
import { ConvertDialog, CreditDialog, DepositDialog, EmailDialog, Files, MpesaDialog, RemindDialog, ShareDialog } from './document-dialogs';
import { late } from './DocumentList';
import { BUYING, CREDITS, Kind, PATH, some, T } from './document-kinds';
const when = (at: string) => new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
/** The answer to the first question anyone has: how much is left, and by when. */
function Owed({ d, kind }: { d: any; kind: Kind }) {
  const left = some(d.balance),
    n = daysTo(d.due_date),
    part = Number(d.amount_paid) / Number(d.total);
  return (
    <section className={`owed noprint${left ? (n < 0 ? ' is-late' : '') : ' is-paid'}`}>
      <h2>{!left ? 'Paid in full' : kind === 'invoice' ? 'Customer owes you' : 'You owe'}</h2>
      <p className="owed-sum num">
        <small>{d.currency}</small> {money(left ? d.balance : d.total)}
      </p>
      {left && some(d.amount_paid) && (
        <>
          <div className="owed-bar" aria-hidden>
            <i style={{ width: `${Math.min(100, part * 100)}%` }} />
          </div>
          <p className="muted">
            {money(d.amount_paid)} of {money(d.total)} paid
          </p>
        </>
      )}
      {left && (
        <p className={n < 0 ? 'late' : 'muted'}>
          {n < 0 ? late(d.due_date) : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`}
        </p>
      )}
    </section>
  );
}
export function DocumentView({ kind }: { kind: Kind }) {
  const { id } = useParams();
  const t = T[kind],
    nav = useNavigate(),
    org = useOrg(),
    edit = useCanEdit(BUYING.includes(kind) ? 'purchases' : 'sales');
  const q = useGet(`/documents/${id}`),
    books = useCanSee('accounting');
  const [open, setOpen] = useState<'' | 'void' | 'email' | 'convert' | 'credit' | 'mpesa' | 'etims' | 'remind' | 'share' | 'deposit'>(''),
    [undo, setUndo] = useState<any>(null);
  const act = useSend(async (what: string) => {
    const r = await api('POST', `/documents/${id}/${what}`);
    if (what === 'post' && !isWaiting(r)) tell(`${t.one[0].toUpperCase()}${t.one.slice(1)} ${t.post === 'Issue' ? 'issued' : 'posted'}`);
    return r;
  });
  const pdf = useSend((name: string) => download(`/documents/${id}/pdf`, name));
  const note = useSend((name: string) => download(`/documents/${id}/delivery-note`, name));
  const mpesa = useGet(edit && kind === 'invoice' ? '/mpesa/settings' : null),
    kra = useSend(() => api('POST', `/etims/documents/${id}/retry`)),
    ask = useSend((r: string) => api('POST', `/mpesa/requests/${r}/check`));
  const waiting = q.data?.requests?.some((r: any) => r.status === 'pending') || q.data?.etims?.status === 'queued';
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => q.refetch(), 6000);
    return () => clearInterval(t);
  }, [waiting]);
  const remove = useSend(async () => {
    await api('DELETE', `/documents/${id}`);
    forget(`/documents/${id}`);
    nav(PATH[kind], { replace: true });
  });
  const d = q.data,
    live = d && d.status !== 'draft' && d.status !== 'void',
    left = d?.status === 'posted' && some(d.balance),
    sale = kind !== 'bill' && kind !== 'supplier_credit';
  // One main action, one or two common ones, and the rest under More.
  const Actions = () => {
    const posted = d.status === 'posted',
      credit = CREDITS.includes(kind),
      money = kind === 'invoice' || kind === 'bill';
    const canEmail = edit && sale && live,
      getPdf = () => pdf.mutate(`${d.number ?? 'draft'}.pdf`);
    const more = [
      canEmail && (
        <button
          key="email"
          onClick={() => setOpen('email')}
          disabled={!org.canEmail}
          title={org.canEmail ? undefined : 'Add your email settings to api/.env to turn this on'}
        >
          Email
        </button>
      ),
      sale && canEmail && (
        <button key="pdf" onClick={getPdf}>
          Download PDF
        </button>
      ),
      !sale && live && (
        <button key="print" onClick={() => window.print()}>
          Print
        </button>
      ),
      edit && left && kind === 'invoice' && d.currency === 'KES' && mpesa.data?.settings && (
        <button key="mpesa" onClick={() => setOpen('mpesa')}>
          Ask for payment by M-Pesa
        </button>
      ),
      edit && left && kind === 'invoice' && (
        <button key="remind" onClick={() => setOpen('remind')}>
          Remind the customer
        </button>
      ),
      edit && left && kind === 'bill' && (
        <button key="use" onClick={() => setOpen('credit')}>
          Use a supplier credit on this
        </button>
      ),
      edit && posted && kind === 'bill' && (
        <Link key="sc" to={`/supplier-credits/new?from=${id}`}>
          Record a supplier credit
        </Link>
      ),
      edit && left && kind === 'invoice' && (
        <button key="use" onClick={() => setOpen('credit')}>
          Use a credit note on this
        </button>
      ),
      edit && left && credit && (
        <Link key="refund" to={`/payments/${kind === 'credit_note' ? 'refund' : 'refund_in'}/new?contact=${d.contact_id}&document=${id}`}>
          {kind === 'credit_note' ? 'Refund the customer' : 'Record a refund from them'}
        </Link>
      ),
      kind === 'invoice' && posted && (
        <button key="dn" onClick={() => note.mutate(`delivery-${d.number}.pdf`)}>
          Delivery note
        </button>
      ),
      edit && kind === 'order' && live && !d.bills && d.status !== 'declined' && (
        <button
          key="cancel"
          className="late"
          onClick={() => window.confirm('Cancel this order? Tell the supplier too.') && act.mutate('decline')}
        >
          Cancel order
        </button>
      ),
      edit && kind === 'bill' && posted && (
        <button key="etims" onClick={() => setOpen('etims')}>
          {d.etims_no || d.etims_exempt ? 'Change' : 'Add'} eTIMS invoice number
        </button>
      ),
      edit && kind === 'invoice' && posted && (
        <Link key="cn" to={`/credit-notes/new?from=${id}`}>
          Create a credit note
        </Link>
      ),
      edit && kind === 'quote' && live && !d.invoice_id && !d.deposit && d.status !== 'declined' && (
        <button key="deposit" onClick={() => setOpen('deposit')}>
          Create a deposit invoice
        </button>
      ),
      edit && kind === 'quote' && live && !d.invoice_id && d.status !== 'accepted' && (
        <button key="yes" onClick={() => act.mutate('accept')}>
          Mark as accepted
        </button>
      ),
      edit && kind === 'quote' && live && !d.invoice_id && d.status !== 'declined' && !d.deposit && (
        <button key="no" onClick={() => act.mutate('decline')}>
          Mark as declined
        </button>
      ),
      edit && d.status === 'draft' && (
        <button key="del" className="late" onClick={() => window.confirm('Delete this draft?') && remove.mutate(undefined)}>
          Delete draft
        </button>
      ),
      d.entry_id && books && (
        <Link key="books" to={`/journal/${d.entry_id}`}>
          See it in the books
        </Link>
      ),
      edit && posted && !some(d.amount_paid) && !d.etims && (
        <button key="void" className="late" onClick={() => setOpen('void')}>
          Void {t.one}
        </button>
      ),
    ].filter(Boolean);
    return (
      <>
        {more.length > 0 && (
          <Menu label="More" className="right">
            {more}
          </Menu>
        )}
        {sale && !canEmail && (
          <button disabled={pdf.isPending} onClick={getPdf}>
            Download PDF
          </button>
        )}
        {canEmail && kind !== 'order' && <button onClick={() => setOpen('share')}>Share link</button>}
        {edit && d.status === 'draft' && (
          <>
            <LinkButton to={`${PATH[kind]}/${id}/edit`}>Edit</LinkButton>
            <button className="primary" disabled={act.isPending} onClick={() => act.mutate('post')}>
              {say(`${t.post} ${t.one}`)}
            </button>
          </>
        )}
        {edit && kind === 'quote' && live && !d.invoice_id && (
          <button className="primary" onClick={() => setOpen('convert')}>
            Create invoice
          </button>
        )}
        {edit && kind === 'order' && live && d.status !== 'declined' && (
          <button className={d.bills ? '' : 'primary'} onClick={() => setOpen('convert')}>
            {d.bills ? 'Create another bill' : 'Create bill'}
          </button>
        )}
        {edit && left && credit && (
          <button className="primary" onClick={() => setOpen('credit')}>
            {kind === 'credit_note' ? 'Use on invoice' : 'Use on bill'}
          </button>
        )}
        {edit && left && money && (
          <LinkButton primary to={`/payments/${kind === 'invoice' ? 'received' : 'made'}/new?contact=${d.contact_id}&document=${id}`}>
            Record payment
          </LinkButton>
        )}
      </>
    );
  };
  return (
    <Page title={d ? (d.number ?? `Draft ${t.one}`) : t.many} actions={d && Actions()}>
      <Problem error={act.error ?? pdf.error ?? note.error ?? remove.error ?? kra.error ?? ask.error} />
      <Load q={q}>
        {(d) => (
          <div className={`doc${d.status === 'posted' && !CREDITS.includes(kind) ? ' has-owed' : ''}`}>
            <article className="paper">
              <header>
                <div>
                  {sale && org.logo && <img className="paper-logo" src={org.logo} alt="" />}
                  <h2>{sale ? org.name : d.contact}</h2>
                  {sale && org.tax_pin && <p>PIN {org.tax_pin}</p>}
                  {!sale && d.tax_pin && <p>PIN {d.tax_pin}</p>}
                </div>
                <div className="r">
                  <p className="doc-title">
                    {t.one[0].toUpperCase() + t.one.slice(1)} {d.number ?? ''}
                  </p>
                  <Badge s={docStatus(d)} />
                </div>
              </header>
              <dl>
                <div>
                  <dt>{sale ? t.contact : 'Billed to'}</dt>
                  <dd>
                    {sale ? (
                      <>
                        {d.contact}
                        {d.tax_pin && (
                          <>
                            <br />
                            PIN {d.tax_pin}
                          </>
                        )}
                        {d.address && (
                          <>
                            <br />
                            {d.address}
                          </>
                        )}
                      </>
                    ) : (
                      org.name
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Date</dt>
                  <dd>{date(d.issue_date)}</dd>
                </div>
                {t.due && (
                  <div>
                    <dt>{t.due}</dt>
                    <dd>{date(d.due_date)}</dd>
                  </div>
                )}
                {d.reference && (
                  <div>
                    <dt>{sale ? 'Reference' : 'Their number'}</dt>
                    <dd>{d.reference}</dd>
                  </div>
                )}
                {kind === 'bill' && d.status !== 'void' && (
                  <div>
                    <dt>eTIMS invoice</dt>
                    <dd>{d.etims_no ?? (d.etims_exempt ? 'Not needed' : <span className="late">Missing</span>)}</dd>
                  </div>
                )}
                {d.bills && (
                  <div className="noprint">
                    <dt>{d.bills.length === 1 ? 'Bill' : 'Bills'}</dt>
                    <dd>
                      {d.bills.map((b: any) => (
                        <span key={b.id}>
                          <Link to={`/bills/${b.id}`}>{b.number ?? 'Draft'}</Link>{' '}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
                {d.project && (
                  <div className="noprint">
                    <dt>Project</dt>
                    <dd>{d.project}</dd>
                  </div>
                )}
                {d.location && (
                  <div className="noprint">
                    <dt>Branch</dt>
                    <dd>{d.location}</dd>
                  </div>
                )}
                {d.deposit_for && (
                  <div className="noprint">
                    <dt>Deposit on quote</dt>
                    <dd>
                      <Link to={`/quotes/${d.deposit_for}`}>{d.deposit_for_number}</Link>
                    </dd>
                  </div>
                )}
                {d.deposit_off && (
                  <div className="noprint">
                    <dt>Deposit taken off</dt>
                    <dd>
                      <Link to={`/invoices/${d.deposit_off.id}`}>{d.deposit_off.number}</Link>
                    </dd>
                  </div>
                )}
                {d.source_number && (
                  <div className="noprint">
                    <dt>From {T[d.source_kind as Kind].one}</dt>
                    <dd>
                      <Link to={`${PATH[d.source_kind as Kind]}/${d.source_id}`}>{d.source_number}</Link>
                    </dd>
                  </div>
                )}
              </dl>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Description</th>
                      <th className="r">Quantity</th>
                      <th className="r">Price</th>
                      {d.lines.some((l: any) => some(l.discount_percent)) && <th className="r">Discount</th>}
                      <th className="r vat">VAT</th>
                      <th className="r">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.lines.map((l: any) => (
                      <tr key={l.id}>
                        <td>
                          {l.description}
                          {(l.batch || l.expires_on) && (
                            <small>
                              {l.batch && `Batch ${l.batch}`} {l.expires_on && `Expires ${date(l.expires_on)}`}
                            </small>
                          )}
                          <small className="noprint">{l.account}</small>
                        </td>
                        <td className="r num">{trim(l.quantity)}</td>
                        <td className="r num">{money(l.unit_price)}</td>
                        {d.lines.some((x: any) => some(x.discount_percent)) && (
                          <td className="r num">{some(l.discount_percent) && `${trim(l.discount_percent)}%`}</td>
                        )}
                        <td className="r num vat">{trim(l.tax_rate)}%</td>
                        <td className="r">
                          <Money v={l.net} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <table className="sums">
                <tbody>
                  <tr>
                    <td>Subtotal</td>
                    <td className="r">
                      <Money v={d.subtotal} />
                    </td>
                  </tr>
                  <tr>
                    <td>VAT</td>
                    <td className="r">
                      <Money v={d.tax_total} />
                    </td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr className="total">
                    <td>Total {d.currency}</td>
                    <td className="r">
                      <Money v={d.total} />
                    </td>
                  </tr>
                  {d.deposit_total && (
                    <tr>
                      <td>Deposit to start, {d.deposit?.percent ?? d.deposit_percent}%</td>
                      <td className="r">
                        <Money v={d.deposit_total} />
                      </td>
                    </tr>
                  )}
                  {d.currency !== org.currency && (
                    <tr>
                      <td>
                        In {org.currency}, at {trim(d.fx_rate)}
                      </td>
                      <td className="r">
                        <Money v={d.base_total} />
                      </td>
                    </tr>
                  )}
                  {d.status === 'posted' && some(d.amount_paid) && (
                    <>
                      <tr>
                        <td>{CREDITS.includes(kind) ? 'Used' : 'Paid or credited'}</td>
                        <td className="r">
                          <Money v={d.amount_paid} />
                        </td>
                      </tr>
                      <tr>
                        <td>{t.left}</td>
                        <td className="r">
                          <Money v={d.balance} />
                        </td>
                      </tr>
                    </>
                  )}
                </tfoot>
              </table>
              {d.notes && <p className="notes">{d.notes}</p>}
            </article>
            {d.status === 'posted' && !CREDITS.includes(kind) && <Owed d={d} kind={kind} />}
            <div className="noprint below">
              {d.etims && (
                <section>
                  <h2>KRA eTIMS {d.etims.environment === 'sandbox' && <Badge s={['Test', 'warn']} />}</h2>
                  {d.etims.status === 'accepted' ? (
                    <p>
                      Accepted by KRA. CU invoice number {d.etims.scu_id}/{d.etims.receipt_no}.{' '}
                      <a href={d.etims.qr_url} target="_blank" rel="noreferrer">
                        Check it on KRA's site
                      </a>
                    </p>
                  ) : (
                    <>
                      <p className={d.etims.status === 'rejected' ? 'late' : ''}>
                        {d.etims.status === 'rejected'
                          ? 'KRA refused this. Later invoices wait until it is fixed.'
                          : 'Waiting to be sent to KRA.'}{' '}
                        {d.etims.error}
                      </p>
                      {edit && (
                        <button disabled={kra.isPending} onClick={() => kra.mutate(undefined)}>
                          Send again
                        </button>
                      )}
                    </>
                  )}
                </section>
              )}
              {d.link && (
                <section>
                  <h2>Customer link</h2>
                  {d.link.answer ? (
                    <p>
                      <Badge s={d.link.answer === 'accepted' ? ['Accepted', 'good'] : ['Declined', 'bad']} /> by {d.link.answered_by},{' '}
                      {when(d.link.answered_at)}
                      {d.link.answer_note && <small>“{d.link.answer_note}”</small>}
                    </p>
                  ) : (
                    <p>{d.link.seen_at ? `First opened ${when(d.link.seen_at)}` : 'Not opened yet'}</p>
                  )}
                </section>
              )}
              {d.requests.length > 0 && (
                <section>
                  <h2>M-Pesa requests</h2>
                  <ul className="log">
                    {d.requests.map((r: any) => (
                      <li key={r.id}>
                        {money(r.amount)} from {r.phone}{' '}
                        <Badge
                          s={r.status === 'paid' ? ['Paid', 'good'] : r.status === 'failed' ? ['Not paid', 'bad'] : ['Waiting', 'warn']}
                        />
                        {r.detail && <small>{r.detail}</small>}
                        {edit && r.status === 'pending' && (
                          <button className="quiet" disabled={ask.isPending} onClick={() => ask.mutate(r.id)}>
                            Check now
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {d.deposit && (
                <section>
                  <h2>Deposit</h2>
                  <p>
                    <Badge s={some(d.deposit.balance) ? ['Not paid yet', 'warn'] : ['Paid', 'good']} />{' '}
                    <Link to={`/invoices/${d.deposit.id}`}>
                      {d.deposit.number}, {money(d.deposit.total)}
                    </Link>
                  </p>
                </section>
              )}
              {d.invoice_id && (
                <p>
                  <Link to={`/invoices/${d.invoice_id}`}>Open the invoice made from this quote</Link>
                </p>
              )}
              {(d.payments.length > 0 || d.credits.length > 0) && (
                <section>
                  <h2>{CREDITS.includes(kind) ? 'How it was used' : 'Payments and credits'}</h2>
                  <div className="scroll">
                    <table className="cards always">
                      <tbody>
                        {d.payments.map((p: any) => (
                          <tr key={p.id}>
                            <td className="c-a">{p.number}</td>
                            <td className="c-b">{date(p.payment_date)}</td>
                            <td className="c-top">
                              {METHODS.find((m) => m[0] === p.method)?.[1]} {p.reference}
                            </td>
                            <td className="r c-amt">
                              <Money v={p.amount} />
                            </td>
                            <td className="r c-st">{p.status === 'void' && <Badge s={['Void', 'plain']} />}</td>
                          </tr>
                        ))}
                        {d.credits.map((c: any) => (
                          <tr key={c.id}>
                            <td className="c-a">
                              <Link to={`${PATH[c.other_kind as Kind]}/${c.other_id}`}>{c.other_number}</Link>
                            </td>
                            <td className="c-b">{date(c.applied_on)}</td>
                            <td className="c-top">{T[c.other_kind as Kind].one[0].toUpperCase() + T[c.other_kind as Kind].one.slice(1)}</td>
                            <td className="r c-amt">
                              <Money v={c.amount} />
                            </td>
                            <td className="r c-st">
                              {edit && (
                                <button className="quiet" onClick={() => setUndo(c)}>
                                  Undo
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
              {d.emails.length > 0 && (
                <section>
                  <h2>Emails</h2>
                  <ul className="log">
                    {d.emails.map((e: any) => (
                      <li key={e.id}>
                        {e.error ? (
                          <>
                            <span className="late">Not delivered</span> to {e.recipient}
                            <small>{e.error}</small>
                          </>
                        ) : (
                          <>Sent to {e.recipient}</>
                        )}
                        <small>{new Date(e.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</small>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <Files of={{ documentId: id! }} files={d.files} edit={edit} />
            </div>
            {open === 'credit' && <CreditDialog d={d} onClose={() => setOpen('')} />}
          </div>
        )}
      </Load>
      {open === 'etims' && d && (
        <EtimsDialog kind="bill" id={id!} name={d.number} number={d.etims_no} exempt={d.etims_exempt} onClose={() => setOpen('')} />
      )}
      {open === 'remind' && <RemindDialog id={id!} onClose={() => setOpen('')} />}
      {open === 'share' && <ShareDialog id={id!} org={org.name} onClose={() => setOpen('')} />}
      {open === 'mpesa' && d && <MpesaDialog d={d} onClose={() => setOpen('')} />}
      {open === 'void' && <VoidDialog what={t.one} path={`/documents/${id}/void`} onClose={() => setOpen('')} />}
      {open === 'email' && <EmailDialog id={id!} onClose={() => setOpen('')} />}
      {open === 'deposit' && d && <DepositDialog id={id!} percent={d.deposit_percent} onClose={() => setOpen('')} />}
      {open === 'convert' && <ConvertDialog id={id!} order={kind === 'order'} onClose={() => setOpen('')} />}
      {undo && (
        <VoidDialog
          verb="Undo"
          what="this credit"
          path={`/credits/${undo.id}/remove`}
          explain="The credit becomes unused again, and the invoice or bill goes back to being unpaid by this amount."
          onClose={() => setUndo(null)}
        />
      )}
    </Page>
  );
}
