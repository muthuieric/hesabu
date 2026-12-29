import { useState } from 'react';
import { Load, Money, Problem, Text, useOrg } from '../../components/ui';
import { date, download, monthRange, today, useGet, useSend } from '../../lib/api';
/** What was charged and paid, as part of the page of one customer or supplier. */
export function Statement({ kind, id }: { kind: 'customer' | 'supplier'; id: string }) {
  const org = useOrg(),
    customer = kind === 'customer',
    y = today().slice(0, 4),
    [from, setFrom] = useState(`${y}-01-01`),
    [to, setTo] = useState(today()),
    range = `from=${from}&to=${to}`;
  const q = useGet(from && to && from <= to ? `/contacts/${id}/statement?${range}` : null, true),
    d = q.data,
    pdf = useSend(() =>
      download(`/contacts/${id}/statement/pdf?${range}`, `statement-${d.contact.name.replace(/[^\w]+/g, '-').toLowerCase()}.pdf`),
    );
  return (
    <>
      <div className="filters">
        <Text label="From" type="date" value={from} set={setFrom} max={to || undefined} />
        <Text label="To" type="date" value={to} set={setTo} min={from || undefined} />
        <button
          type="button"
          onClick={() => {
            setFrom(monthRange(-1).from);
            setTo(monthRange(-1).to);
          }}
        >
          Last month
        </button>
        {d && (
          <button type="button" disabled={pdf.isPending} onClick={() => pdf.mutate(undefined)}>
            Download PDF
          </button>
        )}
      </div>
      <Problem error={pdf.error} />
      <Load q={q}>
        {(d) => (
          <article className="paper">
            <header className="report-head">
              <h2>Statement</h2>
              <p>
                {org.name}, {org.currency}. {date(from)} to {date(to)}
              </p>
            </header>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Details</th>
                    <th className="r">{customer ? 'Charged' : 'Billed'}</th>
                    <th className="r">Paid</th>
                    <th className="r">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="nowrap">{date(from)}</td>
                    <td>Balance brought forward</td>
                    <td />
                    <td />
                    <td className="r">
                      <Money v={d.opening} />
                    </td>
                  </tr>
                  {d.rows.map((r: any, i: number) => (
                    <tr key={i}>
                      <td className="nowrap">{date(r.date)}</td>
                      <td>{r.what}</td>
                      <td className="r">
                        <Money v={r.charged} />
                      </td>
                      <td className="r">
                        <Money v={r.paid} />
                      </td>
                      <td className="r">
                        <Money v={r.balance} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="total">
                    <td colSpan={4}>{customer ? (d.closing.startsWith('-') ? 'In credit' : 'Owes you') : 'You owe'}</td>
                    <td className="r">
                      <Money v={d.closing.replace('-', '')} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </article>
        )}
      </Load>
    </>
  );
}
