import { ReactNode, useMemo, useState } from 'react';
import { Cross, useHas, useOrg } from '../../components/ui';
import { Decimal, isNumber, money, trim, useGet } from '../../lib/api';
import { t as say } from '../../lib/i18n';
export interface Line {
  key: number;
  description: string;
  quantity: string;
  unitPrice: string;
  accountId: string;
  taxRateId: string;
  itemId: string;
  discountPercent: string;
  batch: string;
  expiresOn: string;
}
export interface Rate {
  id: string;
  name: string;
  rate: string;
}
let key = 0;
export const blankLine = (accounts: [string, string][], rates: Rate[]): Line => ({
  key: ++key,
  description: '',
  quantity: '1',
  unitPrice: '',
  accountId: accounts[0]?.[0] ?? '',
  taxRateId: rates[0]?.id ?? '',
  itemId: '',
  discountPercent: '',
  batch: '',
  expiresOn: '',
});
export const editLine = (l: any): Line => ({
  key: ++key,
  description: l.description,
  quantity: trim(l.quantity),
  unitPrice: trim(l.unit_price ?? l.unitPrice),
  accountId: l.account_id ?? l.accountId,
  taxRateId: l.tax_rate_id ?? l.taxRateId ?? '',
  itemId: l.item_id ?? l.itemId ?? '',
  discountPercent: trim(String(l.discount_percent ?? l.discountPercent ?? '')).replace(/^0$/, ''),
  batch: l.batch ?? '',
  expiresOn: l.expires_on ?? l.expiresOn ?? '',
});
/** The amount before VAT, with the same rounding as the server. */
export const lineNet = (quantity: string, price: string, discount: string) =>
  new Decimal(quantity)
    .times(price)
    .times(new Decimal(100).minus(discount || 0))
    .div(100)
    .toDecimalPlaces(2);
export const sendLines = (lines: Line[]) =>
  lines.map(({ key: _, ...l }) => ({
    ...l,
    quantity: l.quantity.trim(),
    unitPrice: l.unitPrice.trim(),
    taxRateId: l.taxRateId || null,
    itemId: l.itemId || null,
    discountPercent: l.discountPercent.trim() || null,
    batch: l.batch.trim() || null,
    expiresOn: l.expiresOn || null,
  }));

export function Lines({
  lines,
  setLines,
  accounts,
  rates,
  children,
  currency,
  buying = false,
}: {
  currency?: string;
  buying?: boolean;
  lines: Line[];
  setLines: (l: Line[]) => void;
  accounts: [string, string][];
  rates: Rate[];
  children?: ReactNode;
}) {
  const org = useOrg(),
    stock = useHas('stock') || lines.some((l) => l.itemId),
    items = (useGet<any[]>(stock ? '/items' : null).data ?? []).filter((i) => i.is_active);
  const [discounts, setDiscounts] = useState(() => lines.some((l) => l.discountPercent));
  // What was sold nearly always goes to the usual account. What was bought does not, so there it is always asked.
  const [chosen, setChosen] = useState(() => buying || lines.some((l) => !l.itemId && l.accountId !== accounts[0]?.[0]));
  const pick = (k: number, id: string) => {
    const i = items.find((x) => x.id === id);
    patch(
      k,
      i
        ? {
            itemId: id,
            description: i.name,
            unitPrice: trim(buying ? i.purchase_price : i.sale_price),
            accountId: buying ? i.expense_account_id : i.income_account_id,
            taxRateId: i.tax_rate_id ?? '',
          }
        : { itemId: '' },
    );
  };
  const patch = (k: number, p: Partial<Line>) => setLines(lines.map((l) => (l.key === k ? { ...l, ...p } : l)));
  // Same rounding as the server: each line to two decimals, half up.
  const totals = useMemo(() => {
    const each = lines.map((l) => {
      if (!isNumber(l.quantity) || !isNumber(l.unitPrice)) return { net: new Decimal(0), tax: new Decimal(0) };
      const net = lineNet(l.quantity, l.unitPrice, isNumber(l.discountPercent) ? l.discountPercent.trim() : '0');
      return {
        net,
        tax: net
          .times(rates.find((r) => r.id === l.taxRateId)?.rate ?? 0)
          .div(100)
          .toDecimalPlaces(2),
      };
    });
    const add = (k: 'net' | 'tax') => each.reduce((a, l) => a.plus(l[k]), new Decimal(0));
    return { each, net: add('net').toFixed(2), tax: add('tax').toFixed(2), total: add('net').plus(add('tax')).toFixed(2) };
  }, [lines, rates]);
  return (
    <>
      <div className="scroll">
        <table className="lines bill-lines">
          <thead>
            <tr>
              {items.length > 0 && <th className="w-item">Product</th>}
              <th>Description</th>
              <th className="r w-qty">Quantity</th>
              <th className="r w-price">Price before VAT</th>
              {discounts && <th className="r w-qty">Discount, %</th>}
              <th className="w-vat">VAT</th>
              <th className="r w-price">Amount</th>
              <th className="w-x">
                <span className="sr">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.key}>
                {items.length > 0 && (
                  <td className="l-item" data-l={say('Product')}>
                    <select aria-label={`Line ${i + 1} product`} value={l.itemId} onChange={(e) => pick(l.key, e.target.value)}>
                      <option value="">Choose…</option>
                      {items.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                          {x.kind === 'stock' ? ` (${trim(x.quantity)} in stock)` : ''}
                        </option>
                      ))}
                    </select>
                  </td>
                )}
                <td className="l-what" data-l={say('Description')}>
                  <input
                    aria-label={`Line ${i + 1} description`}
                    value={l.description}
                    required
                    onChange={(e) => patch(l.key, { description: e.target.value })}
                  />
                  {buying && items.find((x) => x.id === l.itemId)?.track_batches && (
                    <span className="batch">
                      <input
                        aria-label={`Line ${i + 1} batch`}
                        placeholder="Batch"
                        value={l.batch}
                        onChange={(e) => patch(l.key, { batch: e.target.value })}
                      />
                      <input
                        aria-label={`Line ${i + 1} expiry date`}
                        title="Expiry date"
                        type="date"
                        value={l.expiresOn}
                        onChange={(e) => patch(l.key, { expiresOn: e.target.value })}
                      />
                    </span>
                  )}
                  {buying && items.find((x) => x.id === l.itemId)?.kind === 'stock' ? (
                    <small>Goes into stock</small>
                  ) : (
                    chosen && (
                      <select
                        className="line-account"
                        title="The account this is recorded under"
                        aria-label={`Line ${i + 1} account`}
                        value={l.accountId}
                        required
                        onChange={(e) => patch(l.key, { accountId: e.target.value })}
                      >
                        {!l.accountId && <option value="">What is it for?</option>}
                        {accounts.map(([v, n]) => (
                          <option key={v} value={v}>
                            {n}
                          </option>
                        ))}
                      </select>
                    )
                  )}
                </td>
                <td data-l={say('Quantity')}>
                  <input
                    className="r"
                    aria-label={`Line ${i + 1} quantity`}
                    inputMode="decimal"
                    pattern="\s*\d+(\.\d{1,4})?\s*"
                    title="A number like 2 or 1.5"
                    value={l.quantity}
                    required
                    onChange={(e) => patch(l.key, { quantity: e.target.value.replace(/,/g, '') })}
                  />
                </td>
                <td data-l={say('Price before VAT')}>
                  <input
                    className="r"
                    aria-label={`Line ${i + 1} price`}
                    inputMode="decimal"
                    pattern="\s*\d+(\.\d{1,4})?\s*"
                    title="A number like 1500.00, without commas"
                    value={l.unitPrice}
                    required
                    onChange={(e) => patch(l.key, { unitPrice: e.target.value.replace(/,/g, '') })}
                  />
                </td>
                {discounts && (
                  <td data-l={say('Discount, %')}>
                    <input
                      className="r short"
                      aria-label={`Line ${i + 1} discount, %`}
                      inputMode="decimal"
                      pattern="\s*\d{1,3}(\.\d{1,4})?\s*"
                      title="A percentage like 5 or 12.5"
                      value={l.discountPercent}
                      onChange={(e) => patch(l.key, { discountPercent: e.target.value.replace(/,/g, '') })}
                    />
                  </td>
                )}
                <td data-l={say('VAT')}>
                  <select
                    aria-label={`Line ${i + 1} VAT`}
                    value={l.taxRateId}
                    onChange={(e) => patch(l.key, { taxRateId: e.target.value })}
                  >
                    {rates.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                    <option value="">No VAT</option>
                  </select>
                </td>
                <td className="r num l-sum" data-l={say('Amount')}>
                  {money(totals.each[i].net.toFixed(2))}
                </td>
                <td className="l-x">
                  <button
                    type="button"
                    title="Remove"
                    className="quiet cross"
                    disabled={lines.length === 1}
                    aria-label={`Remove line ${i + 1}`}
                    onClick={() => setLines(lines.filter((x) => x.key !== l.key))}
                  >
                    <Cross />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="editor-foot">
        <div>
          <div className="line-tools">
            <button
              type="button"
              onClick={() =>
                setLines([
                  ...lines,
                  { ...blankLine(accounts, rates), accountId: lines.at(-1)!.accountId, taxRateId: lines.at(-1)!.taxRateId },
                ])
              }
            >
              Add line
            </button>{' '}
            {!discounts && (
              <button type="button" className="quiet" onClick={() => setDiscounts(true)}>
                Add a discount
              </button>
            )}
            {!chosen && (
              <button type="button" className="quiet" onClick={() => setChosen(true)}>
                Choose accounts
              </button>
            )}
          </div>
          {children}
        </div>
        <table className="sums">
          <tbody>
            <tr>
              <td>Subtotal</td>
              <td className="r num">{money(totals.net)}</td>
            </tr>
            <tr>
              <td>VAT</td>
              <td className="r num">{money(totals.tax)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr className="total">
              <td>Total {currency ?? org.currency}</td>
              <td className="r num">{money(totals.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}
