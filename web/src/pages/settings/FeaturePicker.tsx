export const FEATURES: [string, string, string][] = [
  ['quotes', 'Quotes', 'Send a price before the work starts.'],
  ['recurring', 'Recurring invoices, bills and expenses', 'For retainers, rent, internet and anything else that repeats.'],
  ['stock', 'Products and stock', 'Price list, stock count and cost of sales.'],
  ['orders', 'Purchase orders', 'Send suppliers an LPO, then turn it into a bill.'],
  ['leave', 'Leave', 'Leave days earned and taken. Needs payroll.'],
  ['projects', 'Projects', 'See what each job earns.'],
  ['payroll', 'Payroll', 'Pay staff, with PAYE, NSSF, SHIF and Housing Levy.'],
  ['budgets', 'Budgets', 'Plan the year and compare.'],
  ['till', 'Till', 'Sell over the counter with barcodes and receipts, also without internet.'],
  ['locations', 'Branches', 'Follow stock, sales and profit for each shop.'],
  ['assets', 'Assets', 'Vehicles, machines and furniture, with depreciation posted for you.'],
  ['currencies', 'Other currencies', 'Invoice or buy in dollars, euros and more.'],
];
export function FeaturePicker({ value, set }: { value: string[]; set: (v: string[]) => void }) {
  return (
    <div className="features">
      {FEATURES.map(([id, name, about]) => (
        <label key={id} className="check">
          <input
            type="checkbox"
            checked={value.includes(id)}
            onChange={(e) => set(e.target.checked ? [...value, id] : value.filter((x) => x !== id))}
          />
          <span>
            {name}
            <small>{about}</small>
          </span>
        </label>
      ))}
    </div>
  );
}
