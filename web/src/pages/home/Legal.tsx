import { ReactNode, useEffect } from 'react';
import { PublicFoot, PublicTop } from './Public';
import { useOptions } from './SignIn';

/** When either page last changed. Update it whenever you change the words. */
const CHANGED = '29 December 2026';
function Paper({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} | Hesabu`;
    window.scrollTo(0, 0);
  }, [title]);
  return (
    <div className="landing legal">
      <header className="hero">
        <PublicTop />
        <div className="kikoy" aria-hidden />
      </header>
      <main className="wrap">
        <h1>{title}</h1>
        <p className="muted">Last changed on {CHANGED}.</p>
        {children}
      </main>
      <PublicFoot />
    </div>
  );
}
/** Who offers the service. It comes from OPERATOR_NAME, OPERATOR_ADDRESS and CONTACT on the server. */
function useWho() {
  const o = useOptions() as { operator?: string | null; address?: string | null; contact?: string | null; plans?: unknown[] } | undefined;
  return {
    name: o?.operator ?? 'the person or company that runs this website',
    contact: [o?.address, o?.contact].filter(Boolean).join(', '),
    paid: (o?.plans?.length ?? 0) > 0,
  };
}

export function Terms() {
  const w = useWho();
  return (
    <Paper title="Terms of service">
      <p>
        These terms are an agreement between you and {w.name}, who offers Hesabu. By creating an account you accept them. If you accept for
        a business, you confirm that you may do so.
      </p>
      <h2>What Hesabu does</h2>
      <p>
        Hesabu is software for keeping business records: invoices, costs, stock, payroll and reports. It is a tool. It is not an accountant,
        a tax agent or a lawyer, and it does not file returns for you.
      </p>
      <h2>Your account</h2>
      <ul>
        <li>
          Give your real name and email, keep your password to yourself, and use two-step sign-in if you handle other people's pay or money.
        </li>
        <li>You choose who can open your business and what they can do. What they do there counts as done by you.</li>
        <li>Tell us at once if you think someone else has got in.</li>
      </ul>
      <h2>Your records</h2>
      <ul>
        <li>Your records belong to you. We use them only to run the service for you.</li>
        <li>You can download everything at any time, also after a subscription ends.</li>
        <li>
          You are responsible for what you enter, for checking figures before you file or pay, and for keeping records as long as the law
          asks.
        </li>
        <li>Tax rates and rules change. We work to keep them right, but check important amounts with KRA or your accountant.</li>
      </ul>
      {w.paid && (
        <>
          <h2>Paying</h2>
          <ul>
            <li>A new business may start with a free trial. After it, the price of the plan you choose is paid in advance.</li>
            <li>
              If a payment is late, you get some days to pay. After that you can still see and download your records, but cannot add to them
              until you pay.
            </li>
            <li>You can stop at any time by not renewing. Unless the law says otherwise, a period already paid for is not refunded.</li>
            <li>We tell you at least 30 days before a price goes up.</li>
          </ul>
        </>
      )}
      <h2>What you may not do</h2>
      <ul>
        <li>Use Hesabu for anything illegal, including false invoices or false tax records.</li>
        <li>Send messages to people who have not agreed to hear from you.</li>
        <li>Try to get into someone else's business, or overload or break the service.</li>
      </ul>
      <h2>If something goes wrong</h2>
      <p>
        We take care to keep Hesabu running and your records safe, but we cannot promise that it never stops or never has a mistake. As far
        as the law allows, we are not responsible for indirect losses, such as lost profit, penalties or lost chances, and our total
        responsibility to you is limited to what you paid for Hesabu in the 12 months before. Nothing here limits responsibility that the
        law does not let anyone limit.
      </p>
      <h2>Ending</h2>
      <p>
        You can leave at any time. We may close an account that breaks these terms or the law, after telling you why, and we give you a fair
        chance to download your records first unless the law forbids it.
      </p>
      <h2>Changes and law</h2>
      <p>
        We tell you before these terms change in a way that matters. The law of Kenya applies, and Kenyan courts decide any dispute we
        cannot settle by talking.
      </p>
      {w.contact && (
        <>
          <h2>Reaching us</h2>
          <p>
            {w.name}, {w.contact}
          </p>
        </>
      )}
    </Paper>
  );
}
export function Privacy() {
  const w = useWho();
  return (
    <Paper title="Privacy">
      <p>
        This page says what personal information Hesabu holds, why, and what you can ask for under Kenya's Data Protection Act, 2019. Hesabu
        is run by {w.name}.
      </p>
      <h2>Two kinds of information</h2>
      <p>
        <b>About you, the person with an account.</b> For this we decide how it is used, so we are the data controller.
      </p>
      <p>
        <b>About other people, which a business enters.</b> Customers, suppliers and employees. The business decides what to enter and why,
        so it is the data controller. We only keep it for them, as a data processor. If a business has recorded something about you, ask
        that business first.
      </p>
      <h2>What is kept about you</h2>
      <ul>
        <li>Your name, email and a scrambled form of your password that cannot be turned back into it.</li>
        <li>
          When you sign in, from what kind of device, and what you change in a business. This keeps accounts safe and shows who did what.
        </li>
        <li>
          If you request access or send a message: your name, email, phone number, business name and what you wrote. It is used only to
          answer you, and you can ask for it to be deleted.
        </li>
        <li>If your business pays for Hesabu, what was paid, when, the M-Pesa code, and the phone number asked to pay.</li>
        <li>
          If someone sends you a link to a quote, an invoice or a page with all of them: when it was first opened, and the name and message
          you give with an answer.
        </li>
      </ul>
      <h2>What is not done</h2>
      <ul>
        <li>Your information is not sold, and not used for advertising.</li>
        <li>There are no trackers. One cookie keeps you signed in. The till keeps product names and unsent sales on its own device.</li>
        <li>
          Whoever runs Hesabu sees the names of businesses and when they were last used, and not their books, except when needed to repair a
          fault or when the law requires it.
        </li>
      </ul>
      <h2>Who else receives something</h2>
      <p>Only the services a business turns on, and only what each one needs:</p>
      <ul>
        <li>Safaricom, to ask for and confirm M-Pesa payments: the phone number and amount.</li>
        <li>
          Paystack, if you pay an invoice or a Hesabu subscription by card: your email, the amount, and the card details you type on its own
          page.
        </li>
        <li>KRA, for eTIMS invoices: the invoice, with the buyer's name and PIN.</li>
        <li>An email provider, for the messages a business sends, and Africa's Talking for text messages.</li>
        <li>Cloudinary, for the logo of a business.</li>
        <li>
          Anthropic, only if the owner turns on receipt reading and freer answers: the receipt photo, or the question and the figures needed
          to answer it.
        </li>
        <li>The companies that host the server and the encrypted backups.</li>
      </ul>
      <p>Some of these store information outside Kenya. They are used only where the law allows it.</p>
      <h2>How long</h2>
      <p>
        Records stay as long as the business uses Hesabu. Kenyan tax law asks businesses to keep their records for at least five years, so
        posted entries are not erased before that. When a business leaves, its records are deleted once that time has passed, or sooner if
        the owner asks and the law allows it.
      </p>
      <h2>What you can ask for</h2>
      <ul>
        <li>To see what is held about you, and to get a copy.</li>
        <li>To have mistakes corrected, and to have it deleted when there is no longer a reason to keep it.</li>
        <li>To object to a use of it, or to take back a permission you gave.</li>
      </ul>
      <p>
        {w.contact ? `Write to ${w.contact}. ` : 'Ask the person who gave you access to Hesabu. '}If you are not satisfied, you can complain
        to the Office of the Data Protection Commissioner at odpc.go.ke.
      </p>
      <h2>If something leaks</h2>
      <p>
        If personal information is lost or seen by someone it should not be, we tell the Commissioner within 72 hours and the people
        affected as soon as we can.
      </p>
    </Paper>
  );
}
