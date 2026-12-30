import { Link } from 'react-router-dom';
import { Money, Paged } from '../../components/ui';
import { money, trim } from '../../lib/api';
import { saveCsv } from '../../lib/csv';

/** What sold, or who bought, with the best first. */
export function SalesBy({ d, by, from, to }: { d: any; by: 'product' | 'customer'; from: string; to: string }) {
  const product = by === 'product',
    costs = product && d.rows.some((r: any) => r.cost !== null),
    other = /[1-9]/.test(d.other) && (
      <p className="muted">
        Income in Profit and loss is {d.other.startsWith('-') ? 'lower' : 'higher'} by {money(d.other.replace('-', ''))}, from entries made
        without an invoice.
      </p>
    );
  if (!d.rows.length)
    return (
      <>
        <p>Nothing was sold in these dates.</p>
        {other}
      </>
    );
  const save = () =>
    saveCsv(
      `sales-by-${by}-${from}-to-${to}.csv`,
      product
        ? [
            ['Product', 'Quantity', 'Sales before VAT', 'Share, %', 'Cost', 'Profit'],
            ...d.rows.map((r: any) => [r.name, r.quantity, r.sales, r.share, r.cost, r.profit]),
          ]
        : [
            ['Customer', 'Invoices', 'Sales before VAT', 'Share, %'],
            ...d.rows.map((r: any) => [r.name, String(r.invoices), r.sales, r.share]),
          ],
    );
  return (
    <>
      <Paged rows={d.rows as any[]}>
        {(rows, at) => (
          <div className="scroll">
            <table className="report aged sales-by">
              <thead>
                <tr>
                  <th>{product ? 'Product' : 'Customer'}</th>
                  <th className="r">{product ? 'Quantity' : 'Invoices'}</th>
                  <th className="r">Sales</th>
                  <th className="r wide-only">Share</th>
                  {costs && (
                    <>
                      <th className="r wide-only">Cost</th>
                      <th className="r">Profit</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id ?? r.name}>
                    <td>
                      {product ? r.name : <Link to={`/customers/${r.id}`}>{r.name}</Link>}
                      {product && !r.id && <small>No product chosen</small>}
                    </td>
                    <td className="r num">{product ? r.id && trim(r.quantity) : r.invoices}</td>
                    <td className="r">
                      <Money v={r.sales} />
                    </td>
                    <td className="r num wide-only">{r.share && `${r.share}%`}</td>
                    {costs && (
                      <>
                        <td className="r wide-only">{r.cost !== null && <Money v={r.cost} />}</td>
                        <td className="r">{r.profit !== null && <Money v={r.profit} />}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
              {at.last && (
                <tfoot>
                  <tr className="total">
                    <td>Total</td>
                    <td className="r num">{!product && d.invoices}</td>
                    <td className="r">
                      <Money v={d.total} />
                    </td>
                    <td className="wide-only" />
                    {costs && (
                      <>
                        <td className="r wide-only">
                          <Money v={d.cost} />
                        </td>
                        <td className="r">
                          <Money v={d.profit} />
                        </td>
                      </>
                    )}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </Paged>
      {other}
      <p className="muted">
        Before VAT, with credit notes taken off. A deposit counts once the final invoice is posted.
        {costs && ' Cost and profit are only for products you keep in stock.'}
      </p>
      <p className="noprint">
        <button type="button" onClick={save}>
          Download for Excel
        </button>
      </p>
    </>
  );
}
