import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Dialog, Money, Problem, Text, useCanEdit } from '../../components/ui';
import { api, date, useSend } from '../../lib/api';
export function EtimsDialog({
  kind,
  id,
  name,
  number,
  exempt,
  onClose,
}: {
  kind: string;
  id: string;
  name: string;
  number?: string | null;
  exempt?: boolean;
  onClose: () => void;
}) {
  const [no, setNo] = useState(number ?? ''),
    [not, setNot] = useState(!!exempt),
    send = useSend(() => api('PUT', `/tax-lines/etims/${kind}/${id}`, { number: no, exempt: not }), onClose);
  return (
    <Dialog title={`eTIMS invoice for ${name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text
          label="Supplier's eTIMS invoice number"
          value={no}
          set={setNo}
          maxLength={60}
          disabled={not}
          hint="Printed on the tax invoice, near the QR code."
        />
        <label className="check">
          <input
            type="checkbox"
            checked={not}
            onChange={(e) => {
              setNot(e.target.checked);
              if (e.target.checked) setNo('');
            }}
          />{' '}
          The law does not ask for one here, such as for bank interest or imports
        </label>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
export function WithoutEtims({ rows }: { rows: any[] }) {
  const edit = useCanEdit('purchases'),
    [open, setOpen] = useState<any>(null),
    missing = rows.filter((r) => !r.etims_exempt),
    exempt = rows.filter((r) => r.etims_exempt),
    total = missing.reduce((a, r) => a + Math.round(Number(r.total) * 100), 0) / 100;
  const list = (l: any[]) => (
    <table className="report">
      <thead>
        <tr>
          <th>Paid to</th>
          <th>Date</th>
          <th className="r">Total</th>
          <th className="noprint">
            <span className="sr">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {l.map((r) => (
          <tr key={r.id}>
            <td>
              {r.contact}
              <small>
                {r.kind === 'bill' ? <Link to={`/bills/${r.id}`}>{r.number}</Link> : r.number}
                {r.reference && `, ${r.reference}`}
              </small>
            </td>
            <td>{date(r.date)}</td>
            <td className="r">
              <Money v={r.total} />
            </td>
            <td className="r noprint">
              {edit && (
                <button className="quiet" onClick={() => setOpen(r)}>
                  {r.etims_exempt ? 'Change' : 'Add number'}
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
      {l === missing && (
        <tfoot>
          <tr className="total">
            <td colSpan={2}>Total</td>
            <td className="r">
              <Money v={total.toFixed(2)} />
            </td>
            <td className="noprint" />
          </tr>
        </tfoot>
      )}
    </table>
  );
  return (
    <>
      {missing.length ? (
        <>
          <p>Ask these suppliers for an eTIMS invoice. Without one, KRA may not accept the cost when it works out your income tax.</p>
          <div className="scroll">{list(missing)}</div>
        </>
      ) : (
        <p>Every cost in these dates has an eTIMS invoice number, or does not need one.</p>
      )}
      {exempt.length > 0 && (
        <details className="after">
          <summary>Marked as not needing one ({exempt.length})</summary>
          {list(exempt)}
        </details>
      )}
      {open && <EtimsDialog kind={open.kind} id={open.id} name={open.number} exempt={open.etims_exempt} onClose={() => setOpen(null)} />}
    </>
  );
}
