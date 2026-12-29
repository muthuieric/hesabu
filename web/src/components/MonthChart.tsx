import { useState } from 'react';
import { Money } from './ui';
export interface Month {
  month: string;
  income: string;
  expenses: string;
}
const label = (m: string, long = false) =>
  new Date(`${m}-02`).toLocaleDateString('en-GB', long ? { month: 'long', year: 'numeric' } : { month: 'short' });

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((n) => n * p).find((n) => n >= v)!;
}
const compact = (v: number) =>
  Math.abs(v) >= 1e6 ? `${+(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `${+(v / 1e3).toFixed(1)}K` : `${v}`;

/** Income beside expenses for the last six months. */
export function MonthChart({ months }: { months: Month[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // Numbers are fine here: this only decides how tall the bars are.
  const vals = months.flatMap((m) => [+m.income, +m.expenses]);
  const top = niceMax(Math.max(1000, ...vals)),
    low = Math.min(0, ...vals) < 0 ? -niceMax(-Math.min(...vals)) : 0;
  const W = 480,
    H = 230,
    L = 48,
    B = 24,
    T = 8;
  const y = (v: number) => T + ((top - v) / (top - low)) * (H - T - B);
  const step = (W - L) / months.length,
    bar = 20;
  const rect = (v: number, x: number, c: string) => {
    if (!v) return null;
    const a = y(0),
      b = y(v),
      r = Math.min(4, Math.abs(a - b)),
      s = v > 0 ? 1 : -1;
    return (
      <path
        className={`${c} rise`}
        style={{ transformOrigin: `0 ${a}px`, animationDelay: `${(x - L) / 900}s` }}
        d={`M${x} ${a}V${b + r * s}Q${x} ${b} ${x + r} ${b}H${x + bar - r}Q${x + bar} ${b} ${x + bar} ${b + r * s}V${a}Z`}
      />
    );
  };
  const h = hover === null ? null : months[hover];
  return (
    <figure className="chart">
      <figcaption>
        <h2>Income and expenses</h2>
        <span className="key">
          <i className="in" />
          Income
        </span>
        <span className="key">
          <i className="out" />
          Expenses
        </span>
      </figcaption>
      <div className="plot" onMouseLeave={() => setHover(null)}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Income and expenses for the last six months. The figures are in the table below."
        >
          {[...(low ? [low] : []), 0, top / 2, top].map((t) => (
            <g key={t}>
              <line x1={L} x2={W} y1={y(t)} y2={y(t)} className={t === 0 ? 'zero' : 'grid'} />
              <text x={L - 8} y={y(t) + 4} textAnchor="end">
                {compact(t)}
              </text>
            </g>
          ))}
          {months.map((m, i) => {
            const c = L + step * i + step / 2;
            return (
              <g key={m.month} onMouseEnter={() => setHover(i)} opacity={hover === null || hover === i ? 1 : 0.45}>
                <rect x={L + step * i} y={0} width={step} height={H} fill="transparent" />
                {rect(+m.income, c - bar - 1, 'in')}
                {rect(+m.expenses, c + 1, 'out')}
                <text x={c} y={H - 6} textAnchor="middle">
                  {label(m.month)}
                </text>
              </g>
            );
          })}
        </svg>
        {h && (
          <div className="tip" style={{ left: `${((L + step * (hover! + 0.5)) / W) * 100}%` }}>
            <b>{label(h.month, true)}</b>
            <span>
              Income <Money v={h.income} />
            </span>
            <span>
              Expenses <Money v={h.expenses} />
            </span>
          </div>
        )}
      </div>
      <details>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th className="r">Income</th>
              <th className="r">Expenses</th>
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <td>{label(m.month, true)}</td>
                <td className="r">
                  <Money v={m.income} />
                </td>
                <td className="r">
                  <Money v={m.expenses} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
