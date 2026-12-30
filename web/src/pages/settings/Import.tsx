import Papa from 'papaparse';
import { useState } from 'react';
import { Field, LinkButton, Page, Problem, Select, Text, useCanEdit, useCanSee, useOrg } from '../../components/ui';
import { api, date, money, today, useSend } from '../../lib/api';
import { saveCsv } from '../../lib/csv';
import { dateOrder, OldFile, Order, plain, readOldFile, toDate } from '../../lib/old-books';

interface Column {
  key: string;
  label: string;
  need?: boolean;
  /** Other headings people use, from QuickBooks, Sage, Zoho and their own spreadsheets. */
  also: string[];
}
const col = (key: string, label: string, need: boolean, ...also: string[]): Column => ({ key, label, need, also });
const PERSON = [
  col(
    'name',
    'Name',
    true,
    'customer',
    'supplier',
    'vendor',
    'company',
    'display name',
    'full name',
    'customer full name',
    'customer name',
    'supplier name',
    'vendor name',
  ),
  col('email', 'Email', false, 'email address', 'main email'),
  col('phone', 'Phone', false, 'mobile', 'telephone', 'phone number', 'main phone', 'phone numbers'),
  col('taxPin', 'KRA PIN', false, 'pin', 'tax id', 'tax pin', 'vat number', 'tin'),
  col('address', 'Address', false, 'billing address', 'location', 'town'),
];
const KINDS: { id: string; name: string; about: string; areas: string[]; columns: Column[]; example: string[][] }[] = [
  {
    id: 'customers',
    name: 'Customers',
    about: 'Names and how to reach them.',
    areas: ['sales'],
    columns: [...PERSON, col('creditLimit', 'Credit limit', false, 'limit')],
    example: [['Mama Njeri Shop', 'njeri@example.com', '0712 345 678', 'A123456789B', 'Thika', '50000']],
  },
  {
    id: 'suppliers',
    name: 'Suppliers',
    about: 'Names and how to reach them.',
    areas: ['purchases'],
    columns: PERSON,
    example: [['Bidco', 'orders@example.com', '0722 000 111', 'P123456789C', 'Nairobi']],
  },
  {
    id: 'products',
    name: 'Products and opening stock',
    about: 'Your price list, with what you have on the shelf and what it cost.',
    areas: ['stock', 'accounting'],
    columns: [
      col('name', 'Name', true, 'product', 'item', 'product/service', 'product/service name', 'item name', 'description', 'product name'),
      col('sku', 'Code', false, 'sku', 'item code', 'product code'),
      col('barcode', 'Barcode', false, 'upc', 'ean'),
      col('kind', 'Type (stock or service)', false, 'type', 'item type'),
      col(
        'salePrice',
        'Sale price before VAT',
        false,
        'price',
        'sales price',
        'selling price',
        'sale price',
        'sales price / rate',
        'sales price/rate',
        'rate',
      ),
      col('purchasePrice', 'Cost of each', false, 'cost', 'purchase cost', 'buying price', 'purchase price', 'average cost'),
      col('quantity', 'Quantity in stock', false, 'quantity', 'qty', 'quantity on hand', 'qty on hand', 'stock', 'stock on hand'),
      col('vat', 'VAT (16, zero, exempt or none)', false, 'vat', 'tax', 'vat rate', 'tax rate'),
      col('reorderLevel', 'Warn when stock falls to', false, 'reorder level', 'reorder point', 'reorder pt (min)', 'minimum'),
    ],
    example: [['Sugar 1 kg', 'SUG1', '6161100100011', 'stock', '150', '120', '40', '16', '10']],
  },
  {
    id: 'invoices',
    name: 'Unpaid invoices',
    about: 'What customers still owed you when you started here.',
    areas: ['sales', 'accounting'],
    columns: [
      col('name', 'Customer', true, 'customer name', 'name', 'client'),
      col('number', 'Invoice number', true, 'number', 'invoice', 'no', 'no.', 'num', 'invoice no'),
      col('date', 'Date', true, 'invoice date'),
      col('due', 'Due date', false, 'due'),
      col('amount', 'Amount still owed', true, 'balance', 'open balance', 'amount due', 'outstanding', 'balance due', 'amount'),
    ],
    example: [['Mama Njeri Shop', '1045', '15/11/2026', '15/12/2026', '12500']],
  },
  {
    id: 'bills',
    name: 'Unpaid bills',
    about: 'What you still owed suppliers.',
    areas: ['purchases', 'accounting'],
    columns: [
      col('name', 'Supplier', true, 'supplier name', 'vendor', 'name'),
      col('number', 'Bill number', true, 'number', 'invoice number', 'invoice', 'bill', 'no', 'no.', 'num'),
      col('date', 'Date', true, 'bill date', 'invoice date'),
      col('due', 'Due date', false, 'due'),
      col('amount', 'Amount still owed', true, 'balance', 'open balance', 'amount due', 'outstanding', 'balance due', 'amount'),
    ],
    example: [['Bidco', 'INV-882', '01/12/2026', '31/12/2026', '40000']],
  },
  {
    id: 'balances',
    name: 'Account balances',
    about: 'Bank, loans, capital and the rest of your old trial balance. Do this last.',
    areas: ['accounting'],
    columns: [
      col('account', 'Account code or name', true, 'account', 'code', 'account name', 'account code'),
      col('debit', 'Debit', false, 'dr'),
      col('credit', 'Credit', false, 'cr'),
    ],
    example: [
      ['1000', '85000', ''],
      ["Owner's Capital", '', '85000'],
    ],
  },
];
interface Result {
  done: boolean;
  added: number;
  skipped: number;
  problems: { row: number; message: string }[];
  left: string;
}

/** Brings in what a business already has, from any spreadsheet saved as CSV. */
export function Import() {
  const org = useOrg(),
    kinds = KINDS.filter((k) => k.areas.every((a) => org.can[a] === 'edit')),
    [id, setId] = useState(kinds[0]?.id ?? '');
  const kind = KINDS.find((k) => k.id === id);
  return (
    <Page title="Import">
      {!kind ? (
        <p>Your access does not include adding records.</p>
      ) : (
        <div className="settings one broad">
          <section>
            <p>
              Bring in your lists from QuickBooks, Sage, Excel or any other system. Start with people and products, then what is unpaid, and
              account balances last.
            </p>
            <div className="choices" role="radiogroup" aria-label="What to import">
              {kinds.map((k) => (
                <label key={k.id} className={k.id === id ? 'on' : ''}>
                  <input type="radio" name="kind" checked={k.id === id} onChange={() => setId(k.id)} />
                  <b>{k.name}</b>
                  <span>{k.about}</span>
                </label>
              ))}
            </div>
          </section>
          <One key={id} kind={kind} />
        </div>
      )}
    </Page>
  );
}
function One({ kind }: { kind: (typeof KINDS)[number] }) {
  const [file, setFile] = useState<(OldFile & { name: string }) | null>(null),
    [order, setOrder] = useState<Order | ''>(''),
    [map, setMap] = useState<Record<string, string>>({}),
    [on, setOn] = useState(today()),
    [bad, setBad] = useState<Error | null>(null),
    dates = ['date', 'due'].filter((k) => map[k]),
    // 03/04/2026 is 3 April here and 4 March in an American file. When the dates themselves do not show which, a person says.
    written = file && dates.length ? dateOrder(file.rows.flatMap((r) => dates.map((k) => r[Number(map[k])] ?? ''))) : 'none',
    way: Order | '' = order || (written === 'day' || written === 'month' ? written : ''),
    dated = kind.id === 'products' || kind.id === 'balances',
    books = useCanEdit('accounting'),
    reports = useCanSee('reports');
  const read = async (f: File) => {
    setBad(null);
    send.reset();
    check.reset();
    if (/\.xlsx?$/i.test(f.name))
      return setBad(new Error('This is an Excel file. In Excel choose File, Save As, and pick CSV. Then choose that file here.'));
    const text = await f.text(),
      all = (Papa.parse<string[]>(text.replace(/^\ufeff/, ''), { skipEmptyLines: false }).data ?? []).map((r) =>
        r.map((c) => String(c).trim()),
      );
    const old = readOldFile(all, kind.id, kind.columns);
    if (!old.rows.length) return setBad(new Error('There are no rows in that file.'));
    if (old.rows.length > 2000) return setBad(new Error(`That file has ${old.rows.length} rows. Split it into files of up to 2,000.`));
    setMap(old.map);
    setOrder('');
    setFile({ ...old, name: f.name });
  };
  const cell = (r: string[], k: string) => {
    const v = r[Number(map[k])] ?? '';
    return dates.includes(k) ? toDate(v, way || 'day') : v;
  };
  const body = (check: boolean) => ({
    date: on,
    check,
    rows: file!.rows.map((r) =>
      Object.fromEntries(kind.columns.filter((c) => map[c.key]).map((c) => [c.key, cell(r, c.key).slice(0, 500)])),
    ),
  });
  const check = useSend(() => api<Result>('POST', `/import/${kind.id}`, body(true))),
    send = useSend(() => api<Result>('POST', `/import/${kind.id}`, body(false)));
  const missing = kind.columns.filter((c) => c.need && !map[c.key]),
    r = send.data ?? check.data,
    ready = check.data && !check.data.problems.length && !send.data?.done;
  return (
    <section>
      <h2>{kind.name}</h2>
      <p className="calls">
        <label className="button file primary">
          {file ? 'Choose another file' : 'Choose a CSV file'}
          <input
            type="file"
            accept=".csv,.txt,.xls,.xlsx,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void read(f);
            }}
          />
        </label>
        <button type="button" onClick={() => saveCsv(`${kind.id}-template.csv`, [kind.columns.map((c) => c.label), ...kind.example])}>
          Download a template
        </button>
      </p>
      <Problem error={bad ?? check.error ?? send.error} />
      {file && !send.data?.done && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) send.mutate(undefined);
            else check.mutate(undefined);
          }}
        >
          <p>
            {file.rows.length} {file.rows.length === 1 ? 'row' : 'rows'} in {file.name}. Say which column holds what.
          </p>
          <div className="grid4">
            {kind.columns.map((c) => (
              <Select
                key={c.key}
                label={c.label}
                value={map[c.key] ?? ''}
                set={(v) => {
                  setMap({ ...map, [c.key]: v });
                  check.reset();
                }}
                required={!!c.need}
                placeholder={c.need ? 'Choose…' : 'Not in the file'}
                options={file.head.map((h, i) => [String(i), h || `Column ${i + 1}`])}
              />
            ))}
            {written !== 'none' && (
              <Select
                label="How dates are written"
                value={way}
                set={(v) => {
                  setOrder(v as Order);
                  check.reset();
                }}
                placeholder="Choose…"
                options={[
                  ['day', 'Day first (31/12)'],
                  ['month', 'Month first (12/31)'],
                ]}
              />
            )}
            {dated && (
              <Text label="Balances are as of" type="date" value={on} set={setOn} required hint="Usually the day before you start here." />
            )}
          </div>
          {written === 'both' && (
            <p className="notice warn">
              Some dates in this file put the day first and others the month. Make them all the same, then choose it again.
            </p>
          )}
          {file.left.length > 0 && (
            <p className="notice">
              Left out: {file.left.join(', ')}.
              {kind.id === 'balances' &&
                ' Customers, suppliers and stock get their balances from your unpaid invoices, unpaid bills and products, so import those first.'}
            </p>
          )}
          {kind.id === 'products' && !map.vat && (
            <p className="notice warn">
              No column says the VAT, so these products will have none. Add a VAT column to your file, or set it on each product.
            </p>
          )}
          <div className="scroll">
            <table className="small">
              <thead>
                <tr>
                  {kind.columns
                    .filter((c) => map[c.key])
                    .map((c) => (
                      <th key={c.key}>{c.label}</th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {file.rows.slice(0, 5).map((row, i) => (
                  <tr key={i}>
                    {kind.columns
                      .filter((c) => map[c.key])
                      .map((c) => (
                        <td key={c.key}>
                          {dates.includes(c.key) && /^\d{4}-\d\d-\d\d$/.test(cell(row, c.key)) ? date(cell(row, c.key)) : cell(row, c.key)}
                        </td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r && r.problems.length > 0 && (
            <div className="notice bad" role="alert">
              <p>
                <b>Nothing was added.</b> Fix these rows in your file and choose it again:
              </p>
              <ul>
                {r.problems.slice(0, 20).map((p) => (
                  <li key={p.row}>
                    Row {file.at[p.row - 1]} ({file.rows[p.row - 1]?.find((c) => c)}): {p.message}
                  </li>
                ))}
              </ul>
              {r.problems.length > 20 && <p>And {r.problems.length - 20} more.</p>}
            </div>
          )}
          {ready && (
            <p className="notice good" role="status">
              Every row is fine. {check.data!.added} will be added
              {check.data!.skipped > 0 && `, and ${check.data!.skipped} are here already or empty`}.
              {kind.id === 'balances' &&
                /[1-9]/.test(check.data!.left) &&
                ` The two sides differ by ${money(check.data!.left.replace('-', ''))}, which goes to Opening Balances.`}
            </p>
          )}
          <div className="form-actions">
            <button
              className="primary"
              disabled={check.isPending || send.isPending || missing.length > 0 || written === 'both' || (written !== 'none' && !way)}
            >
              {check.isPending ? 'Checking…' : send.isPending ? 'Adding…' : ready ? `Add ${check.data!.added}` : 'Check the file'}
            </button>
          </div>
        </form>
      )}
      {send.data?.done && (
        <div className="notice good" role="status">
          <p>
            Done. {send.data.added} added{send.data.skipped > 0 && `, and ${send.data.skipped} were here already or empty`}.
          </p>
          {books && reports && kind.id !== 'customers' && kind.id !== 'suppliers' && (
            <p>
              Now compare the <a href="/reports?r=trial-balance">trial balance</a> with your old one.
            </p>
          )}
        </div>
      )}
      {!file && <p className="muted">Nothing goes in until every row is right, and importing the same file twice adds nothing twice.</p>}
    </section>
  );
}
