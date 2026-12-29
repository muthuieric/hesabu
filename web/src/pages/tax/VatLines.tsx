import { Link } from 'react-router-dom';
import { Money } from '../../components/ui';
import { date } from '../../lib/api';
import { saveCsv } from '../../lib/csv';
const LINE: Record<string, string> = {
  invoice: '/invoices',
  credit_note: '/credit-notes',
  bill: '/bills',
  supplier_credit: '/supplier-credits',
};
export function VatLines({ d, from, to }: { d: { sales: any[]; purchases: any[] }; from: string; to: string }) {
  const sum = (l: any[], k: string) => (l.reduce((a, r) => a + Math.round(Number(r[k]) * 100), 0) / 100).toFixed(2),
    noPin = d.purchases.filter((r) => !r.tax_pin).length,
    noNo = d.purchases.filter((r) => !r.etims_no).length;
  const part = (title: string, l: any[], buying: boolean) => (
    <>
      <h3>{title}</h3>
      {l.length === 0 ? (
        <p>None in these dates.</p>
      ) : (
        <div className="scroll">
          <table className="report aged">
            <thead>
              <tr>
                <th>{buying ? 'Supplier' : 'Customer'}</th>
                <th>PIN</th>
                <th>Date</th>
                <th>{buying ? 'Their invoice' : 'Number'}</th>
                {!buying && <th>Rate</th>}
                <th className="r">Before VAT</th>
                <th className="r">VAT</th>
              </tr>
            </thead>
            <tbody>
              {l.map((r, i) => (
                <tr key={i}>
                  <td>{r.contact}</td>
                  <td>{r.tax_pin ?? (buying ? <span className="late">Missing</span> : '')}</td>
                  <td className="nowrap">{date(r.on_date)}</td>
                  <td>
                    {LINE[r.kind] ? (
                      <Link to={`${LINE[r.kind]}/${r.id}`}>{buying ? (r.their_number ?? r.number) : r.number}</Link>
                    ) : (
                      (r.their_number ?? r.number)
                    )}
                    {r.sign < 0 && <small>Voided</small>}
                  </td>
                  {!buying && <td>{r.rate_name ?? 'No VAT'}</td>}
                  <td className="r">
                    <Money v={r.net} />
                  </td>
                  <td className="r">
                    <Money v={r.tax} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="total">
                <td colSpan={buying ? 4 : 5}>Total</td>
                <td className="r">
                  <Money v={sum(l, 'net')} />
                </td>
                <td className="r">
                  <Money v={sum(l, 'tax')} />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
  const save = (buying: boolean) =>
    saveCsv(
      `vat-${buying ? 'purchases' : 'sales'}-${from}-to-${to}.csv`,
      buying
        ? [
            ['PIN of supplier', 'Name of supplier', 'Invoice date', 'Invoice number', 'Our number', 'Taxable value', 'VAT'],
            ...d.purchases.map((r) => [r.tax_pin, r.contact, r.on_date, r.their_number, r.number, r.net, r.tax]),
          ]
        : [
            ['PIN of purchaser', 'Name of purchaser', 'Invoice date', 'Invoice number', 'VAT rate', 'Taxable value', 'VAT'],
            ...d.sales.map((r) => [r.tax_pin, r.contact, r.on_date, r.number, r.rate_name ?? 'No VAT', r.net, r.tax]),
          ],
    );
  return (
    <>
      <p className="calls noprint">
        <button onClick={() => save(false)}>Download sales</button>
        <button onClick={() => save(true)}>Download purchases</button>
      </p>
      {noPin + noNo > 0 && (
        <p className="notice warn noprint">
          {[
            noPin && `${noPin} ${noPin === 1 ? 'purchase has' : 'purchases have'} no supplier PIN`,
            noNo && `${noNo} ${noNo === 1 ? 'has' : 'have'} no eTIMS invoice number`,
          ]
            .filter(Boolean)
            .join(', and ')}
          . KRA may refuse that VAT.
        </p>
      )}
      {part('Sales', d.sales, false)}
      {part('Purchases with VAT', d.purchases, true)}
    </>
  );
}
