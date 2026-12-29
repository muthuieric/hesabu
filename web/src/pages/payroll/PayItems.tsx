const KINDS: [string, string][] = [
  ['earning', 'Allowance or bonus'],
  ['pension', 'Pension contribution'],
  ['deduction', 'Other deduction'],
  ['reimbursement', 'Refund of an expense (no tax)'],
];
export interface Item {
  kind: string;
  name: string;
  amount: string;
  hours?: string;
  times?: string;
  loanId?: string;
}
/** The allowances and deductions on a payslip. */
export function Items({ items, set, absence = false }: { items: Item[]; set: (i: Item[]) => void; absence?: boolean }) {
  const kinds: [string, string][] = absence ? [...KINDS, ['absence', 'Unpaid time (reduces pay)']] : KINDS,
    patch = (i: number, p: Partial<Item>) => set(items.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="items">
      {items.map((x, i) => (
        <div key={i}>
          {x.loanId ? (
            <span>From Loans and deductions</span>
          ) : x.hours !== undefined ? (
            <select aria-label="Overtime rate" value={x.times} onChange={(e) => patch(i, { times: e.target.value })}>
              <option value="1.5">Overtime on a normal day, 1.5 times</option>
              <option value="2">Rest day or holiday, 2 times</option>
            </select>
          ) : (
            <select aria-label="Type" value={x.kind} onChange={(e) => patch(i, { kind: e.target.value })}>
              {kinds.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          )}
          <input
            aria-label="Name"
            placeholder="Name on payslip"
            required
            value={x.name}
            onChange={(e) => patch(i, { name: e.target.value })}
          />
          <input
            aria-label={x.hours !== undefined ? 'Hours' : 'Amount'}
            className="r"
            placeholder={x.hours !== undefined ? 'Hours' : 'Amount'}
            required
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,2})?\s*"
            title={x.hours !== undefined ? 'Hours like 10 or 7.5' : 'An amount like 1500.00, without commas'}
            value={x.hours ?? x.amount}
            onChange={(e) => patch(i, x.hours !== undefined ? { hours: e.target.value } : { amount: e.target.value })}
          />
          <button type="button" className="quiet" onClick={() => set(items.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" onClick={() => set([...items, { kind: 'earning', name: '', amount: '' }])}>
        Add allowance or deduction
      </button>{' '}
      {absence && (
        <button type="button" onClick={() => set([...items, { kind: 'earning', name: 'Overtime', amount: '0', hours: '', times: '1.5' }])}>
          Add overtime
        </button>
      )}
    </div>
  );
}
export const clean = (items: Item[]) =>
  items.map((i) => ({ ...i, amount: i.amount.trim() || '0', ...(i.hours !== undefined ? { hours: i.hours.trim() } : {}) }));
