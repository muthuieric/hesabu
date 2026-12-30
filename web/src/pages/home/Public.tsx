import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { Logo } from '../../components/Logo';
import { Icon } from '../../components/nav';
import { Field, Menu, Problem, Text, PHONE } from '../../components/ui';
import { api, useSend } from '../../lib/api';
import { contactLink, useOptions } from './SignIn';

const PAGES: [string, string][] = [
  ['/features', 'Features'],
  ['/questions', 'Questions'],
  ['/about', 'About'],
  ['/contact', 'Contact'],
];
/** Asks for an account, or makes one straight away on a server that is open to everyone. */
export function JoinLink({ look }: { look: string }) {
  const o = useOptions();
  return (
    <Link className={look} to="/sign-up">
      {o?.openSignUp ? 'Create an account' : 'Request access'}
    </Link>
  );
}
export function PublicTop() {
  const links = PAGES.map(([to, name]) => (
    <NavLink key={to} to={to}>
      {name}
    </NavLink>
  ));
  return (
    <div className="wrap top">
      <Link to="/" className="home-link" aria-label="Hesabu, home">
        <Logo />
      </Link>
      <nav className="site-links" aria-label="Main">
        {links}
      </nav>
      <nav className="site-account" aria-label="Account">
        <Link to="/sign-in">Sign in</Link>
        <JoinLink look="button gold" />
        <Menu
          className="right site-menu"
          label={
            <>
              <Icon name="more" />
              <span className="sr">Menu</span>
            </>
          }
        >
          {links}
          <Link to="/sign-in">Sign in</Link>
        </Menu>
      </nav>
    </div>
  );
}
export function PublicFoot() {
  const o = useOptions();
  return (
    <footer className="site-foot">
      <div className="wrap">
        <div>
          <Logo />
          <p>Accounting for small businesses in Kenya.</p>
          {o?.operator && <p>{o.operator}</p>}
        </div>
        <nav aria-label="Footer">
          {PAGES.map(([to, name]) => (
            <Link key={to} to={to}>
              {name}
            </Link>
          ))}
        </nav>
        <nav aria-label="Account and terms">
          <Link to="/sign-in">Sign in</Link>
          <JoinLink look="" />
          <Link to="/terms">Terms</Link>
          <Link to="/privacy">Privacy</Link>
        </nav>
      </div>
    </footer>
  );
}
function Frame({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | Hesabu`;
    window.scrollTo(0, 0);
  }, [title]);
  return (
    <div className="landing site">
      <header className="hero">
        <PublicTop />
        <div className="wrap site-title">
          <h1>{title}</h1>
          <p>{lead}</p>
        </div>
        <div className="kikoy" aria-hidden />
      </header>
      <main className="wrap">{children}</main>
      <PublicFoot />
    </div>
  );
}
const Next = () => (
  <section className="site-next">
    <h2>Ready to try it with your own books?</h2>
    <p className="calls">
      <JoinLink look="button primary big" />
      <Link to="/contact">Ask us something first</Link>
    </p>
  </section>
);

const FEATURES: [string, string, string, string[]][] = [
  [
    'sales',
    'Sales',
    'Get invoices out, and get paid.',
    [
      'Invoices, quotes and credit notes',
      'Private links where customers accept a quote and pay the deposit',
      'One page for each customer: every invoice, what they owe, and a button to pay',
      'Notes and follow-ups for each customer',
      'Invoices, bills and expenses that repeat, and reminders for late payers',
      'A till for the counter',
    ],
  ],
  [
    'purchases',
    'Purchases',
    'Know what you spend, and on what.',
    [
      'Expenses with a photo of the receipt',
      'Bills and what you still owe',
      'Purchase orders',
      'A second person to approve large payments',
    ],
  ],
  [
    'bank',
    'Banking and M-Pesa',
    'Your books agree with your bank.',
    [
      'Import bank and M-Pesa statements',
      'Match each line to an invoice or expense',
      'Ask a customer to pay by M-Pesa',
      'Several accounts and currencies',
    ],
  ],
  [
    'people',
    'Payroll',
    'Pay people correctly every month.',
    [
      'PAYE, NSSF, SHIF and Housing Levy',
      'Payslips and P9 forms',
      'Staff see their own payslips and ask for leave',
      'Leave, loans and advances',
      'Figures for each return',
    ],
  ],
  [
    'book',
    'Tax',
    'Fewer surprises from KRA.',
    ['VAT, turnover and withholding tax', 'A calendar of what is due', 'VAT return details line by line', 'eTIMS invoices'],
  ],
  [
    'box',
    'Stock',
    'What is on the shelf, and what it is worth.',
    ['Quantities and value for each product', 'Warnings when something runs low', 'Batches and expiry dates', 'More than one branch'],
  ],
  [
    'chart',
    'Reports',
    'See how the business is doing.',
    ['Profit and loss, and balance sheet', 'Cash flow', 'Who owes you, and for how long', 'Projects, with hours you can bill', 'Budgets'],
  ],
  [
    'gear',
    'People and access',
    'Everyone sees only their part.',
    ['Ready-made roles, or your own', 'Two-step sign-in', 'A record of who did what', 'Download all your data at any time'],
  ],
];
export function Features() {
  return (
    <Frame title="Features" lead="Start with invoices and expenses. Turn on the rest when you need it, and hide what you do not.">
      <div className="feature-list">
        {FEATURES.map(([icon, name, why, points]) => (
          <section key={name}>
            <Icon name={icon} />
            <h2>{name}</h2>
            <p>{why}</p>
            <ul>
              {points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <Next />
    </Frame>
  );
}

const QUESTIONS: [string, string][] = [
  [
    'How do I get an account?',
    'Press Request access and tell us about your business. Once your request is approved you get a link, and you choose your own password when you open it.',
  ],
  [
    'I work for a business that already uses Hesabu. What do I do?',
    'Ask its owner to add you under Settings, People. They send you a link, and you do not need to request access here.',
  ],
  [
    'Do I need to know accounting?',
    'No. You record invoices, payments and expenses in plain words, and Hesabu makes the accounting entries. Your accountant can see them and add their own.',
  ],
  [
    'Can I bring my customers, products and balances from another system?',
    'Yes. You can import lists from QuickBooks, Sage or Excel. Every row is checked before anything is saved.',
  ],
  [
    'Does it file my taxes?',
    'No. It works out the amounts, shows the dates and gives you the details to copy into the return. You file it yourself with KRA.',
  ],
  [
    'Who can see my books?',
    'Only the people you add, and you choose what each one sees. Each business is kept apart inside the database itself.',
  ],
  [
    'Does it work on a phone?',
    'Yes, in the browser. You can also add it to your home screen. The till keeps working for a while without internet.',
  ],
  [
    'Can I leave and take my records with me?',
    'Yes. The owner can download everything as spreadsheets at any time, under Settings, Your data.',
  ],
];
export function Questions() {
  return (
    <Frame title="Questions" lead="Short answers to what people ask most.">
      <div className="faq">
        {QUESTIONS.map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
      <section className="site-next">
        <h2>Is your question not here?</h2>
        <p className="calls">
          <Link className="button primary big" to="/contact">
            Contact us
          </Link>
        </p>
      </section>
    </Frame>
  );
}
export function About() {
  const o = useOptions();
  return (
    <Frame title="About Hesabu" lead="Hesabu is Swahili for accounts, and for sums. This is a tool for doing both.">
      <div className="prose">
        <h2>Why it exists</h2>
        <p>
          A shop, a workshop or a small agency keeps its records in many places: a receipt book, M-Pesa messages, a spreadsheet, somebody's
          memory. Hesabu puts them in one place, so that you know what you have, what you owe and who owes you.
        </p>
        <h2>Made for how business works in Kenya</h2>
        <p>
          M-Pesa is treated as a real account, not an afterthought. VAT, PAYE, NSSF, SHIF and the Housing Levy are built in, with the dates
          they are due. You can use it in English or Kiswahili.
        </p>
        <h2>What we hold to</h2>
        <ul>
          <li>Every entry balances, or it is refused.</li>
          <li>Nothing posted is quietly erased. A mistake is corrected with a new entry that everyone can see.</li>
          <li>Your records are yours. They are not sold or used for advertising, and you can download them whenever you like.</li>
        </ul>
        {o?.operator && (
          <>
            <h2>Who runs it</h2>
            <p>
              This service is run by {o.operator}
              {o.address && `, ${o.address}`}.
            </p>
          </>
        )}
      </div>
      <Next />
    </Frame>
  );
}

const EMPTY = { name: '', email: '', phone: '', business: '', message: '', website: '' };
/** What the two public forms share. "website" is hidden from people, and only programs fill it in. */
function useRequest(kind: 'access' | 'message') {
  const [f, setF] = useState(EMPTY),
    set = (k: keyof typeof EMPTY) => (v: string) => setF((now) => ({ ...now, [k]: v })),
    send = useSend(() => api('POST', '/requests', { kind, ...f }));
  const trap = (
    <div className="sr" aria-hidden="true">
      <input tabIndex={-1} autoComplete="off" name="website" value={f.website} onChange={(e) => set('website')(e.target.value)} />
    </div>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate(undefined);
  };
  return { f, set, send, trap, submit };
}
export function Contact() {
  const o = useOptions(),
    { f, set, send, trap, submit } = useRequest('message');
  return (
    <Frame title="Contact" lead="Ask a question, report a problem, or tell us what you need.">
      <div className="site-split">
        <div className="prose">
          <h2>Before you write</h2>
          <p>
            Many answers are on the <Link to="/questions">Questions</Link> page. To open books for your business, use{' '}
            <Link to="/sign-up">Request access</Link> instead.
          </p>
          {o?.contact && (
            <>
              <h2>{o.contact.includes('@') ? 'Email' : 'WhatsApp'}</h2>
              <p>
                <a href={contactLink(o.contact)}>{o.contact}</a>
              </p>
            </>
          )}
          {o?.address && (
            <>
              <h2>Address</h2>
              <p>{o.address}</p>
            </>
          )}
        </div>
        {send.isSuccess ? (
          <div className="site-form" role="status">
            <h2>Message sent</h2>
            <p>
              Thank you, {f.name}. We will answer you at {f.email}.
            </p>
            <p>
              <Link to="/">Back to the home page</Link>
            </p>
          </div>
        ) : (
          <form className="site-form" onSubmit={submit}>
            <h2>Send a message</h2>
            <Text label="Your name" value={f.name} set={set('name')} required maxLength={100} autoComplete="name" />
            <Text label="Email" type="email" value={f.email} set={set('email')} required maxLength={200} autoComplete="email" />
            <Text label="Phone (optional)" value={f.phone} set={set('phone')} {...PHONE} autoComplete="tel" />
            <Field label="Message">
              {(id) => (
                <textarea id={id} rows={5} required maxLength={2000} value={f.message} onChange={(e) => set('message')(e.target.value)} />
              )}
            </Field>
            {trap}
            <Problem error={send.error} />
            <button className="primary wide" disabled={send.isPending}>
              Send message
            </button>
          </form>
        )}
      </div>
    </Frame>
  );
}
/** Where a new business asks to join. It makes no account: the person who runs this server decides first. */
export function RequestAccess() {
  const { f, set, send, trap, submit } = useRequest('access');
  return (
    <Frame title="Request access" lead="We open each account by hand, so tell us a little about your business first.">
      <div className="site-split">
        <div className="prose">
          <h2>What happens next</h2>
          <ol className="steps">
            <li>You send this form.</li>
            <li>We read it and decide.</li>
            <li>If it is approved, you get a link by email or WhatsApp. It works for 7 days.</li>
            <li>You open the link, choose your own password and set up your business.</li>
          </ol>
          <p className="muted">Does your employer use Hesabu? Ask them to add you instead. You do not need this form.</p>
          <p>
            Already have an account? <Link to="/sign-in">Sign in</Link>
          </p>
        </div>
        {send.isSuccess ? (
          <div className="site-form" role="status">
            <h2>Request sent</h2>
            <p>
              Thank you, {f.name}. If it is approved, your link goes to {f.email}
              {f.phone && ` or ${f.phone}`}.
            </p>
            <p>
              <Link to="/features">See what Hesabu does</Link>
            </p>
          </div>
        ) : (
          <form className="site-form" onSubmit={submit}>
            <h2>Your details</h2>
            <Text label="Your name" value={f.name} set={set('name')} required maxLength={100} autoComplete="name" />
            <Text label="Business name" value={f.business} set={set('business')} required maxLength={120} autoComplete="organization" />
            <Text
              label="Email"
              type="email"
              value={f.email}
              set={set('email')}
              required
              maxLength={200}
              autoComplete="email"
              hint="You will sign in with this address."
            />
            <Text
              label="WhatsApp number (optional)"
              type="tel"
              value={f.phone}
              set={set('phone')}
              maxLength={30}
              autoComplete="tel"
              placeholder="0712 345 678"
            />
            <Field label="Anything we should know? (optional)">
              {(id) => <textarea id={id} rows={3} maxLength={2000} value={f.message} onChange={(e) => set('message')(e.target.value)} />}
            </Field>
            {trap}
            <Problem error={send.error} />
            <button className="primary wide" disabled={send.isPending}>
              Send request
            </button>
            <p className="muted">
              We use this only to answer you. See the <Link to="/privacy">privacy page</Link>.
            </p>
          </form>
        )}
      </div>
    </Frame>
  );
}
