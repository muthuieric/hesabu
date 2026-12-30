import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Empty, LinkButton, Load, Page, Problem, Select, Text, useAccounts, useOrg, PIN } from '../../components/ui';
import { api, date, useGet, useSend } from '../../lib/api';

const ENV: [string, string][] = [
  ['sandbox', 'Test (sandbox)'],
  ['production', 'Live'],
];
export function Connections() {
  const owner = useOrg().role === 'owner';
  return (
    <Page title="Connections">
      {!owner ? (
        <Empty>Only the owner can change connections.</Empty>
      ) : (
        <div className="folds">
          <MpesaForm />
          <CardForm />
          <EtimsForm />
          <AiForm />
          <details className="fold">
            <summary>
              <h2>Other software</h2>
              <small>Let your website or another system in, with a key.</small>
            </summary>
            <p className="muted">
              Let your website or another system add invoices or read stock, with a key that has only the rights you give it.
            </p>
            <LinkButton to="/settings/keys">Access keys</LinkButton>
          </details>
        </div>
      )}
    </Page>
  );
}

function AiForm() {
  const q = useGet<{ available: boolean; enabled: boolean }>('/ai'),
    set = useSend((enabled: boolean) => api('PUT', '/ai', { enabled }));
  return (
    <details className="fold">
      <summary>
        <h2>Receipt reading and freer answers {q.data && <Badge s={q.data.enabled ? ['On', 'good'] : ['Off', 'plain']} />}</h2>
        <small>Fill in expenses from a photo.</small>
      </summary>
      <p className="muted">
        Reads a receipt photo and fills in the expense for you to check. Each photo, and the names of your expense accounts, are sent to
        Anthropic, the company behind Claude, through your own API key. It also lets Ask Hesabu understand freer questions: your question
        and the figures needed to answer it are sent too. Each use costs a small amount. Without it, Ask Hesabu still works at no cost.
      </p>
      <Load q={q}>
        {(d) =>
          d.available ? (
            <button disabled={set.isPending} onClick={() => set.mutate(!d.enabled)}>
              {d.enabled ? 'Turn off' : 'Turn on'}
            </button>
          ) : (
            <p>Add ANTHROPIC_API_KEY to api/.env to make this available.</p>
          )
        }
      </Load>
      <Problem error={set.error} />
    </details>
  );
}

/** Money settings ask for it again, in case someone else is at an owner's open computer. */
const Password = (p: { value: string; set: (v: string) => void }) => (
  <Text label="Your password" type="password" autoComplete="current-password" required hint="Needed to change where money goes." {...p} />
);
function NewAddress({ path, children }: { path: string; children: ReactNode }) {
  const [open, setOpen] = useState(false),
    [password, setPassword] = useState('');
  const send = useSend(
    () => api('POST', path, { password }),
    () => {
      setOpen(false);
      setPassword('');
    },
  );
  return (
    <>
      <p className="muted">{children}</p>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <Text label="Your password" type="password" autoComplete="current-password" value={password} set={setPassword} required />
          <Problem error={send.error} />
          <div className="form-actions">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button className="primary" disabled={send.isPending}>
              Make a new address
            </button>
          </div>
        </form>
      ) : (
        <p>
          <button onClick={() => setOpen(true)}>Make a new address</button>{' '}
          {send.isSuccess && <span role="status">Done. The old address no longer works.</span>}
        </p>
      )}
    </>
  );
}

function MpesaForm() {
  const q = useGet('/mpesa/settings'),
    { bank } = useAccounts();
  const [f, setF] = useState({
      environment: 'sandbox',
      kind: 'paybill',
      shortcode: '',
      till: '',
      accountId: '',
      consumerKey: '',
      consumerSecret: '',
      passkey: '',
      password: '',
    }),
    set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const s = q.data?.settings;
  useEffect(() => {
    if (s)
      setF((x) => ({
        ...x,
        environment: s.environment,
        kind: s.kind,
        shortcode: s.shortcode,
        till: s.till ?? '',
        accountId: s.account_id,
      }));
  }, [s]);
  const save = useSend(
      () => api('PUT', '/mpesa/settings', f),
      () => setF((x) => ({ ...x, consumerKey: '', consumerSecret: '', passkey: '', password: '' })),
    ),
    reg = useSend(() => api('POST', '/mpesa/register'));
  const saved = s ? 'Saved. Leave empty to keep it.' : undefined;
  return (
    <details className="fold">
      <summary>
        <h2>M-Pesa {s && <Badge s={s.environment === 'production' ? ['Live', 'good'] : ['Test', 'warn']} />}</h2>
        <small>Phone prompts, paybill and till payments.</small>
      </summary>
      <p className="muted">
        Ask customers to pay by phone prompt, and record paybill or till payments by themselves. You get these details from Safaricom's
        Daraja portal.
      </p>
      <Load q={q}>
        {(d) => (
          <>
            {!d.publicUrl && (
              <p className="notice warn">Set PUBLIC_URL in api/.env to the https address of this app, so Safaricom can reach it.</p>
            )}
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(undefined);
              }}
            >
              <div className="grid2">
                <Select label="Mode" value={f.environment} set={set('environment')} options={ENV} />
                <Select
                  label="You have a"
                  value={f.kind}
                  set={set('kind')}
                  options={[
                    ['paybill', 'Paybill'],
                    ['till', 'Till'],
                  ]}
                />
                <Text
                  label={f.kind === 'till' ? 'Store or head office number' : 'Paybill number'}
                  value={f.shortcode}
                  set={set('shortcode')}
                  required
                  inputMode="numeric"
                />
                {f.kind === 'till' && <Text label="Till number" value={f.till} set={set('till')} required inputMode="numeric" />}
                <Select label="Money arrives in" value={f.accountId} set={set('accountId')} options={bank} placeholder="Choose…" />
              </div>
              <Text
                label="Consumer key"
                type="password"
                autoComplete="new-password"
                value={f.consumerKey}
                set={set('consumerKey')}
                required={!s}
                hint={saved}
              />
              <Text
                label="Consumer secret"
                type="password"
                autoComplete="new-password"
                value={f.consumerSecret}
                set={set('consumerSecret')}
                required={!s}
                hint={saved}
              />
              <Text
                label="Passkey"
                type="password"
                autoComplete="new-password"
                value={f.passkey}
                set={set('passkey')}
                required={!s}
                hint={saved}
              />
              <Password value={f.password} set={set('password')} />
              <Problem error={save.error} />
              <div className="form-actions">
                {save.isSuccess && <span role="status">Saved</span>}
                <button className="primary" disabled={save.isPending}>
                  Save M-Pesa
                </button>
              </div>
            </form>
            {s && (
              <>
                <p>
                  {s.registered_at
                    ? `Receiving paybill and till payments since ${new Date(s.registered_at).toLocaleDateString('en-GB', { dateStyle: 'medium' })}.`
                    : 'Phone prompts are ready. To also receive payments made without a prompt, register this app with Safaricom.'}
                </p>
                <button disabled={reg.isPending} onClick={() => reg.mutate(undefined)}>
                  {s.registered_at ? 'Register again' : 'Register with Safaricom'}
                </button>
                <Problem error={reg.error} />
                {s.environment !== 'production' && (
                  <p>In test mode nothing enters your books. Choose Live when Safaricom has approved you.</p>
                )}
                <NewAddress path="/mpesa/new-address">
                  Safaricom sends payment messages to a secret address. If someone may have seen it, make a new one.
                </NewAddress>
              </>
            )}
          </>
        )}
      </Load>
    </details>
  );
}

function CardForm() {
  const q = useGet('/cards/settings'),
    { all, bank, spend } = useAccounts(),
    s = q.data?.settings,
    usual = all.find((a) => a.code === '6080')?.id ?? '';
  const [f, setF] = useState({ secretKey: '', accountId: '', feeAccountId: '', isOn: true, password: '' }),
    set = (k: 'secretKey' | 'accountId' | 'feeAccountId' | 'password') => (v: string) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    if (s) setF((x) => ({ ...x, accountId: s.accountId, feeAccountId: s.feeAccountId, isOn: s.isOn }));
    else if (usual) setF((x) => ({ ...x, feeAccountId: x.feeAccountId || usual }));
  }, [s, usual]);
  const save = useSend(
    () => api('PUT', '/cards/settings', { ...f, accountId: f.accountId || null }),
    () => setF((x) => ({ ...x, secretKey: '', password: '' })),
  );
  return (
    <details className="fold">
      <summary>
        <h2>Card payments {s && <Badge s={!s.isOn ? ['Off', 'plain'] : s.isLive ? ['Live', 'good'] : ['Test', 'warn']} />}</h2>
        <small>Customers pay invoices by card, through Paystack.</small>
      </summary>
      <p className="muted">
        Customers pay by card from the invoice link you send them, through your own Paystack account. The invoice is marked paid and
        Paystack's fee is recorded by themselves. Card numbers never reach Hesabu.
      </p>
      <Load q={q}>
        {(d) => (
          <>
            {!d.publicUrl && (
              <p className="notice warn">Set PUBLIC_URL in api/.env to the https address of this app, so customers can come back to it.</p>
            )}
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(undefined);
              }}
            >
              <Text
                label="Paystack secret key"
                type="password"
                autoComplete="new-password"
                value={f.secretKey}
                set={set('secretKey')}
                required={!s}
                hint={s ? 'Saved. Leave empty to keep it.' : 'On Paystack, under Settings, API Keys. Start with the test key, sk_test_.'}
              />
              <div className="grid2">
                <Select
                  label="Paystack holds the money in"
                  value={f.accountId}
                  set={set('accountId')}
                  options={bank}
                  required={false}
                  placeholder="A new account, Paystack Balance"
                />
                <Select label="Record fees under" value={f.feeAccountId} set={set('feeAccountId')} options={spend} placeholder="Choose…" />
              </div>
              <p className="muted">
                Paystack pays out a few days later, less its fee. When that reaches your bank, record it as a transfer from this account.
              </p>
              <label className="check">
                <input type="checkbox" checked={f.isOn} onChange={(e) => setF({ ...f, isOn: e.target.checked })} /> Offer card payment on
                invoice links
              </label>
              <Password value={f.password} set={set('password')} />
              <Problem error={save.error} />
              <div className="form-actions">
                {save.isSuccess && <span role="status">Saved</span>}
                <button className="primary" disabled={save.isPending}>
                  Save card payments
                </button>
              </div>
            </form>
            {s && !s.isLive && <p>In test mode nothing enters your books. Enter your live key when you are ready to take real cards.</p>}
            {d.hook && (
              <>
                <p>
                  Give Paystack this webhook address, so payments show at once. Without it they can take a few minutes. Keep it private.
                </p>
                <p>
                  <code>{d.hook}</code>
                </p>
                <NewAddress path="/cards/new-address">
                  If someone may have seen this address, make a new one and give it to Paystack in place of the old one.
                </NewAddress>
              </>
            )}
          </>
        )}
      </Load>
    </details>
  );
}

function EtimsForm() {
  const org = useOrg(),
    q = useGet('/etims/settings'),
    s = q.data?.settings;
  const [f, setF] = useState({ environment: 'sandbox', tin: org.tax_pin ?? '', branch: '00', deviceSerial: '' }),
    set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const [codes, setCodes] = useState<Record<string, string>>({}),
    [active, setActive] = useState(false),
    [inc, setInc] = useState(true),
    [stock, setStock] = useState(false),
    [buying, setBuying] = useState(false),
    [change, setChange] = useState(false),
    [find, setFind] = useState(''),
    [asked, setAsked] = useState('');
  useEffect(() => {
    if (q.data) {
      setCodes(Object.fromEntries(q.data.accounts.map((a: any) => [a.id, a.etims_class ?? ''])));
      if (s) {
        setActive(s.is_active);
        setInc(s.taxable_includes_vat);
        setStock(s.sends_stock);
        setBuying(s.sends_purchases);
      }
    }
  }, [q.data, s]);
  const connect = useSend(
      () => api('POST', '/etims/connect', f),
      () => setChange(false),
    ),
    save = useSend(() =>
      api('PUT', '/etims/settings', {
        isActive: active,
        taxableIncludesVat: inc,
        sendsStock: stock,
        sendsPurchases: buying,
        classes: Object.entries(codes).map(([accountId, code]) => ({ accountId, code })),
      }),
    ),
    fix = useSend((v: { id: string; what: string }) => api('POST', `/etims/stock/${v.id}/${v.what}`));
  const classes = useGet<{ code: string; name: string }[]>(s && asked ? `/etims/classes?q=${encodeURIComponent(asked)}` : null);
  return (
    <details className="fold">
      <summary>
        <h2>
          KRA eTIMS{' '}
          {s && <Badge s={!s.is_active ? ['Off', 'plain'] : s.environment === 'production' ? ['Live', 'good'] : ['Test', 'warn']} />}
        </h2>
        <small>Send invoices to KRA and print their QR code.</small>
      </summary>
      <p className="muted">
        Sends invoices and credit notes to KRA and prints their signature and QR code. If you sell goods, it can report your stock and
        confirm what you buy too. KRA must approve this software before you can use it live.
      </p>
      <Load q={q}>
        {(d) => (
          <>
            {!s || change ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  connect.mutate(undefined);
                }}
              >
                <div className="grid2">
                  <Select label="Mode" value={f.environment} set={set('environment')} options={ENV} />
                  <Text label="KRA PIN" value={f.tin} set={set('tin')} required {...PIN} />
                  <Text label="Branch" value={f.branch} set={set('branch')} required hint="00 is head office." />
                  <Text
                    label="Device serial number"
                    value={f.deviceSerial}
                    set={set('deviceSerial')}
                    required
                    hint="From the eTIMS portal, for OSCU."
                  />
                </div>
                <Problem error={connect.error} />
                <div className="form-actions">
                  {change && (
                    <button type="button" onClick={() => setChange(false)}>
                      Cancel
                    </button>
                  )}
                  <button className="primary" disabled={connect.isPending}>
                    Activate device
                  </button>
                </div>
              </form>
            ) : (
              <p>
                PIN {s.tin}, branch {s.branch}, device {s.device_serial}.{' '}
                <button className="link" onClick={() => setChange(true)}>
                  Change device
                </button>
              </p>
            )}
            {s && (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    save.mutate(undefined);
                  }}
                >
                  <p>KRA wants a class for what you sell. Give one to each income account you invoice from. A product can have its own.</p>
                  <table>
                    <tbody>
                      {d.accounts.map((a: any) => (
                        <tr key={a.id}>
                          <td>{a.name}</td>
                          <td>
                            <input
                              aria-label={`KRA class for ${a.name}`}
                              placeholder="Such as 8111150000"
                              inputMode="numeric"
                              pattern="\d{8,10}"
                              title="8 to 10 digits"
                              value={codes[a.id] ?? ''}
                              onChange={(e) => setCodes({ ...codes, [a.id]: e.target.value })}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <label className="check">
                    <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Send new invoices and credit
                    notes to KRA
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={inc} onChange={(e) => setInc(e.target.checked)} /> Report taxable amounts with VAT
                    included, as in KRA's own example
                  </label>
                  {org.features.includes('stock') && (
                    <label className="check">
                      <input type="checkbox" checked={stock} onChange={(e) => setStock(e.target.checked)} /> Report stock: what you have
                      now, and everything that comes in or goes out
                    </label>
                  )}
                  <label className="check">
                    <input type="checkbox" checked={buying} onChange={(e) => setBuying(e.target.checked)} /> Bring in invoices that
                    suppliers sent to KRA for your PIN, so you can accept them
                  </label>
                  <Problem error={save.error} />
                  <div className="form-actions">
                    {save.isSuccess && <span role="status">Saved</span>}
                    <button className="primary" disabled={save.isPending}>
                      Save eTIMS
                    </button>
                  </div>
                </form>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setAsked(find.trim());
                  }}
                >
                  <Text label="Look up a class" value={find} set={setFind} placeholder="Such as software" />
                  <button>Search KRA's list</button>
                </form>
                {asked && (
                  <Load q={classes}>
                    {(rows) =>
                      rows.length ? (
                        <ul className="log">
                          {rows.map((c) => (
                            <li key={c.code}>
                              {c.name}
                              <small>{c.code}</small>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>Nothing found.</p>
                      )
                    }
                  </Load>
                )}
                {(d.stock.length > 0 || d.balances.length > 0) && (
                  <>
                    <h2>Stock on its way to KRA{d.stockWaiting > 0 && ` (${d.stockWaiting})`}</h2>
                    <Problem error={fix.error} />
                    <ul className="log">
                      {d.stock.map((m: any) => (
                        <li key={m.id}>
                          {m.goods}. {m.what}, {date(m.happened_on)} {m.status === 'rejected' && <Badge s={['Refused', 'bad']} />}
                          <small>{m.error ?? m.note}</small>
                          {m.status === 'rejected' && (
                            <span className="calls">
                              <button disabled={fix.isPending} onClick={() => fix.mutate({ id: m.id, what: 'retry' })}>
                                Send again
                              </button>
                              <button
                                className="quiet"
                                disabled={fix.isPending}
                                onClick={() =>
                                  window.confirm('Leave this out? Do this only if you corrected it on the eTIMS portal yourself.') &&
                                  fix.mutate({ id: m.id, what: 'leave-out' })
                                }
                              >
                                Leave out
                              </button>
                            </span>
                          )}
                        </li>
                      ))}
                      {d.balances.map((b: any) => (
                        <li key={b.name}>
                          How much {b.name} is left <small>{b.error}</small>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {d.problems.length > 0 && (
                  <>
                    <h2>Waiting for KRA</h2>
                    <ul className="log">
                      {d.problems.map((p: any) => (
                        <li key={p.document_id}>
                          <Link to={`/${p.kind === 'invoice' ? 'invoices' : 'credit-notes'}/${p.document_id}`}>{p.number}</Link>{' '}
                          {p.status === 'rejected' && <Badge s={['Refused', 'bad']} />}
                          {p.error && <small>{p.error}</small>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </>
        )}
      </Load>
    </details>
  );
}
