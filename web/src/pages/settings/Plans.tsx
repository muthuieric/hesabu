import { useEffect, useState } from 'react';
import { Badge, Dialog, Field, Load, Money, Problem, Select, Text, PHONE } from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { api, date, money, queryClient, today, trim, useGet, useSend } from '../../lib/api';
import { t } from '../../lib/i18n';

export const STANDING: Record<string, [string, string]> = {
  free: ['Free', 'plain'],
  trial: ['Trial', 'warn'],
  paid: ['Paid', 'good'],
  late: ['Payment due', 'bad'],
  stopped: ['View only', 'bad'],
};
export const per = (months: number) => (months === 1 ? 'a month' : months === 12 ? 'a year' : `every ${months} months`);

type Plan = { id?: string; name: string; about: string | null; price: string; months: number; max_people?: number | null };
const cost = (p: Plan) => `KES ${money(p.price).replace(/\.00$/, '')}`;
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
const ASKED: Record<string, [string, string]> = { pending: ['Waiting', 'warn'], failed: ['Not paid', 'bad'], paid: ['Paid', 'good'] };

/** What this business pays for Hesabu. */
export function Subscription() {
  const q = useGet('/billing'),
    [plan, setPlan] = useState<Plan | null>(null);
  return (
    <Load q={q}>
      {(b) =>
        b.state === 'free' ? (
          <section>
            <p>Nothing is charged for this business.</p>
          </section>
        ) : (
          <>
            <section>
              <dl className="tiles">
                <div>
                  <dt>Plan</dt>
                  <dd>{b.plan ?? 'Free trial'}</dd>
                  <dd>
                    <Badge s={STANDING[b.state]} />
                  </dd>
                </div>
                <div>
                  <dt>{b.daysLeft < 0 ? 'Ended on' : 'Runs until'}</dt>
                  <dd>{date(b.endsOn)}</dd>
                </div>
                <div>
                  <dt>People</dt>
                  <dd>{b.maxPeople ? `${b.people} of ${b.maxPeople}` : b.people}</dd>
                </div>
              </dl>
            </section>
            <section>
              <h2>Plans</h2>
              <PlanList plans={b.plans} now={b.planId} people={b.people} choose={b.canPay ? setPlan : undefined} />
            </section>
            <section>
              <h2>{b.canPay ? 'Or pay by hand' : 'How to pay'}</h2>
              {b.howToPay && <p className="notes">{b.howToPay}</p>}
              <p>
                Use <b className="code">{b.code}</b> as the account number, so the payment finds your business by itself.
              </p>
            </section>
            {b.payments.length + b.prompts.length > 0 && (
              <section>
                <h2>Payments</h2>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Plan</th>
                        <th>Reference</th>
                        <th>Status</th>
                        <th className="r">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {b.prompts.map((p: any) => (
                        <tr key={p.id}>
                          <td className="nowrap">{date(new Date(p.created_at).toLocaleDateString('en-CA'))}</td>
                          <td>{p.plan}</td>
                          <td>{p.detail}</td>
                          <td>
                            <Badge s={ASKED[p.status]} />
                          </td>
                          <td className="r">
                            <Money v={p.amount} />
                          </td>
                        </tr>
                      ))}
                      {b.payments.map((p: any, i: number) => (
                        <tr key={i}>
                          <td className="nowrap">{date(p.paid_on)}</td>
                          <td>
                            {p.plan}
                            <small>until {date(p.ends_on)}</small>
                          </td>
                          <td>{p.reference}</td>
                          <td>
                            <Badge s={ASKED.paid} />
                          </td>
                          <td className="r">
                            <Money v={p.amount} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {plan && <PayPlan p={plan} onClose={() => setPlan(null)} />}
          </>
        )
      }
    </Load>
  );
}
/** Sends an M-Pesa prompt, then waits with the person until Safaricom says how it went. */
function PayPlan({ p, onClose }: { p: Plan; onClose: () => void }) {
  const [phone, setPhone] = useState(''),
    [id, setId] = useState(''),
    [end, setEnd] = useState<{ status: string; detail: string | null } | null>(null),
    send = useSend(
      () => api<{ id: string }>('POST', '/billing/pay', { planId: p.id, phone }),
      (r) => {
        setEnd(null);
        setId(r.id);
      },
    );
  useEffect(() => {
    if (!id || end) return;
    let on = true,
      t: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const r = await api('POST', `/billing/pay/${id}/check`).catch(() => null);
      if (!on) return;
      if (r && r.status !== 'pending') {
        setEnd(r);
        await queryClient.invalidateQueries();
      } else t = setTimeout(ask, 4000);
    };
    t = setTimeout(ask, 4000);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [id, end]);
  const title = `Pay for ${p.name}`;
  if (end?.status === 'paid')
    return (
      <Dialog title={title} onClose={onClose}>
        <p role="status">Paid. Thank you. Everything is open again.</p>
        <div className="form-actions">
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Dialog>
    );
  if (id && !end)
    return (
      <Dialog title={title} onClose={onClose}>
        <p role="status">Look at your phone and enter your M-Pesa PIN. This changes by itself when the payment arrives.</p>
        <p className="muted">You can close this. The payment still counts.</p>
      </Dialog>
    );
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          <b>{cost(p)}</b> {per(p.months)}
        </p>
        {end && <p className="notice warn">It did not go through. {end.detail}</p>}
        <Text label="M-Pesa number" value={phone} set={setPhone} required {...PHONE} autoComplete="tel" placeholder="0712 345 678" />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            {send.isPending ? 'Sending…' : 'Send the prompt'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
/** What is on offer. With both monthly and yearly prices, a switch shows one kind at a time. */
export function PlanList({
  plans,
  now,
  people: here = 0,
  choose,
}: {
  plans: Plan[];
  now?: string;
  people?: number;
  choose?: (p: Plan) => void;
}) {
  const lengths = [...new Set(plans.map((p) => p.months))].sort((a, b) => a - b),
    [months, setMonths] = useState(plans.find((p) => p.id && p.id === now)?.months ?? lengths[0]),
    many = lengths.length > 1;
  return (
    <>
      {many && (
        <div className="tabs">
          {lengths.map((m) => (
            <button key={m} type="button" aria-pressed={m === months} onClick={() => setMonths(m)}>
              {t(m === 1 ? 'Monthly' : m === 12 ? 'Yearly' : `Every ${m} months`)}
            </button>
          ))}
        </div>
      )}
      <ul className="plans">
        {plans
          .filter((p) => !many || p.months === months)
          .map((p) => {
            const mine = !!p.id && p.id === now,
              small = !!p.max_people && here > p.max_people;
            return (
              <li key={`${p.name}${p.months}`} className={mine ? 'now' : undefined}>
                <b>{p.name}</b>
                <span>
                  {cost(p)} {per(p.months)}
                </span>
                <small>{p.max_people ? `Up to ${people(p.max_people)}` : 'Any number of people'}</small>
                {p.about && <small>{p.about}</small>}
                {choose &&
                  (small ? (
                    <small>Too small for the {people(here)} you have.</small>
                  ) : (
                    <button type="button" className={mine ? 'primary' : ''} onClick={() => choose(p)}>
                      {mine ? 'Pay by M-Pesa' : 'Choose this plan'}
                    </button>
                  ))}
              </li>
            );
          })}
      </ul>
    </>
  );
}

/** For the person who runs the server: what Hesabu costs, and who has paid. */
export function PlansAdmin() {
  const q = useGet('/operator/billing'),
    [plan, setPlan] = useState<any>(null),
    [biz, setBiz] = useState<any>(null);
  const [s, setS] = useState({ isOn: false, trialDays: '30', graceDays: '7', howToPay: '', billingOrgId: '' });
  useEffect(() => {
    const x = q.data?.settings;
    if (x)
      setS({
        isOn: x.is_on,
        trialDays: String(x.trial_days),
        graceDays: String(x.grace_days),
        howToPay: x.how_to_pay ?? '',
        billingOrgId: x.billing_org_id ?? '',
      });
  }, [q.data?.settings]);
  const save = useSend((isOn: boolean) =>
    api('PUT', '/operator/billing/settings', {
      isOn,
      trialDays: Number(s.trialDays),
      graceDays: Number(s.graceDays),
      howToPay: s.howToPay,
      billingOrgId: s.billingOrgId || null,
    }),
  );
  return (
    <Load q={q}>
      {(d) => (
        <>
          <section>
            <h2>
              Charging businesses <Badge s={d.settings.is_on ? ['On', 'good'] : ['Off', 'plain']} />
            </h2>
            <p>
              When this is on, a new business starts with a free trial, and then pays for a plan. One that does not pay can still see and
              download everything, but cannot add to it. Businesses that joined before you turned this on stay free until you set a date for
              them below.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(true);
              }}
            >
              <div className="grid2">
                <Text
                  label="Days of free trial"
                  type="number"
                  min={0}
                  max={365}
                  value={s.trialDays}
                  set={(trialDays) => setS({ ...s, trialDays })}
                  required
                />
                <Text
                  label="Days to pay after it ends"
                  type="number"
                  min={0}
                  max={90}
                  value={s.graceDays}
                  set={(graceDays) => setS({ ...s, graceDays })}
                  required
                />
              </div>
              <Field label="How they pay you" hint="Shown to every business, with its own account number.">
                {(i) => (
                  <textarea id={i} rows={3} maxLength={500} value={s.howToPay} onChange={(e) => setS({ ...s, howToPay: e.target.value })} />
                )}
              </Field>
              <Select
                label="Your own business that receives the money"
                value={s.billingOrgId}
                set={(billingOrgId) => setS({ ...s, billingOrgId })}
                required={false}
                placeholder="Not by M-Pesa, I will record payments myself"
                options={d.mine.map((m: any) => [m.id, m.name])}
              />
              <p className="muted">
                If that business has a live M-Pesa paybill under Connections, a payment with a customer's account number extends them at
                once. A till cannot carry an account number.
              </p>
              <Problem error={save.error} />
              <div className="form-actions">
                {d.settings.is_on && (
                  <button
                    type="button"
                    onClick={() => window.confirm('Stop charging? Every business then works without limits.') && save.mutate(false)}
                  >
                    Turn off
                  </button>
                )}
                <button className="primary" disabled={save.isPending}>
                  {d.settings.is_on ? 'Save changes' : 'Start charging'}
                </button>
              </div>
            </form>
          </section>
          <section>
            <h2>Plans</h2>
            {d.plans.length > 0 && (
              <ul className="log">
                {d.plans.map((p: any) => (
                  <li key={p.id} className="split">
                    <span>
                      {p.name} {!p.is_active && <Badge s={['Off', 'plain']} />}
                      <small>
                        {money(p.price)} {per(p.months)}, {p.max_people ? `up to ${people(p.max_people)}` : 'any number of people'}
                      </small>
                    </span>
                    <button className="quiet" onClick={() => setPlan(p)}>
                      Edit
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button onClick={() => setPlan({})}>Add a plan</button>
          </section>
          <section>
            <h2>Businesses</h2>
            <p className="muted">You see names and dates here, and nothing of anyone's books.</p>
            <Rows
              rows={d.businesses as any[]}
              find="Business, owner, email or account number"
              words={(b) => [b.name, b.owner, b.email, b.code]}
              columns={{ name: (b) => b.name, state: (b) => STANDING[b.state]?.[0], until: (b) => b.endsOn, used: (b) => b.last_used }}
              sort=""
              choices={[
                {
                  k: 'state',
                  label: 'Show',
                  all: 'All',
                  options: Object.entries(STANDING).map(([k, v]) => [k, v[0]] as [string, string]),
                  test: (b, v) => b.state === v,
                },
              ]}
            >
              {(rows, list) => (
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <Th list={list} k="name">
                          Business
                        </Th>
                        <Th list={list} k="state">
                          Status
                        </Th>
                        <Th list={list} k="until" date>
                          Until
                        </Th>
                        <th>Account number</th>
                        <Th list={list} k="used" date>
                          Last used
                        </Th>
                        <th>
                          <span className="sr">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((b: any) => (
                        <tr key={b.id}>
                          <td>
                            {b.name}
                            <small>
                              {b.owner}, {b.email}
                            </small>
                          </td>
                          <td>
                            <Badge s={STANDING[b.state]} />
                          </td>
                          <td>{b.endsOn && date(b.endsOn)}</td>
                          <td>{b.code}</td>
                          <td>{b.last_used && date(b.last_used)}</td>
                          <td className="r">
                            <button className="quiet" onClick={() => setBiz(b)}>
                              Change
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Rows>
          </section>
          {d.payments.length > 0 && (
            <section>
              <h2>Payments</h2>
              <Rows
                rows={d.payments as any[]}
                find="Business, plan, reference or amount"
                words={(p) => [p.name, p.plan, p.reference, p.amount]}
                columns={{ date: (p) => p.paid_on }}
                sort="date"
                day={(p) => p.paid_on}
              >
                {(rows) => (
                  <div className="scroll">
                    <table>
                      <tbody>
                        {rows.map((p: any) => (
                          <tr key={p.id}>
                            <td>{date(p.paid_on)}</td>
                            <td>{p.name}</td>
                            <td>
                              {p.plan} {p.reference}
                            </td>
                            <td className="r">
                              <Money v={p.amount} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Rows>
            </section>
          )}
          {plan && <PlanDialog p={plan} onClose={() => setPlan(null)} />}
          {biz && <BusinessDialog b={biz} plans={d.plans.filter((p: any) => p.is_active)} onClose={() => setBiz(null)} />}
        </>
      )}
    </Load>
  );
}
function PlanDialog({ p, onClose }: { p: any; onClose: () => void }) {
  const [f, setF] = useState({
      name: p.name ?? '',
      about: p.about ?? '',
      price: p.price ? trim(p.price) : '',
      months: String(p.months ?? 1),
      maxPeople: p.max_people ? String(p.max_people) : '',
    }),
    [on, setOn] = useState<boolean>(p.is_active ?? true);
  const send = useSend(
    () =>
      api(p.id ? 'PUT' : 'POST', `/operator/billing/plans${p.id ? `/${p.id}` : ''}`, {
        ...f,
        price: f.price.trim(),
        months: Number(f.months),
        maxPeople: Number(f.maxPeople) || null,
        isActive: on,
      }),
    onClose,
  );
  return (
    <Dialog title={p.id ? 'Edit plan' : 'New plan'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Text label="Name" value={f.name} set={(name) => setF({ ...f, name })} required />
        <div className="grid2">
          <Text
            label="Price in shillings"
            value={f.price}
            set={(price) => setF({ ...f, price })}
            required
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,2})?\s*"
          />
          <Select
            label="Paid"
            value={f.months}
            set={(months) => setF({ ...f, months })}
            options={[
              ['1', 'Every month'],
              ['3', 'Every 3 months'],
              ['6', 'Every 6 months'],
              ['12', 'Every year'],
            ]}
          />
        </div>
        <Text
          label="Most people in a business (optional)"
          type="number"
          min={1}
          max={100000}
          value={f.maxPeople}
          set={(maxPeople) => setF({ ...f, maxPeople })}
          hint="Empty means any number. To offer a plan monthly and yearly, add it twice with the same name."
        />
        <Text label="What it says about it" value={f.about} set={(about) => setF({ ...f, about })} maxLength={300} />
        <label className="check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> On offer
        </label>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save plan
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function BusinessDialog({ b, plans, onClose }: { b: any; plans: any[]; onClose: () => void }) {
  const [what, setWhat] = useState(plans.length ? 'paid' : 'until'),
    [plan, setPlan] = useState(plans[0]?.id ?? ''),
    [amount, setAmount] = useState(plans[0] ? trim(plans[0].price) : ''),
    [reference, setRef] = useState(''),
    [on, setOn] = useState(today());
  const send = useSend(
    () =>
      what === 'paid'
        ? api('POST', `/operator/billing/businesses/${b.id}/paid`, { planId: plan, amount: amount.trim(), reference, paidOn: on })
        : api('PUT', `/operator/billing/businesses/${b.id}`, { mode: what, endsOn: what === 'until' ? on : null }),
    onClose,
  );
  return (
    <Dialog title={b.name} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <Select
          label="What happened"
          value={what}
          set={setWhat}
          options={[
            ...(plans.length ? [['paid', 'They paid'] as [string, string]] : []),
            ['until', 'Let them use it until a date'],
            ['free', 'Make it free for good'],
          ]}
        />
        {what === 'paid' && (
          <div className="grid2">
            <Select
              label="Plan"
              value={plan}
              set={(v) => {
                setPlan(v);
                setAmount(trim(plans.find((p) => p.id === v).price));
              }}
              options={plans.map((p) => [p.id, `${p.name}, ${per(p.months)}`])}
            />
            <Text label="Amount" value={amount} set={setAmount} required inputMode="decimal" pattern="\s*\d+(\.\d{1,2})?\s*" />
            <Text label="M-Pesa code or reference" value={reference} set={setRef} />
            <Text label="Paid on" type="date" value={on} set={setOn} required />
          </div>
        )}
        {what === 'until' && <Text label="Until" type="date" value={on} set={setOn} required />}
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
