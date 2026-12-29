import { CSSProperties, KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { calm, useSeen } from '../../lib/motion';

/** When something in a scene appears, in tenths of a second. */
const at = (n: number) => ({ '--at': `${n / 10}s` }) as CSSProperties;
const SCENES: [time: string, title: string, about: string, scene: () => ReactNode][] = [
  [
    '8:10',
    'You sell over the counter',
    'Scan, take the money, give the change. The stock and the sale are done, even if the internet is not.',
    Counter,
  ],
  [
    '10:30',
    'A customer pays late',
    'A reminder goes out on the day you choose. When the M-Pesa arrives, the invoice is marked as paid.',
    Chase,
  ],
  ['13:00', 'You check the bank', 'Bring in your bank or M-Pesa statement. Each line finds its match in your books.', Match],
  ['16:00', 'You pay your staff', 'PAYE, NSSF, SHIF and Housing Levy are worked out, and everyone gets a payslip.', Pay],
  ['18:00', 'You close the day', 'What came in, what went out and what is left, without waiting for the end of the month.', Close],
];
const EACH = 6000;

/** One day in a small shop. It walks through once, and stops when someone chooses for themselves. */
export function Day() {
  const [now, setNow] = useState(0),
    [going, setGoing] = useState(() => !calm()),
    box = useRef<HTMLDivElement>(null),
    stage = useRef<HTMLDivElement>(null),
    seen = useSeen(stage, 0.5);
  useEffect(() => {
    if (!seen || !going) return;
    const t = setTimeout(() => (now < SCENES.length - 1 ? setNow(now + 1) : setGoing(false)), EACH);
    return () => clearTimeout(t);
  }, [seen, going, now]);
  const choose = (i: number) => {
    setGoing(false);
    setNow(i);
  };
  const keys = (e: KeyboardEvent) => {
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const n = (now + by + SCENES.length) % SCENES.length;
    choose(n);
    box.current?.querySelectorAll<HTMLElement>('[role=tab]')[n].focus();
  };
  const Scene = SCENES[now][3];
  return (
    <section className="day" ref={box}>
      <div className="wrap">
        <div className="day-head">
          <h2>A day in the shop</h2>
          {going && seen && (
            <button className="quiet" onClick={() => setGoing(false)}>
              Pause
            </button>
          )}
        </div>
        <div className="day-body">
          <div className="hours" role="tablist" aria-label="A day in the shop" onKeyDown={keys}>
            {SCENES.map(([time, title, about], i) => (
              <button
                key={time}
                role="tab"
                id={`hour-${i}`}
                aria-selected={i === now}
                aria-controls="scene"
                tabIndex={i === now ? 0 : -1}
                className={i === now && going && seen ? 'timed' : ''}
                onClick={() => choose(i)}
              >
                <time>{time}</time>
                <b>{title}</b>
                <span>{about}</span>
              </button>
            ))}
          </div>
          <div className="stage" ref={stage} id="scene" role="tabpanel" aria-labelledby={`hour-${now}`}>
            {/* A new key starts the scene from its beginning. It waits until it can be seen. */}
            <div key={`${now}${seen}`} className={`scene${seen ? ' play' : ''}`}>
              <Scene />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Counter() {
  const goods = [
    ['Sugar, 1 kg', '150.00'],
    ['Cooking oil, 1 L', '320.00'],
    ['Bread', '65.00'],
  ];
  return (
    <div className="s-counter">
      <div className="barcode" aria-hidden>
        <svg viewBox="0 0 120 64">
          <path d="M4 0v64M10 0v64M13 0v64M20 0v64M28 0v64M31 0v64M38 0v64M46 0v64M52 0v64M55 0v64M63 0v64M70 0v64M73 0v64M82 0v64M88 0v64M95 0v64M98 0v64M106 0v64M112 0v64M116 0v64" />
        </svg>
        <i />
      </div>
      <div className="roll">
        <ul className="till-slip">
          {goods.map(([n, v], i) => (
            <li key={n} className="pop" style={at(6 + i * 7)}>
              {n}
              <span className="num">{v}</span>
            </li>
          ))}
          <li className="pop big-line" style={at(29)}>
            Total
            <span className="num">535.00</span>
          </li>
          <li className="pop" style={at(35)}>
            Cash
            <span className="num">1,000.00</span>
          </li>
          <li className="pop" style={at(40)}>
            Change
            <span className="num">465.00</span>
          </li>
        </ul>
      </div>
    </div>
  );
}
function Chase() {
  return (
    <div className="s-chase">
      <div className="bill">
        <span>INV-00041</span>
        <b className="num">52,200.00</b>
        <span className="flip">
          <i className="badge bad">7 days late</i>
          <i className="badge good">Paid</i>
        </span>
      </div>
      <p className="bubble mine pop" style={at(7)}>
        Hello Baraka School. Invoice INV-00041 for KES 52,200.00 was due on 3 Dec. If already paid, please ignore.
      </p>
      <p className="bubble pop" style={at(24)}>
        <b>M-Pesa</b>
        KES 52,200.00 received from Baraka School.
      </p>
    </div>
  );
}
function Match() {
  const rows = [
    ['QWE12 Baraka School', '52,200.00', 'INV-00041'],
    ['Safaricom airtime', '-1,500.00', 'EXP-00087'],
    ['Jengo Properties', '-45,000.00', 'BILL-00012'],
  ];
  return (
    <div className="s-match">
      <p>
        <b>M-Pesa statement</b>
        <b>Your books</b>
      </p>
      {rows.map(([a, v, b], i) => (
        <div key={a}>
          <span>
            {a}
            <small className="num">{v}</small>
          </span>
          <svg viewBox="0 0 80 24" aria-hidden style={at(8 + i * 10)}>
            <path className="thread" pathLength={1} d="M0 12h26M54 12h26" />
            <circle cx="40" cy="12" r="11" />
            <path className="tick" pathLength={1} d="M35 12.5l3.600 3.600L45.500 8.500" />
          </svg>
          <span>
            {b}
            <small className="num">{v}</small>
          </span>
        </div>
      ))}
    </div>
  );
}
/** Worked out with the rates in api/src/payroll/rates.ts for basic pay of 60,000 in December 2026. */
const PAY: [string, string, number, string][] = [
  ['Net pay', '45,311.65', 45311.65, 'a'],
  ['PAYE', '8,538.35', 8538.35, 'b'],
  ['NSSF', '3,600.00', 3600, 'c'],
  ['SHIF', '1,650.00', 1650, 'd'],
  ['Housing Levy', '900.00', 900, 'e'],
];
function Pay() {
  return (
    <div className="s-pay">
      <p>
        Gross pay <b className="num">60,000.00</b>
      </p>
      <div className="cut" aria-hidden>
        {PAY.map(([n, , v, c], i) => (
          <i key={n} className={c} style={{ ...at(5 + i * 4), flexGrow: v }} />
        ))}
      </div>
      <ul>
        {PAY.map(([n, v, , c], i) => (
          <li key={n} className="pop" style={at(9 + i * 4)}>
            <i className={c} />
            {n}
            <span className="num">{v}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
function Close() {
  const days: [string, number, number][] = [
    ['Mon', 48, 30],
    ['Tue', 62, 34],
    ['Wed', 40, 22],
    ['Thu', 71, 41],
    ['Fri', 88, 45],
    ['Sat', 100, 52],
  ];
  return (
    <div className="s-close">
      <div className="bars" role="img" aria-label="Money in and money out for six days, growing through the week">
        {days.map(([d, a, b], i) => (
          <div key={d}>
            <i className="in" style={{ ...at(2 + i * 2), height: `${a}%` }} />
            <i className="out" style={{ ...at(3 + i * 2), height: `${b}%` }} />
            <span>{d}</span>
          </div>
        ))}
      </div>
      <ul>
        <li className="pop" style={at(16)}>
          Money in
          <span className="num">18,450.00</span>
        </li>
        <li className="pop" style={at(20)}>
          Money out
          <span className="num">9,600.00</span>
        </li>
        <li className="pop big-line" style={at(25)}>
          Left today
          <span className="num">8,850.00</span>
        </li>
      </ul>
    </div>
  );
}
