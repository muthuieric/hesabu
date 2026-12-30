import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog, Field, Load, Problem, Select, Text, PHONE } from '../../components/ui';
import { api, Decimal, download, FileOf, money, shrink, today, upload, useGet, useSend } from '../../lib/api';
export function EmailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const draft = useGet<{ to: string; subject: string; message: string }>(`/documents/${id}/email`);
  const [f, setF] = useState<{ to: string; subject: string; message: string } | null>(null);
  useEffect(() => {
    if (draft.data && !f) setF(draft.data);
  }, [draft.data, f]);
  const send = useSend(() => api('POST', `/documents/${id}/email`, f), onClose);
  return (
    <Dialog title="Email with PDF attached" onClose={onClose}>
      <Problem error={draft.error} />
      {f && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <Text label="To" type="email" value={f.to} set={(to) => setF({ ...f, to })} required />
          <Text label="Subject" value={f.subject} set={(subject) => setF({ ...f, subject })} required />
          <Field label="Message">
            {(i) => <textarea id={i} rows={9} required value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} />}
          </Field>
          <Problem error={send.error} />
          <div className="form-actions">
            <button className="primary" disabled={send.isPending}>
              {send.isPending ? 'Sending…' : 'Send email'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function Files({ of, files, edit }: { of: FileOf; files: any[]; edit: boolean }) {
  const add = useSend(async (f: File) => upload(await shrink(f), f.name, of)),
    open = useSend((f: any) => download(`/files/${f.id}`, f.filename)),
    drop = useSend((f: string) => api('DELETE', `/files/${f}`));
  if (!files.length && !edit) return null;
  return (
    <section>
      {files.length > 0 && <h2>Files</h2>}
      {files.length > 0 && (
        <ul className="log">
          {files.map((f) => (
            <li key={f.id}>
              <button className="link" onClick={() => open.mutate(f)}>
                {f.filename}
              </button>
              {edit && (
                <button className="quiet" onClick={() => window.confirm(`Remove ${f.filename}?`) && drop.mutate(f.id)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Problem error={add.error ?? open.error ?? drop.error} />
      {edit && (
        <label className="button file">
          {add.isPending ? 'Adding…' : 'Add a file or photo'}
          <input
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) add.mutate(f);
            }}
          />
        </label>
      )}
    </section>
  );
}

/** A private link for the customer. They need no account, and see only one document, or everything of their own. */
export function ShareDialog({ id, contact, org, onClose }: { id: string; contact?: boolean; org: string; onClose: () => void }) {
  const at = `/${contact ? 'contacts' : 'documents'}/${id}/link`,
    [copied, setCopied] = useState(false),
    make = useSend(() => api('POST', at)),
    stop = useSend(() => api('DELETE', at), onClose),
    d = make.data;
  useEffect(() => make.mutate(undefined), []);
  const base = d?.publicUrl || location.origin,
    url = d ? `${base}${d.path}` : '',
    here = /\/\/(localhost|127\.|\[::1\])/.test(base);
  const what = d?.kind === 'quote' ? 'quote' : d?.kind === 'invoice' ? 'invoice' : 'credit note';
  const text =
      d &&
      (contact
        ? `Hello ${d.contact}, here are your invoices from ${org}, and what is left to pay: ${url}`
        : `Hello ${d.contact}, here is ${what} ${d.number} from ${org}: ${url}`),
    phone = (d?.phone ?? '').replace(/\D/g, '').replace(/^0(?=[17]\d{8}$)/, '254');
  return (
    <Dialog title="Share with the customer" onClose={onClose}>
      <Problem error={make.error ?? stop.error} />
      {d && (
        <div className="stack">
          <p>
            {contact
              ? 'One page with all their invoices and quotes, what they owe, and a button to pay. It is always up to date, so you send it once.'
              : d.kind === 'quote'
                ? 'They can read the quote, download it, and accept or decline it. If you ask for a deposit, they can pay it there too.'
                : d.kind === 'invoice'
                  ? 'They can read the invoice, download it and see how to pay. If M-Pesa is connected they can pay from the page.'
                  : 'They can read the credit note and download it.'}
          </p>
          <Field
            label="Private link"
            hint={
              contact ? 'Anyone who has this link can see what this customer owes.' : 'Anyone who has this link can open this one document.'
            }
          >
            {(i) => <input id={i} readOnly value={url} onFocus={(e) => e.target.select()} />}
          </Field>
          {here && (
            <p className="notice warn">
              This link opens only on this computer, because Hesabu is running here. Customers can use it once Hesabu has a web address of
              its own (PUBLIC_URL in api/.env).
            </p>
          )}
          <div className="form-actions">
            <button
              type="button"
              className="quiet late"
              disabled={stop.isPending}
              onClick={() =>
                window.confirm('Turn this link off? Anyone you sent it to will no longer be able to open it.') && stop.mutate(undefined)
              }
            >
              Turn off link
            </button>
            <a className="button" target="_blank" rel="noreferrer" href={`https://wa.me/${phone}?text=${encodeURIComponent(text!)}`}>
              Send on WhatsApp
            </a>
            <button
              type="button"
              className="primary"
              onClick={async () => {
                await navigator.clipboard.writeText(url);
                setCopied(true);
              }}
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

export function MpesaDialog({ d, onClose }: { d: any; onClose: () => void }) {
  const [phone, setPhone] = useState<string>(d.phone ?? ''),
    [amount, setAmount] = useState(d.balance.split('.')[0]);
  const send = useSend(() => api('POST', '/mpesa/requests', { documentId: d.id, phone, amount: amount.trim() }), onClose);
  return (
    <Dialog title="Ask for payment by M-Pesa" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>The customer gets a prompt on their phone and enters their PIN. The payment is recorded when Safaricom confirms it.</p>
        <div className="grid2">
          <Text label="Phone number" value={phone} set={setPhone} required {...PHONE} />
          <Text label="Amount, whole shillings" value={amount} set={setAmount} required inputMode="numeric" pattern="\s*[1-9]\d*\s*" />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Send prompt
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function ConvertDialog({ id, order, onClose }: { id: string; order: boolean; onClose: () => void }) {
  const nav = useNavigate(),
    [d, setD] = useState(today()),
    [days, setDays] = useState('30');
  const send = useSend(
    () => api('POST', `/documents/${id}/convert`, { date: d, dueDays: Number(days) }),
    (r) => nav(`/${order ? 'bills' : 'invoices'}/${r.id}`),
  );
  return (
    <Dialog title={order ? 'Create bill from order' : 'Create invoice from quote'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          {order
            ? 'This creates a draft bill. If only part of the goods came, change the quantities before posting. You can bill the rest later.'
            : 'This marks the quote as accepted and creates a draft invoice you can check before posting.'}
        </p>
        <div className="grid2">
          <Text label={order ? 'Bill date' : 'Invoice date'} type="date" value={d} set={setD} required />
          <Text label="Days to pay" type="number" min={0} max={365} value={days} set={setDays} required />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            {order ? 'Create bill' : 'Create invoice'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** An invoice for part of a quote, before the work starts. */
export function DepositDialog({ id, percent, onClose }: { id: string; percent: number | null; onClose: () => void }) {
  const nav = useNavigate(),
    [p, setP] = useState(String(percent ?? 50)),
    [d, setD] = useState(today()),
    [days, setDays] = useState('0');
  const send = useSend(
    () => api('POST', `/documents/${id}/deposit`, { date: d, dueDays: Number(days), percent: Number(p) }),
    (r) => nav(`/invoices/${r.id}`),
  );
  return (
    <Dialog title="Create a deposit invoice" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          For a deposit paid by bank or cash. It marks the quote as accepted and posts an invoice for this part. The invoice you create
          later is for the rest.
        </p>
        <div className="grid3">
          <Text label="Part of the quote, %" type="number" min={1} max={90} value={p} set={setP} required />
          <Text label="Invoice date" type="date" value={d} set={setD} required />
          <Text label="Days to pay" type="number" min={0} max={365} value={days} set={setDays} required />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Post deposit invoice
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Sets money that arrived against one invoice, or against everything its customer owes. */
export function AllocateDialog({
  r,
  from,
  path,
  none,
  onClose,
}: {
  r: any;
  from: string;
  path: string;
  none: string;
  onClose: () => void;
}) {
  const q = useGet('/documents?kind=invoice&status=open&size=500'),
    [id, setId] = useState('');
  const send = useSend(() => api('POST', path, id === 'all' ? { contactId: r.contact_id } : { documentId: id }), onClose);
  return (
    <Dialog title={`${money(r.amount)} from ${from}`} onClose={onClose}>
      <Load q={q}>
        {(d) => {
          const open = d.rows.filter((x: any) => x.currency === 'KES'),
            fit = open.filter((x: any) => !new Decimal(x.balance).lessThan(r.amount)),
            theirs = open.filter((x: any) => r.contact_id && x.contact_id === r.contact_id),
            all = theirs.reduce((a: Decimal, x: any) => a.plus(x.balance), new Decimal(0));
          const options = [
            ...(theirs.length > 1 && !all.lessThan(r.amount)
              ? [['all', `All that ${r.contact} owes, oldest first`] as [string, string]]
              : []),
            ...fit.map((x: any) => [x.id, `${x.number}, ${x.contact}, ${money(x.balance)} left`] as [string, string]),
          ];
          return (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send.mutate(undefined);
              }}
            >
              {options.length === 0 ? (
                <p>{none}</p>
              ) : (
                <Select label="Invoice" value={id} set={setId} placeholder="Choose…" options={options} />
              )}
              <Problem error={send.error} />
              <div className="form-actions">
                <button className="primary" disabled={!id || send.isPending}>
                  Record payment
                </button>
              </div>
            </form>
          );
        }}
      </Load>
    </Dialog>
  );
}

export function CreditDialog({ d, onClose }: { d: any; onClose: () => void }) {
  const other = { invoice: 'credit_note', credit_note: 'invoice', bill: 'supplier_credit', supplier_credit: 'bill' }[d.kind as string]!,
    giving = other === 'invoice' || other === 'bill';
  const q = useGet(`/documents?kind=${other}&status=open&size=200&contactId=${d.contact_id}`);
  const [pick, setPick] = useState(''),
    [amount, setAmount] = useState(''),
    [on, setOn] = useState(today());
  const smaller = (a: string, b: string) => Decimal.min(a, b).toFixed(2);
  const choose = (id: string) => {
    setPick(id);
    const o = q.data?.rows.find((r: any) => r.id === id);
    if (o) setAmount(smaller(o.balance, d.balance));
  };
  const send = useSend(
    () =>
      api('POST', '/credits', {
        creditId: giving ? d.id : pick,
        invoiceId: giving ? pick : d.id,
        amount: amount.trim(),
        date: on,
      }),
    onClose,
  );
  return (
    <Dialog title={giving ? `Use on ${other === 'bill' ? 'a bill' : 'an invoice'}` : 'Use a credit'} onClose={onClose}>
      <Load q={q}>
        {(r) =>
          r.rows.length === 0 ? (
            <p>
              {d.contact} has no {giving ? `unpaid ${other}s` : 'unused credits'}.
            </p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send.mutate(undefined);
              }}
            >
              <Select
                label={other === 'invoice' ? 'Invoice' : other === 'bill' ? 'Bill' : 'Credit'}
                value={pick}
                set={choose}
                placeholder="Choose…"
                options={r.rows.map((o: any) => [o.id, `${o.number}, ${money(o.balance)} left`])}
              />
              <div className="grid2">
                <Text
                  label="Amount"
                  value={amount}
                  set={setAmount}
                  required
                  inputMode="decimal"
                  pattern="\s*\d+(\.\d{1,2})?\s*"
                  title="An amount like 1500.00, without commas"
                />
                <Text label="Date" type="date" value={on} set={setOn} required />
              </div>
              <Problem error={send.error} />
              <div className="form-actions">
                <button className="primary" disabled={send.isPending}>
                  Use credit
                </button>
              </div>
            </form>
          )
        }
      </Load>
    </Dialog>
  );
}

/** Email, a text or WhatsApp, with the words ready to change. WhatsApp opens with the message typed in, and you press send yourself. */
export function RemindDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useGet(`/reminders/${id}`),
    d = q.data;
  const [way, setWay] = useState(''),
    [text, setText] = useState('');
  const ways: [string, string][] = d
    ? ([
        d.email && ['email', `Email to ${d.email}`],
        d.phone && d.canSms && ['sms', `Text message to ${d.phone}`],
        d.phone && ['whatsapp', `WhatsApp to ${d.phone}`],
      ].filter(Boolean) as [string, string][])
    : [];
  const choose = (w: string) => {
    setWay(w);
    setText(w === 'email' ? d.long : d.short);
  };
  useEffect(() => {
    if (d && !way && ways[0]) choose(ways[0][0]);
  }, [d]);
  const send = useSend(() => api('POST', `/reminders/${id}`, { channel: way, message: text }), onClose);
  return (
    <Dialog title="Remind the customer" onClose={onClose}>
      <Load q={q}>
        {(d) => (
          <>
            {ways.length === 0 ? (
              <p>Add an email address or a mobile number to this customer first. Texts also need Africa's Talking, under Settings.</p>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (way === 'whatsapp') {
                    window.open(`https://wa.me/${d.phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
                    onClose();
                  } else send.mutate(undefined);
                }}
              >
                <Select label="How" value={way} set={choose} options={ways} />
                <Field
                  label="Message"
                  hint={
                    way === 'sms' ? `${text.length} letters. One text holds 160.` : way === 'email' ? 'The invoice is attached.' : undefined
                  }
                >
                  {(i) => (
                    <textarea
                      id={i}
                      rows={8}
                      required
                      maxLength={way === 'sms' ? 459 : 2000}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                  )}
                </Field>
                <Problem error={send.error} />
                <div className="form-actions">
                  <button className="primary" disabled={send.isPending}>
                    {way === 'whatsapp' ? 'Open WhatsApp' : send.isPending ? 'Sending…' : 'Send reminder'}
                  </button>
                </div>
              </form>
            )}
            {d.sent.length > 0 && (
              <>
                <h2>Sent before</h2>
                <ul className="log">
                  {d.sent.map((s: any) => (
                    <li key={s.id}>
                      {s.error ? <span className="late">Not delivered</span> : s.channel === 'sms' ? 'Text' : 'Email'} to {s.recipient}
                      <small>
                        {new Date(s.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} {s.error}
                      </small>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Load>
    </Dialog>
  );
}
