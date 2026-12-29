import { useEffect, useRef, useState } from 'react';
import { Decimal, isNumber, money } from '../../lib/api';
import { calm, fly, useSeen } from '../../lib/motion';

/** One invoice and the books behind it. It plays through once by itself, and then it is yours to try. The sums are the ones the app makes. */
export function Example() {
  const [amount, setAmount] = useState('45000'),
    [step, setStep] = useState(0),
    [mine, setMine] = useState(false),
    box = useRef<HTMLDivElement>(null),
    seen = useSeen(box);
  const good = isNumber(amount) && amount.trim().length <= 10,
    net = new Decimal(good ? amount.trim() : 0).toDecimalPlaces(2),
    vat = net.times('0.16').toDecimalPlaces(2),
    total = net.plus(vat),
    show = (d: Decimal) => (d.isZero() ? '' : money(d.toFixed(2)));
  const go = (to: number) => {
    const at = (s: string) => box.current?.querySelector(s) ?? null,
      of = (d: Decimal) => money(d.toFixed(2));
    if (to === 1) {
      fly(at('[data-slip=net]'), at('[data-row=sales] td:last-child'), of(net));
      fly(at('[data-slip=vat]'), at('[data-row=vat] td:last-child'), of(vat));
      fly(at('[data-slip=total]'), at('[data-row=owed] td:nth-child(2)'), of(total));
    }
    if (to === 2) fly(at('[data-row=owed] td:nth-child(2)'), at('[data-row=till] td:nth-child(2)'), of(total));
    setStep(to);
  };
  // Stops for good as soon as someone touches it.
  useEffect(() => {
    if (!seen || mine || step > 1 || calm()) return;
    const t = setTimeout(() => go(step + 1), step ? 2600 : 1500);
    return () => clearTimeout(t);
  }, [seen, mine, step]);
  const zero = new Decimal(0),
    sold = step > 0,
    paid = step > 1;
  const rows: [string, string, Decimal, Decimal][] = [
    ['till', 'M-Pesa till', paid ? total : zero, zero],
    ['owed', 'Customers owe you', sold && !paid ? total : zero, zero],
    ['sales', 'Sales', zero, sold ? net : zero],
    ['vat', 'VAT to pay KRA', zero, sold ? vat : zero],
  ];
  return (
    <div
      ref={box}
      className="example"
      role="group"
      aria-label="Try it: an invoice and the books"
      onPointerDown={() => setMine(true)}
      onFocus={() => setMine(true)}
    >
      <div className="slip">
        <h2>Invoice</h2>
        <p className="muted">To Baraka School, an example</p>
        <div className="slip-line">
          <label htmlFor="eg">School desks, before VAT</label>
          <input
            id="eg"
            className="r"
            data-slip="net"
            inputMode="decimal"
            value={amount}
            disabled={sold}
            aria-invalid={!good}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>
        <div className="slip-line">
          <span>VAT 16%</span>
          <span className="num" data-slip="vat">
            {money(vat.toFixed(2))}
          </span>
        </div>
        <div className="slip-line sum">
          <span>Total, KES</span>
          <span className="num" data-slip="total">
            {money(total.toFixed(2))}
          </span>
        </div>
        {step < 2 ? (
          <button className="primary wide" disabled={!good || net.isZero()} onClick={() => go(step + 1)}>
            {step === 0 ? 'Post the invoice' : 'Customer pays by M-Pesa'}
          </button>
        ) : (
          <button className="wide" onClick={() => setStep(0)}>
            Start again
          </button>
        )}
        {sold && (
          <b key={step} className={`stamp${paid ? ' paid' : ''}`} aria-hidden>
            {paid ? 'Paid' : 'Posted'}
          </b>
        )}
      </div>
      <div className="book">
        <h2>Your books</h2>
        <p aria-live={mine ? 'polite' : 'off'}>
          {['Nothing yet. Post the invoice.', 'The sale is in, and the school owes you.', 'The money arrived, and nobody owes you.'][step]}
        </p>
        <table>
          <thead>
            <tr>
              <th>Account</th>
              <th className="r">Debit</th>
              <th className="r">Credit</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([id, n, d, c]) => {
              const empty = d.isZero() && c.isZero();
              return (
                <tr key={id} data-row={id} className={empty ? 'off' : 'on'}>
                  <td>{n}</td>
                  <td className="r num">{show(d)}</td>
                  <td className="r num">{show(c)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="total">
              <td>Both sides</td>
              <td className="r num">{money((sold ? total : zero).toFixed(2))}</td>
              <td className="r num">{money((sold ? total : zero).toFixed(2))}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {paid && (
        <p className="mpesa-note" aria-hidden>
          <b>M-Pesa</b> KES {money(total.toFixed(2))} received from Baraka School.
        </p>
      )}
    </div>
  );
}
