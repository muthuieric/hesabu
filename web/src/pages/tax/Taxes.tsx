import { useState } from 'react';
import { Dialog, Empty, Load, Money, Page, Problem, Select, Text, useAccounts, useCanEdit, useOrg, Stack } from '../../components/ui';
import { api, date, monthRange, today, useGet, useSend } from '../../lib/api';
import { TaxCalendar } from './TaxCalendar';

const DUE: Record<string, string> = {
  wages: 'Your pay day',
  paye: 'KRA, by the 9th of the next month',
  nssf: 'NSSF, by the 9th of the next month',
  shif: 'SHA, by the 9th of the next month',
  ahl: 'KRA, by the 9th of the next month',
  nita: 'KRA, with PAYE',
  payroll_other: 'The pension fund, SACCO or lender',
  wht_payable: 'KRA, within 5 working days of paying the supplier',
  vat_wh_payable: 'KRA, within 5 working days of paying the supplier',
};
export function Taxes() {
  const org = useOrg(),
    edit = useCanEdit('payroll'),
    [upTo, setUpTo] = useState(monthRange(-1).to),
    [paying, setPaying] = useState<any>(null);
  const q = useGet(upTo ? `/taxes/owed?asOf=${today()}&vatUpTo=${upTo}` : null);
  return (
    <Page title="Taxes">
      <TaxCalendar />
      <section className="after">
        <h2>Wages and withheld taxes to pay</h2>
        <Load q={q}>
          {(d) => {
            const some = d.items.filter((i: any) => /[1-9]/.test(i.balance));
            return (
              <>
                {some.length === 0 ? (
                  <Empty small>No wages or withheld taxes are waiting to be paid.</Empty>
                ) : (
                  <div className="scroll">
                    <Stack amount={2}>
                      <thead>
                        <tr>
                          <th>What</th>
                          <th>Pay to</th>
                          <th className="r">Owed, {org.currency}</th>
                          <th>
                            <span className="sr">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {some.map((i: any) => (
                          <tr key={i.key}>
                            <td>{i.name.replace(/ Payable$/, '')}</td>
                            <td>{DUE[i.key]}</td>
                            <td className="r">
                              <Money v={i.balance} />
                            </td>
                            <td className="r">{edit && <button onClick={() => setPaying(i)}>Record payment</button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </Stack>
                  </div>
                )}
                <section className="after">
                  <h2>VAT to pay</h2>
                  <div className="filters">
                    <Text label="For the period ending" type="date" value={upTo} set={setUpTo} />
                    <p>
                      {d.vat.startsWith('-') ? 'You are in credit by ' : 'You owe '}
                      <b>
                        <Money v={d.vat.replace('-', '')} />
                      </b>
                    </p>
                    {!d.vat.startsWith('-') && /[1-9]/.test(d.vat) && edit && (
                      <button onClick={() => setPaying({ key: 'vat', name: 'VAT', balance: d.vat })}>Record payment</button>
                    )}
                  </div>
                  <p className="muted">
                    VAT is due by the 20th of the next month. Not all VAT on purchases can be claimed, so check the return with your
                    accountant first.
                  </p>
                </section>
              </>
            );
          }}
        </Load>
      </section>
      <p className="notice after">This records payments you have already made. It does not send money or file returns.</p>
      <Withheld />
      {paying && <Pay item={paying} upTo={upTo} onClose={() => setPaying(null)} />}
    </Page>
  );
}
function Pay({ item, upTo, onClose }: { item: any; upTo: string; onClose: () => void }) {
  const { bank } = useAccounts(),
    vat = item.key === 'vat',
    [amount, setAmount] = useState<string>(item.balance),
    [on, setOn] = useState(today()),
    [from, setFrom] = useState(''),
    [ref, setRef] = useState('');
  const send = useSend(
    () =>
      api('POST', '/taxes/pay', {
        key: item.key,
        date: on,
        accountId: from,
        reference: ref,
        ...(vat ? { upTo } : { amount: amount.trim() }),
      }),
    onClose,
  );
  return (
    <Dialog title={`Payment: ${item.name.replace(/ Payable$/, '')}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          {vat ? (
            <div className="field">
              <b>Amount</b>
              <p>
                <Money v={item.balance} />
              </p>
            </div>
          ) : (
            <Text label="Amount paid" value={amount} set={setAmount} required inputMode="decimal" pattern="\s*\d+(\.\d{1,2})?\s*" />
          )}
          <Text label="Date" type="date" value={on} set={setOn} required />
          <Select label="Paid from" value={from} set={setFrom} options={bank} placeholder="Choose…" />
          <Text label="Payment slip or reference" value={ref} set={setRef} />
        </div>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Record payment
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Withheld() {
  const [side, setSide] = useState('made'),
    [from, setFrom] = useState(monthRange(0).from),
    [to, setTo] = useState(monthRange(0).to);
  const q = useGet<any[]>(from && to ? `/taxes/withheld?side=${side}&from=${from}&to=${to}` : null);
  return (
    <section className="after">
      <h2>Withholding tax register</h2>
      <div className="tabs">
        <button aria-pressed={side === 'made'} onClick={() => setSide('made')}>
          You kept from suppliers
        </button>
        <button aria-pressed={side === 'received'} onClick={() => setSide('received')}>
          Customers kept from you
        </button>
      </div>
      <div className="filters">
        <Text label="From" type="date" value={from} set={setFrom} />
        <Text label="To" type="date" value={to} set={setTo} />
      </div>
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty small>No tax was withheld in these dates.</Empty>
          ) : (
            <div className="scroll">
              <Stack top={1} amount={4}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>{side === 'made' ? 'Supplier' : 'Customer'}</th>
                    <th>KRA PIN</th>
                    <th>For</th>
                    <th className="r">Cash</th>
                    <th className="r">Income tax</th>
                    <th className="r">VAT</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{date(r.payment_date)}</td>
                      <td>{r.contact}</td>
                      <td>{r.tax_pin ?? <span className="late">Missing</span>}</td>
                      <td>{r.documents}</td>
                      <td className="r">
                        <Money v={r.amount} />
                      </td>
                      <td className="r">
                        <Money v={r.wht} />
                      </td>
                      <td className="r">
                        <Money v={r.vat_withheld} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Stack>
            </div>
          )
        }
      </Load>
    </section>
  );
}
