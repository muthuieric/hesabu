import { ReactNode, useState } from 'react';
import { Icon } from '../../components/nav';
import { Link, useSearchParams } from 'react-router-dom';
import { Load, Money, Page, ProjectSelect, Select, Text, useBranches, useOrg } from '../../components/ui';
import { addDays, date, Decimal, money, monthRange, today, trim, useGet } from '../../lib/api';
import { t as say } from '../../lib/i18n';
import { CREDITS, Kind, PATH } from '../sales/document-kinds';
import { WithoutEtims } from '../tax/Etims';
import { SalesBy } from './Sales';
import { VatLines } from '../tax/VatLines';

const TABS: [string, string][] = [
  ['profit-and-loss', 'Profit and loss'],
  ['sales-by-product', 'Sales by product'],
  ['sales-by-customer', 'Sales by customer'],
  ['balance-sheet', 'Balance sheet'],
  ['cash-flow', 'Cash flow'],
  ['trial-balance', 'Trial balance'],
  ['receivable', 'Who owes you'],
  ['payable', 'Who you owe'],
  ['stock', 'Stock value'],
  ['budget', 'Budget'],
  ['vat', 'VAT summary'],
  ['vat-lines', 'VAT return details'],
  ['no-etims', 'Costs without an eTIMS invoice'],
];
const PICTURE: Record<string, string> = {
  'How the business is doing': 'chart',
  'What you sell': 'sales',
  'Money owed': 'bank',
  Stock: 'box',
  'For tax and your accountant': 'book',
};
/** Everything on offer, grouped by the question it answers. */
const LIST: [string, [string, string, string?][]][] = [
  [
    'How the business is doing',
    [
      ['profit-and-loss', 'What you earned and spent, and what is left.'],
      ['balance-sheet', 'What you own, what you owe, and what the business is worth.'],
      ['cash-flow', 'Where cash came from and where it went, and why it differs from profit.'],
      ['budget', 'What you planned against what happened.', 'budgets'],
    ],
  ],
  [
    'What you sell',
    [
      ['sales-by-product', 'What sells best, and what you make on goods in stock.'],
      ['sales-by-customer', 'Who buys the most from you.'],
    ],
  ],
  [
    'Money owed',
    [
      ['receivable', 'Unpaid invoices by customer, and how late they are.'],
      ['payable', 'Unpaid bills by supplier, and how late they are.'],
    ],
  ],
  ['Stock', [['stock', 'What is on the shelf and what it cost you.', 'stock']]],
  [
    'For tax and your accountant',
    [
      ['vat', 'VAT you charged, VAT you paid, and the difference.'],
      ['vat-lines', 'Every sale and purchase behind the VAT, with PINs and invoice numbers.'],
      ['no-etims', 'Costs KRA may refuse, and whom to ask for an invoice.'],
      ['trial-balance', 'The balance of every account.'],
    ],
  ],
];
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
/** 29 February becomes the 28th. */
const yearAgo = (d: string) => {
  const [y, ...rest] = d.split('-'),
    r = `${Number(y) - 1}-${rest.join('-')}`;
  if (!d) return d;
  return r.endsWith('02-29') ? r.replace('02-29', '02-28') : r;
};
function ReportList() {
  const org = useOrg(),
    groups = LIST.map(([g, l]) => [g, l.filter((x) => !x[2] || org.features.includes(x[2]))] as const).filter(([, l]) => l.length);
  return (
    <Page title="Reports">
      <div className="report-list">
        {groups.map(([g, l]) => (
          <section key={g}>
            <h2>
              <Icon name={PICTURE[g]} />
              {say(g)}
            </h2>
            <ul>
              {l.map(([id, about]) => (
                <li key={id}>
                  <Link to={`/reports?r=${id}`}>
                    <b>{TABS.find((t) => t[0] === id)![1]}</b>
                    <span>{about}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Page>
  );
}
export function Reports() {
  const [params] = useSearchParams(),
    r = params.get('r');
  return TABS.some((t) => t[0] === r) ? <Report key={r} /> : <ReportList />;
}

interface Sec {
  rows: { id: string; code: string; name: string; amount: string }[];
  total: string;
}

function Report() {
  const org = useOrg(),
    [params] = useSearchParams();
  const tab = TABS.find((t) => t[0] === params.get('r')) ?? TABS[0];
  const selling = tab[0].startsWith('sales-by-');
  const range = tab[0] === 'profit-and-loss' || selling || ['vat', 'vat-lines', 'no-etims', 'budget', 'cash-flow'].includes(tab[0]);
  const aged = tab[0] === 'receivable' || tab[0] === 'payable';
  const now = today(),
    y = Number(now.slice(0, 4)),
    m = Number(now.slice(5, 7)),
    s = org.fiscal_start_month;
  const yearStart = `${m >= s ? y : y - 1}-${String(s).padStart(2, '0')}-01`;
  const branches = useBranches();
  const [from, setFrom] = useState(tab[0] === 'vat-lines' ? monthRange(-1).from : yearStart),
    [to, setTo] = useState(tab[0] === 'vat-lines' ? monthRange(-1).to : now),
    [own, setOwn] = useState(false),
    [more, setMore] = useState(false);
  const presets: [string, string, string][] = [
    ['This month', monthRange(0).from, monthRange(0).to],
    ['Last month', monthRange(-1).from, monthRange(-1).to],
    ['This year', yearStart, now],
  ];
  const [project, setProject] = useState(params.get('project') ?? ''),
    [branch, setBranch] = useState(''),
    [against, setAgainst] = useState(''),
    pnl = tab[0] === 'profit-and-loss',
    canCompare = pnl || tab[0] === 'balance-sheet',
    extra = `${pnl && project ? `&projectId=${project}` : ''}${pnl && branch ? `&locationId=${branch}` : ''}`,
    // The same dates a year ago, or the same number of days just before.
    was =
      against === 'year'
        ? { from: yearAgo(from), to: yearAgo(to) }
        : {
            from: from && to ? addDays(from, -days(from, to)) : from,
            to: !to ? to : pnl ? addDays(from, -1) : addDays(`${to.slice(0, 7)}-01`, -1),
          };
  const old = useGet(
    canCompare && against && to && (!range || from)
      ? `/reports/${tab[0]}?${range ? `from=${was.from}&to=${was.to}${extra}` : `asOf=${was.to}`}`
      : null,
  );
  const q = useGet(
    !to || (range && !from)
      ? null
      : tab[0] === 'stock'
        ? `/items/report/valuation?asOf=${to}`
        : tab[0] === 'vat-lines'
          ? `/tax-lines/vat?from=${from}&to=${to}`
          : tab[0] === 'no-etims'
            ? `/tax-lines/without-etims?from=${from}&to=${to}`
            : tab[0] === 'budget'
              ? `/budgets/report?from=${from.slice(0, 7)}&to=${to.slice(0, 7)}`
              : selling
                ? `/reports/sales?by=${tab[0].slice(9)}&from=${from}&to=${to}${branch ? `&locationId=${branch}` : ''}`
                : aged
                  ? `/reports/aged?side=${tab[0]}&asOf=${to}`
                  : `/reports/${tab[0]}?${range ? `from=${from}&to=${to}${extra}` : `asOf=${to}`}`,
  );
  const acct = (r: { id: string; name: string }) => <Link to={`/accounts/${r.id}?${range ? `from=${from}&` : ''}to=${to}`}>{r.name}</Link>;
  // With a comparison, both figures and the change stand side by side. An account that only the other period used is still shown.
  const compare = canCompare && !!against && !!old.data;
  const pick = (path: string) => (compare ? path.split('.').reduce((o: any, k) => o?.[k], old.data) : undefined);
  const Now = ({ v, then, label }: { v: string; then?: string; label?: string }) => (
    <>
      <td className="r">
        <Money v={v} />
      </td>
      {compare && (
        <>
          <td className="r">
            <Money v={then ?? '0.00'} />
          </td>
          <td className="r" aria-label={label ? `Change in ${label}` : undefined}>
            <Money v={new Decimal(v).minus(then ?? 0).toFixed(2)} />
          </td>
        </>
      )}
    </>
  );
  const CompareHead = () =>
    compare ? (
      <thead>
        <tr>
          <th />
          <th className="r">{range ? 'These dates' : date(to)}</th>
          <th className="r">{against === 'year' ? 'A year earlier' : range ? 'Just before' : date(was.to)}</th>
          <th className="r">Change</th>
        </tr>
      </thead>
    ) : null;
  const wide = compare ? 4 : 2;
  const Sect = ({ title, sec, total, at }: { title: string; sec: Sec; total: string; at?: string }) => {
    const then: Sec | undefined = at ? pick(at) : undefined,
      rows = [
        ...sec.rows,
        ...(then?.rows ?? []).filter((o) => !sec.rows.some((r) => r.id === o.id)).map((o) => ({ ...o, amount: '0.00' })),
      ];
    return rows.length === 0 ? null : (
      <tbody>
        <tr className="group">
          <th colSpan={wide}>{title}</th>
        </tr>
        {rows.map((r, i) => (
          <tr key={r.id ?? i}>
            <td className="indent">{r.id ? acct(r) : r.name}</td>
            <Now v={r.amount} then={then?.rows.find((o) => o.id === r.id)?.amount} label={r.name} />
          </tr>
        ))}
        <tr className="subtotal">
          <td>{total}</td>
          <Now v={sec.total} then={then?.total} />
        </tr>
      </tbody>
    );
  };
  const Line = ({ label, v, grand = false, at }: { label: ReactNode; v: string; grand?: boolean; at?: string }) => (
    <tbody>
      <tr className={grand ? 'total' : 'subtotal'}>
        <td>{label}</td>
        <Now v={v} then={at ? pick(at) : undefined} />
      </tr>
    </tbody>
  );
  const body = (d: any) => {
    switch (tab[0]) {
      case 'profit-and-loss':
        return (
          <table className="report">
            <CompareHead />
            <Sect title="Income" sec={d.income} total="Total income" at="income" />
            <Sect title="Cost of sales" sec={d.costOfSales} total="Total cost of sales" at="costOfSales" />
            <Line label="Gross profit" v={d.grossProfit} at="grossProfit" />
            <Sect title="Expenses" sec={d.expenses} total="Total expenses" at="expenses" />
            <Sect title="Other income" sec={d.otherIncome} total="Total other income" at="otherIncome" />
            <Line grand label={d.netProfit.startsWith('-') ? 'Net loss' : 'Net profit'} v={d.netProfit} at="netProfit" />
          </table>
        );
      case 'cash-flow':
        return (
          <table className="report">
            <Sect title="From running the business" sec={d.operating} total="Cash from running the business" />
            <Sect title="Buying and selling assets" sec={d.investing} total="Cash from buying and selling assets" />
            <Sect title="Owners and lenders" sec={d.financing} total="Cash from owners and lenders" />
            <Line label="Change in cash" v={d.change} />
            <Line label="Cash at the start" v={d.opening} />
            <Line grand label="Cash at the end" v={d.closing} />
          </table>
        );
      case 'balance-sheet':
        return (
          <table className="report">
            <CompareHead />
            <Sect title="Current assets" sec={d.currentAssets} total="Total current assets" at="currentAssets" />
            <Sect title="Fixed assets" sec={d.fixedAssets} total="Total fixed assets" at="fixedAssets" />
            <Line grand label="Total assets" v={d.totalAssets} at="totalAssets" />
            <Sect title="Current liabilities" sec={d.currentLiabilities} total="Total current liabilities" at="currentLiabilities" />
            <Sect title="Long-term liabilities" sec={d.longTermLiabilities} total="Total long-term liabilities" at="longTermLiabilities" />
            <tbody>
              <tr className="group">
                <th colSpan={wide}>Equity</th>
              </tr>
              {d.equity.rows.map((r: any) => (
                <tr key={r.id}>
                  <td className="indent">{acct(r)}</td>
                  <Now v={r.amount} then={pick('equity')?.rows.find((o: any) => o.id === r.id)?.amount} />
                </tr>
              ))}
              <tr>
                <td className="indent">Profit from earlier years</td>
                <Now v={d.equity.earlierEarnings} then={pick('equity.earlierEarnings')} />
              </tr>
              <tr>
                <td className="indent">Profit this year</td>
                <Now v={d.equity.thisYearEarnings} then={pick('equity.thisYearEarnings')} />
              </tr>
              <tr className="subtotal">
                <td>Total equity</td>
                <Now v={d.equity.total} then={pick('equity.total')} />
              </tr>
            </tbody>
            <Line grand label="Total liabilities and equity" v={d.totalLiabilitiesAndEquity} at="totalLiabilitiesAndEquity" />
          </table>
        );
      case 'receivable':
      case 'payable': {
        const LATE = ['Not due yet', '1 to 30 days late', '31 to 60', '61 to 90', 'Over 90'],
          cells = (b: string[]) =>
            b.map((v, i) => (
              <td key={i} className="r">
                {/[1-9]/.test(v) && <Money v={v} />}
              </td>
            ));
        if (!d.contacts.length)
          return <p>{tab[0] === 'receivable' ? 'Nobody owes you anything on this date.' : 'You owed nothing on this date.'}</p>;
        return (
          <div className="scroll">
            <table className="report aged">
              <thead>
                <tr>
                  <th>{tab[0] === 'receivable' ? 'Customer' : 'Supplier'}</th>
                  {LATE.map((l) => (
                    <th key={l} className="r">
                      {l}
                    </th>
                  ))}
                  <th className="r">Total</th>
                </tr>
              </thead>
              {d.contacts.map((c: any) => (
                <tbody key={c.id}>
                  <tr className="who-owes">
                    <td>{c.name}</td>
                    {cells(c.buckets)}
                    <td className="r">
                      <Money v={c.total} />
                    </td>
                  </tr>
                  {c.documents.map((x: any) => (
                    <tr key={x.id} className="detail">
                      <td className="indent" colSpan={6}>
                        <Link to={`${PATH[x.kind as Kind]}/${x.id}`}>{x.number}</Link>,{' '}
                        {CREDITS.includes(x.kind) ? 'credit not used yet' : `due ${date(x.due_date)}`}
                      </td>
                      <td className="r">
                        <Money v={x.open} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
              <tfoot>
                <tr className="total">
                  <td>Total</td>
                  {cells(d.buckets)}
                  <td className="r">
                    <Money v={d.total} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        );
      }
      case 'sales-by-product':
      case 'sales-by-customer':
        return (
          <SalesBy key={`${from}${to}${branch}`} d={d} by={tab[0] === 'sales-by-product' ? 'product' : 'customer'} from={from} to={to} />
        );
      case 'vat-lines':
        return <VatLines d={d} from={from} to={to} />;
      case 'no-etims':
        return <WithoutEtims rows={d} />;
      case 'stock':
        return (
          <table className="report">
            <thead>
              <tr>
                <th>Product</th>
                <th className="r">In stock</th>
                <th className="r">Average cost</th>
                <th className="r">Value</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    {r.name}
                    <small>{r.sku}</small>
                  </td>
                  <td className="r num">{trim(r.quantity)}</td>
                  <td className="r num">{Number(r.quantity) ? money((Number(r.value) / Number(r.quantity)).toFixed(2)) : ''}</td>
                  <td className="r">
                    <Money v={r.value} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total">
                <td colSpan={3}>Total</td>
                <td className="r">
                  <Money v={d.total} />
                </td>
              </tr>
            </tfoot>
          </table>
        );
      case 'budget': {
        const cells = (r: any) =>
          ['actual', 'budget', 'difference'].map((k) => (
            <td key={k} className="r">
              <Money v={r[k]} />
            </td>
          ));
        return (
          <>
            <div className="scroll">
              <table className="report aged">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th className="r">Actual</th>
                    <th className="r">Budget</th>
                    <th className="r">Difference</th>
                  </tr>
                </thead>
                {(
                  [
                    ['Income', d.income],
                    ['Expenses', d.expenses],
                  ] as const
                ).map(([l, p]) => (
                  <tbody key={l}>
                    <tr className="group">
                      <th colSpan={4}>{l}</th>
                    </tr>
                    {p.rows.map((r: any) => (
                      <tr key={r.id}>
                        <td className="indent">{acct(r)}</td>
                        {cells(r)}
                      </tr>
                    ))}
                    <tr className="subtotal">
                      <td>Total {l.toLowerCase()}</td>
                      {cells(p)}
                    </tr>
                  </tbody>
                ))}
                <tfoot>
                  <tr className="total">
                    <td>Profit</td>
                    {cells(d.profit)}
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="muted">
              Counts whole months. A positive difference means more than planned. <Link to="/budgets">Change the budget</Link>
            </p>
          </>
        );
      }
      case 'trial-balance':
        return (
          <table className="report">
            <thead>
              <tr>
                <th>Account</th>
                <th className="r">Debit</th>
                <th className="r">Credit</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r: any) => (
                <tr key={r.id}>
                  <td>
                    <span className="code num">{r.code}</span> {acct(r)}
                  </td>
                  <td className="r">{/[1-9]/.test(r.debit) && <Money v={r.debit} />}</td>
                  <td className="r">{/[1-9]/.test(r.credit) && <Money v={r.credit} />}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total">
                <td>Total</td>
                <td className="r">
                  <Money v={d.debit} />
                </td>
                <td className="r">
                  <Money v={d.credit} />
                </td>
              </tr>
            </tfoot>
          </table>
        );
      default:
        return (
          <>
            <table className="report">
              <tbody>
                <tr>
                  <td>VAT charged on sales</td>
                  <td className="r">
                    <Money v={d.output} />
                  </td>
                </tr>
                <tr>
                  <td>VAT paid on purchases</td>
                  <td className="r">
                    <Money v={d.input} />
                  </td>
                </tr>
                {/[1-9]/.test(d.withheld) && (
                  <tr>
                    <td>VAT withheld by customers</td>
                    <td className="r">
                      <Money v={d.withheld} />
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="total">
                  <td>{d.net.startsWith('-') ? 'VAT credit' : 'VAT to pay'}</td>
                  <td className="r">
                    <Money v={d.net} />
                  </td>
                </tr>
              </tfoot>
            </table>
            {/[1-9]/.test(d.byHand) && (
              <p className="notice warn">
                Journals entered by hand changed VAT to pay by {money(d.byHand)}. They are not in the figures above. Check them with your
                accountant before filing.
              </p>
            )}
            <p className="muted">
              A working figure from your books, not a filed return. Not all VAT on purchases can be claimed, so check with your accountant
              before filing.
            </p>
          </>
        );
    }
  };
  return (
    <Page title={tab[1]} actions={<button onClick={() => window.print()}>Print or save PDF</button>}>
      <div className="filters">
        {range && (
          <Select
            label="Dates"
            value={own ? 'own' : String(presets.findIndex(([, a, b]) => a === from && b === to))}
            set={(v) => {
              const p = presets[Number(v)];
              setOwn(v === 'own');
              if (p) {
                setFrom(p[1]);
                setTo(p[2]);
              }
            }}
            options={[
              ...presets.map(([l], i) => [String(i), l] as [string, string]),
              ...(own || presets.some(([, a, b]) => a === from && b === to) ? [] : [['-1', 'Other dates'] as [string, string]]),
              ['own', 'Choose dates…'],
            ]}
          />
        )}
        {range && own && <Text label="From" type="date" value={from} set={setFrom} max={to || undefined} />}
        {(!range || own) && (
          <Text label={range ? 'To' : 'As of'} type="date" value={to} set={setTo} min={range ? from || undefined : undefined} />
        )}
        {(canCompare || (selling && branches.length > 0)) &&
          (more ? (
            <>
              {pnl && <ProjectSelect value={project} set={setProject} none="All projects" />}
              {(pnl || selling) && branches.length > 0 && (
                <Select
                  label="Branch"
                  value={branch}
                  set={setBranch}
                  required={false}
                  placeholder="All branches"
                  options={[['main', 'Main store'], ...branches.map((b) => [b.id, b.name] as [string, string])]}
                />
              )}
              {canCompare && (
                <Select
                  label="Compare with"
                  value={against}
                  set={setAgainst}
                  required={false}
                  placeholder="Nothing"
                  options={[
                    ['year', 'A year earlier'],
                    ['before', pnl ? 'The days just before' : 'The end of last month'],
                  ]}
                />
              )}
            </>
          ) : (
            <button type="button" className="quiet" onClick={() => setMore(true)}>
              {selling ? 'Choose a branch' : 'Compare or narrow down'}
            </button>
          ))}
      </div>
      <article className={`paper${aged || tab[0] === 'vat-lines' || selling || compare ? ' wide-paper' : ''}`}>
        <header className="report-head">
          <h2>{tab[1]}</h2>
          <p>
            {org.name}, {org.currency}. {to && (range ? from && `${date(from)} to ${date(to)}` : `As of ${date(to)}`)}
          </p>
        </header>
        <Load q={q}>{body}</Load>
      </article>
    </Page>
  );
}
