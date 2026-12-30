import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  Empty,
  Face,
  LinkButton,
  Load,
  Menu,
  METHODS,
  Money,
  Page,
  Pager,
  Problem,
  RowMenu,
  Select,
  Text,
  useAccounts,
  useCanEdit,
  useOrg,
  VoidDialog,
} from '../../components/ui';
import { api, date, Decimal, isNumber, isWaiting, money, tell, today, useGet, useSend } from '../../lib/api';

type Kind = 'received' | 'made';
export function Payments({ kind }: { kind: Kind }) {
  const refunds = useCanEdit('sales'),
    list = useList('date', 'desc', ['method']),
    [voiding, setVoiding] = useState<any>(null);
  const edit = useCanEdit(kind === 'received' ? 'sales' : 'purchases'),
    q = useGet(`/payments?kind=${kind}${list.query}`, true);
  return (
    <Page
      title={`Payments ${kind}`}
      actions={
        <>
          {kind === 'received' && (
            <Menu label="More" className="right plain">
              <Link to="/mpesa">M-Pesa payments</Link>
              <Link to="/cards">Card payments</Link>
            </Menu>
          )}
          {edit && (
            <LinkButton to={`/payments/${kind}/new`} primary>
              Record payment
            </LinkButton>
          )}
        </>
      }
    >
      <Filters key={kind} list={list} find="Number, name, code, invoice or amount" dates>
        <Pick list={list} k="method" label="Method" all="All" options={METHODS} />
      </Filters>
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            list.filtered ? (
              <NoMatch list={list} />
            ) : (
              <Empty>
                No payments yet. Record one when {kind === 'received' ? 'a customer pays an invoice' : 'you pay a supplier bill'}.
              </Empty>
            )
          ) : (
            <>
              <div className="scroll">
                <table className="cards">
                  <thead>
                    <tr>
                      <Th list={list} k="number" date>
                        Number
                      </Th>
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      <Th list={list} k="contact">
                        {kind === 'received' ? 'From' : 'To'}
                      </Th>
                      <th>For</th>
                      <Th list={list} k="method">
                        Method
                      </Th>
                      <Th list={list} k="account">
                        Account
                      </Th>
                      <Th list={list} k="amount" right>
                        Amount
                      </Th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((p: any) => (
                      <tr key={p.id}>
                        <td className="c-a">{p.number}</td>
                        <td className="c-b">{date(p.payment_date)}</td>
                        <td className="c-top">
                          <Face name={p.contact} />
                          {p.contact}
                        </td>
                        <td className="c-more">{p.documents}</td>
                        <td className="c-no">
                          {METHODS.find((m) => m[0] === p.method)?.[1]} {p.reference}
                        </td>
                        <td className="c-no">{p.account}</td>
                        <td className="r c-amt">
                          <Money v={p.amount} />
                          {/[1-9]/.test(p.wht + p.vat_withheld) && (
                            <small>plus {money(new Decimal(p.wht).plus(p.vat_withheld).toFixed(2))} tax withheld</small>
                          )}
                        </td>
                        <td className="r c-st">
                          {p.status === 'void' ? (
                            <Badge s={['Void', 'plain']} />
                          ) : (
                            edit &&
                            (!p.number.startsWith('REF') || refunds) && (
                              <RowMenu name={p.number}>
                                <button className="late" onClick={() => setVoiding(p)}>
                                  Void
                                </button>
                              </RowMenu>
                            )
                          )}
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
      {voiding && <VoidDialog what={voiding.number} path={`/payments/${voiding.id}/void`} onClose={() => setVoiding(null)} />}
    </Page>
  );
}

const NEW = {
  received: {
    title: 'Record a payment received',
    doc: 'invoice',
    word: 'Invoice',
    path: '/invoices',
    contact: 'customer',
    account: 'Paid into',
    back: 'received',
  },
  made: {
    title: 'Record a payment made',
    doc: 'bill',
    word: 'Bill',
    path: '/bills',
    contact: 'supplier',
    account: 'Paid from',
    back: 'made',
  },
  refund: {
    title: 'Refund a customer',
    doc: 'credit_note',
    word: 'Credit note',
    path: '/credit-notes',
    contact: 'customer',
    account: 'Paid from',
    back: 'made',
  },
  refund_in: {
    title: 'Refund from a supplier',
    doc: 'supplier_credit',
    word: 'Supplier credit',
    path: '/supplier-credits',
    contact: 'supplier',
    account: 'Paid into',
    back: 'made',
  },
};
export function PaymentNew({ kind }: { kind: Kind | 'refund' | 'refund_in' }) {
  const k = NEW[kind],
    nav = useNavigate(),
    org = useOrg(),
    [params] = useSearchParams();
  const [contact, setContact] = useState(params.get('contact') ?? ''),
    [d, setD] = useState(today());
  const [account, setAccount] = useState(''),
    [method, setMethod] = useState('mpesa'),
    [reference, setRef] = useState('');
  const [rate, setRate] = useState('0'),
    [vatToo, setVatToo] = useState(false),
    [typed, setTyped] = useState<{ wht?: string; vat?: string }>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const accounts = useAccounts();
  const contacts = useGet<{ id: string; name: string }[]>(`/contacts?kind=${k.contact}`);
  const docs = useGet(contact ? `/documents?kind=${k.doc}&status=open&size=200&contactId=${contact}` : null);
  const first = params.get('document'),
    [fx, setFx] = useState('');
  const value = (x: any) => amounts[x.id] ?? (x.id === first ? x.balance : '');
  const all: any[] = docs.data?.rows ?? [],
    currencies = [...new Set(all.map((x) => x.currency as string))].sort((a, b) => Number(b === org.currency) - Number(a === org.currency));
  const [cur, setCur] = useState(''),
    currency = cur || all.find((x) => x.id === first)?.currency || currencies[0] || org.currency,
    foreign = currency !== org.currency;
  const rows = all.filter((x) => x.currency === currency),
    rate2 = isNumber(fx) ? fx.trim() : '';
  const chosen = rows
    .map((x) => ({ documentId: x.id as string, amount: value(x).trim() as string }))
    .filter((a) => a.amount !== '' && !(isNumber(a.amount) && new Decimal(a.amount).isZero()));
  const total = chosen.reduce((a, x) => (isNumber(x.amount) ? a.plus(x.amount) : a), new Decimal(0)).toFixed(2);
  // Withholding is worked out on the value before VAT. Whoever is paying can round differently, so it can be corrected.
  const bases = chosen.reduce(
    (s, c) => {
      const x = rows.find((r) => r.id === c.documentId);
      if (!x || !isNumber(c.amount)) return s;
      const share = new Decimal(c.amount).div(x.total);
      return { all: s.all.plus(share.times(x.subtotal)), taxed: s.taxed.plus(share.times(x.taxed)) };
    },
    { all: new Decimal(0), taxed: new Decimal(0) },
  );
  const wht = rate === '0' ? '0' : (typed.wht ?? bases.all.times(rate).div(100).toFixed(2)),
    vatKept = !vatToo ? '0' : (typed.vat ?? bases.taxed.times(2).div(100).toFixed(2));
  const okTax = isNumber(wht) && isNumber(vatKept),
    cash = okTax ? new Decimal(total).minus(wht).minus(vatKept).toFixed(2) : total;
  const send = useSend(
    () =>
      api('POST', '/payments', {
        kind,
        wht: wht.trim(),
        vatWithheld: vatKept.trim(),
        fxRate: foreign ? rate2 : null,
        contactId: contact,
        date: d,
        accountId: account,
        method,
        reference,
        allocations: chosen,
      }),
    (r) => {
      if (!isWaiting(r)) tell(kind.startsWith('refund') ? 'Refund recorded' : 'Payment recorded');
      nav(first ? `${k.path}/${first}` : `/payments/${k.back}`, { replace: true });
    },
  );
  return (
    <Page title={k.title}>
      <form
        className="editor"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <section className="editor-top">
          <Select
            label={k.contact === 'customer' ? 'Customer' : 'Supplier'}
            value={contact}
            set={(v) => {
              setContact(v);
              setAmounts({});
              setCur('');
            }}
            options={(contacts.data ?? []).map((c) => [c.id, c.name])}
            placeholder="Choose…"
          />
          <Text label="Date" type="date" value={d} set={setD} required />
          <Select label={k.account} value={account} set={setAccount} options={accounts.bank} placeholder="Choose…" />
          <Select label="Method" value={method} set={setMethod} options={METHODS} />
          <Text label={method === 'mpesa' ? 'M-Pesa code' : 'Reference'} value={reference} set={setRef} />
          {currencies.length > 1 && (
            <Select
              label="Currency"
              value={currency}
              set={(c) => {
                setCur(c);
                setAmounts({});
              }}
              options={currencies.map((c) => [c, c])}
            />
          )}
          {foreign && (
            <Text
              label={`One ${currency} in ${org.currency} that day`}
              value={fx}
              set={setFx}
              required
              inputMode="decimal"
              pattern="\s*\d+(\.\d{1,6})?\s*"
              title="A rate like 129.25"
              hint="Use the rate your bank gave you."
            />
          )}
        </section>
        {!contact ? (
          <p className="muted">Choose a {k.contact} to see what is open.</p>
        ) : (
          <Load q={docs}>
            {() =>
              rows.length === 0 ? (
                <Empty small>Nothing is open here.</Empty>
              ) : (
                <>
                  <div className="scroll">
                    <table className="lines pay-lines">
                      <thead>
                        <tr>
                          <th>{k.word}</th>
                          <th>Due</th>
                          <th className="r">Left to pay</th>
                          <th className="r">Pay now</th>
                          <th>
                            <span className="sr">Fill</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((x) => (
                          <tr key={x.id}>
                            <td>{x.number}</td>
                            <td>{date(x.due_date)}</td>
                            <td className="r">
                              <Money v={x.balance} />
                            </td>
                            <td>
                              <input
                                className="r"
                                inputMode="decimal"
                                pattern="\s*\d+(\.\d{1,2})?\s*"
                                title="An amount like 1500.00, without commas"
                                aria-label={`Amount for ${x.number}`}
                                value={value(x)}
                                ref={(el) =>
                                  el?.setCustomValidity(
                                    isNumber(value(x)) && new Decimal(value(x)).greaterThan(x.balance)
                                      ? `${x.number} has only ${money(x.balance)} left`
                                      : '',
                                  )
                                }
                                onChange={(e) => setAmounts({ ...amounts, [x.id]: e.target.value.replace(/,/g, '') })}
                              />
                            </td>
                            <td>
                              <button type="button" className="quiet" onClick={() => setAmounts({ ...amounts, [x.id]: x.balance })}>
                                Pay in full
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="editor-foot">
                    <div>
                      {!kind.startsWith('refund') && (
                        <details open={rate !== '0' || vatToo}>
                          <summary>{kind === 'made' ? 'Withhold tax from this supplier' : 'The customer withheld tax'}</summary>
                          <div className="withhold">
                            <Select
                              label="Income tax"
                              value={rate}
                              set={(v) => {
                                setRate(v);
                                setTyped({ ...typed, wht: undefined });
                              }}
                              options={[
                                ['0', 'None'],
                                ['5', '5%: professional, management, consultancy, training'],
                                ['3', '3%: contracts, such as building work'],
                              ]}
                            />
                            {rate !== '0' && (
                              <Text
                                label="Income tax withheld"
                                value={wht}
                                set={(v) => setTyped({ ...typed, wht: v })}
                                inputMode="decimal"
                              />
                            )}
                            <label className="check">
                              <input type="checkbox" checked={vatToo} onChange={(e) => setVatToo(e.target.checked)} /> 2% of the VATable
                              amount was withheld too
                            </label>
                            {vatToo && (
                              <Text label="VAT withheld" value={vatKept} set={(v) => setTyped({ ...typed, vat: v })} inputMode="decimal" />
                            )}
                            <p className="muted">
                              {kind === 'made'
                                ? 'These rates are for suppliers resident in Kenya, once their fees reach about KES 24,000 in a month. Only withhold VAT if KRA has appointed you to.'
                                : 'Copy the figures from the withholding certificate.'}
                            </p>
                          </div>
                        </details>
                      )}
                    </div>
                    <table className="sums">
                      <tbody>
                        {(rate !== '0' || vatToo) && (
                          <>
                            <tr>
                              <td>Settles</td>
                              <td className="r num">{money(total)}</td>
                            </tr>
                            <tr>
                              <td>Tax withheld</td>
                              <td className="r num">{okTax ? money(new Decimal(wht).plus(vatKept).toFixed(2)) : ''}</td>
                            </tr>
                          </>
                        )}
                      </tbody>
                      <tfoot>
                        <tr className="total">
                          <td>
                            {kind === 'received' ? 'Money received' : 'Money paid'} {currency}
                          </td>
                          <td className="r num">{money(cash)}</td>
                        </tr>
                        {foreign && rate2 && (
                          <tr>
                            <td>
                              {kind === 'received' ? 'Arrives as' : 'Costs you'} {org.currency}
                            </td>
                            <td className="r num">{money(new Decimal(cash).times(rate2).toFixed(2))}</td>
                          </tr>
                        )}
                      </tfoot>
                    </table>
                  </div>
                </>
              )
            }
          </Load>
        )}
        <Problem error={send.error} />
        <div className="form-actions save-bar">
          <button className="primary" disabled={send.isPending || chosen.length === 0 || !okTax}>
            {kind.startsWith('refund') ? 'Record refund' : 'Record payment'}
          </button>
        </div>
      </form>
    </Page>
  );
}
