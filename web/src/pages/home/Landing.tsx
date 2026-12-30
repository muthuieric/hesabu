import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { AssistantPanel, useAssistant } from '../../components/Assistant';
import { Icon } from '../../components/nav';
import { useSeen } from '../../lib/motion';
import { Day } from './Day';
import { Example } from './Example';
import { PlanList } from '../settings/Plans';
import { JoinLink, PublicFoot, PublicTop } from './Public';
import { useOptions } from './SignIn';

/** What visitors see before they sign in. The example is real arithmetic: the same entries the app makes. */
export default function Landing() {
  useEffect(() => {
    document.title = 'Hesabu | Accounting for small businesses in Kenya';
  }, []);
  const o = useOptions(),
    chat = useAssistant('help');
  return (
    <div className="landing">
      <header className="hero">
        <PublicTop />
        <div className="wrap hero-body">
          <div className="pitch">
            <h1>Know what you have, what you owe and who owes you.</h1>
            <p>
              Hesabu keeps the books for small businesses in Kenya. You send invoices and record what you spend. The accounts, the VAT and
              the reports follow from that.
            </p>
            <p className="calls">
              <JoinLink look="button gold big" />
              <Link to="/features">See what it does</Link>
            </p>
            {o && !o.openSignUp && (
              <p className="by-invite">Each account is approved by hand. If your employer uses Hesabu, ask them for a link.</p>
            )}
          </div>
          <Example />
        </div>
      </header>
      <Fringe />
      <main>
        <Day />
        <Dates />
        <section className="wrap also">
          <h2>And the rest of the work</h2>
          <dl>
            {ALSO.map(([what, how]) => (
              <div key={what}>
                <dt>{what}</dt>
                <dd>{how}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="rules">
          <div className="wrap">
            <h2>Three rules it never breaks</h2>
            <dl>
              {RULES.map(([r, why]) => (
                <div key={r}>
                  <dt>{r}</dt>
                  <dd>{why}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
        {!!o?.plans.length && (
          <section className="wrap price">
            <h2>What it costs</h2>
            {o.plans[0].trial_days > 0 && (
              <p>Try it free for {o.plans[0].trial_days} days. Your records stay yours, and you can download them at any time.</p>
            )}
            <PlanList plans={o.plans} />
          </section>
        )}
        <section className="close">
          <div className="wrap">
            <h2>Start with one invoice.</h2>
            <p>A new business opens with its accounts and VAT rates ready. Turn on stock, projects or payroll when you need them.</p>
            <p className="calls">
              <JoinLink look="button gold big" />
              <button className="big" onClick={chat.show}>
                Ask a question
              </button>
            </p>
          </div>
        </section>
      </main>
      <button className="ask-button" onClick={chat.show}>
        <Icon name="chat" />
        Ask a question
      </button>
      <AssistantPanel chat={chat} />
      <PublicFoot />
    </div>
  );
}

/** The edge of a kikoy, the cloth whose stripes are Hesabu's colours. */
const Fringe = () => (
  <div className="fringe" aria-hidden>
    <i />
    <svg width="100%" height="30">
      <defs>
        <pattern id="tassel" width="22" height="30" patternUnits="userSpaceOnUse">
          <path d="M11 0v9M11 9 5.500 27M11 9 8.500 29M11 9v20M11 9l2.500 20M11 9l5.500 18" />
          <circle cx="11" cy="9" r="2.200" />
        </pattern>
      </defs>
      <rect width="100%" height="30" fill="url(#tassel)" />
    </svg>
  </div>
);

const DUE: Record<number, [string, string]> = {
  9: ['By the 9th', 'PAYE, Housing Levy, NITA, NSSF and SHIF for last month.'],
  20: ['By the 20th', 'VAT or turnover tax for last month, even if it is nil.'],
};
/** The two days a month that matter, on this month as it stands today. */
function Dates() {
  const box = useRef<HTMLElement>(null),
    seen = useSeen(box, 0.3),
    now = new Date(),
    day = now.getDate(),
    last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const next = day <= 9 ? 9 : day <= 20 ? 20 : last + 9,
    left = next - day,
    on = new Date(now.getFullYear(), now.getMonth(), next).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  return (
    <section className={`dates${seen ? ' play' : ''}`} ref={box}>
      <div className="wrap">
        <h2>It watches the calendar for you</h2>
        <p className="next">
          The next filing date is <b>{on}</b>, {left === 0 ? 'which is today' : left === 1 ? 'which is tomorrow' : `in ${left} days`}.
        </p>
        <ol aria-hidden>
          {Array.from({ length: last }, (_, i) => (
            <li key={i} className={`${DUE[i + 1] ? 'due' : ''}${i + 1 === day ? ' today' : ''}`}>
              {i + 1}
            </li>
          ))}
        </ol>
        <dl>
          {Object.values(DUE).map(([d, what]) => (
            <div key={d}>
              <dt>{d}</dt>
              <dd>{what}</dd>
            </div>
          ))}
          <div>
            <dt>Within 5 working days</dt>
            <dd>Tax you withheld from a supplier, counted from the day you paid them.</dd>
          </div>
        </dl>
        <p className="muted">The amounts come from your own books. When a date falls on a weekend, you are told the Friday before.</p>
      </div>
    </section>
  );
}

const ALSO: [string, string][] = [
  ['Photograph a receipt', 'The photo stays with the expense, so it is there when someone asks.'],
  ['Run more than one shop', 'Stock, sales and profit for each branch, and goods moved between them.'],
  ['Follow expiry dates', 'What expires first is sold first. Expired goods cannot be sold.'],
  ['Bring what you have', 'Lists from QuickBooks, Sage or Excel, checked row by row before they go in.'],
  ['Work with your accountant', 'Their own sign-in, and all their clients on one screen.'],
  ['Use it in Kiswahili', 'Change the language from the menu, whenever you like.'],
];
const RULES: [string, string][] = [
  ['Every entry balances.', 'If the two sides do not match, it is refused. There is no way to save half a transaction.'],
  ['Nothing posted is erased.', 'A mistake is cancelled with a new entry, so you can always see what happened and who did it.'],
  [
    'Each business is kept apart.',
    'Only the people you add can open it. You choose what each one sees and changes, and can ask for a code from their phone too.',
  ],
];
