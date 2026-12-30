import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { arrange, Filters, NoMatch, Pick, Rows, Th, useList } from '../../components/list';
import {
  Badge,
  Dialog,
  Empty,
  Load,
  Money,
  Page,
  Pager,
  Problem,
  RowMenu,
  Select,
  Text,
  BranchSelect,
  useAccounts,
  useCanEdit,
  useOrg,
} from '../../components/ui';
import { api, date, money, today, trim, useGet, useSend } from '../../lib/api';

const NUM = { inputMode: 'decimal', pattern: '\\s*\\d+(\\.\\d{1,4})?\\s*', title: 'A number like 1500.00, without commas' };
export function Products() {
  const q = useGet<any[]>('/items'),
    edit = useCanEdit('stock'),
    list = useList('name', 'asc', ['kind']),
    params = { get: list.get },
    [open, show] = useState<{ what: 'edit' | 'adjust' | 'history'; i?: any } | null>(params.get('new') && edit ? { what: 'edit' } : null);
  const setOpen = (o: typeof open) => {
    show(o);
    if (!o && params.get('new')) list.set({ new: '' });
  };
  useEffect(() => {
    if (params.get('new') && edit) show({ what: 'edit' });
  }, [list.get('new')]);
  return (
    <Page
      title="Products and stock"
      actions={
        <>
          {edit && (
            <button className="primary in-bar" onClick={() => setOpen({ what: 'edit' })}>
              New product
            </button>
          )}
        </>
      }
    >
      <Load q={q}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty>
              No products yet. Add what you sell to fill in invoices faster and keep count of stock.
              {edit && (
                <p>
                  <Link to="/import">Import a list from another system</Link>
                </p>
              )}
            </Empty>
          ) : (
            (() => {
              const kind = list.get('kind'),
                low = (i: any) => i.kind === 'stock' && i.is_active && Number(i.quantity) <= Number(i.reorder_level),
                a = arrange(
                  rows.filter((i) => !kind || (kind === 'low' ? low(i) : kind === 'off' ? !i.is_active : i.kind === kind)),
                  list,
                  (i) => [i.name, i.sku, i.barcode],
                  {
                    name: (i) => i.name,
                    type: (i) => i.kind,
                    price: (i) => i.sale_price,
                    quantity: (i) => (i.kind === 'stock' ? i.quantity : null),
                    value: (i) => (i.kind === 'stock' ? i.value : null),
                  },
                  ['price', 'quantity', 'value'],
                );
              return (
                <>
                  <Filters list={list} find="Name, code or barcode">
                    <Pick
                      list={list}
                      k="kind"
                      label="Show"
                      all="All"
                      options={[
                        ['stock', 'Stock'],
                        ['service', 'Services'],
                        ['low', 'Running low'],
                        ['off', 'Switched off'],
                      ]}
                    />
                  </Filters>
                  {a.total === 0 ? (
                    <NoMatch list={list} />
                  ) : (
                    <div className="scroll">
                      <table className="cards">
                        <thead>
                          <tr>
                            <Th list={list} k="name">
                              Product
                            </Th>
                            <Th list={list} k="type">
                              Type
                            </Th>
                            <Th list={list} k="price" right>
                              Sale price
                            </Th>
                            <Th list={list} k="quantity" right>
                              In stock
                            </Th>
                            <Th list={list} k="value" right>
                              Stock value
                            </Th>
                            <th>
                              <span className="sr">Actions</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {a.rows.map((i) => {
                            const stock = i.kind === 'stock',
                              low = stock && i.is_active && Number(i.quantity) <= Number(i.reorder_level);
                            return (
                              <tr key={i.id}>
                                <td className="c-top">
                                  {i.name} {!i.is_active && <Badge s={['Off', 'plain']} />}
                                  <small>{i.sku}</small>
                                </td>
                                <td className="c-a">{stock ? 'Stock' : 'Service'}</td>
                                <td className="r c-amt">
                                  <Money v={i.sale_price} />
                                </td>
                                <td className="r num c-st">
                                  {stock && trim(i.quantity)}
                                  {low && <small className="late">{Number(i.quantity) ? 'Running low' : 'Out of stock'}</small>}
                                </td>
                                <td className="r c-no">{stock && <Money v={i.value} />}</td>
                                <td className="r nowrap c-st2">
                                  <RowMenu name={i.name}>
                                    {' '}
                                    {stock && <button onClick={() => setOpen({ what: 'history', i })}>History</button>}
                                    {edit && stock && <button onClick={() => setOpen({ what: 'adjust', i })}>Adjust</button>}
                                    {edit && <button onClick={() => setOpen({ what: 'edit', i })}>Edit</button>}
                                  </RowMenu>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <Pager {...a} />
                </>
              );
            })()
          )
        }
      </Load>
      {open?.what === 'edit' && <Edit i={open.i} onClose={() => setOpen(null)} />}
      {open?.what === 'adjust' && <Adjust i={open.i} onClose={() => setOpen(null)} />}
      {open?.what === 'history' && <History i={open.i} onClose={() => setOpen(null)} />}
    </Page>
  );
}
function Edit({ i, onClose }: { i?: any; onClose: () => void }) {
  const { all } = useAccounts(),
    kra = useOrg().kra.includes('stock'),
    rates = useGet<any[]>('/tax-rates');
  const opts = (type: string) =>
    all.filter((a) => a.type === type && a.is_active && !a.system_key).map((a) => [a.id, `${a.code} ${a.name}`] as [string, string]);
  const [f, setF] = useState({
      sku: i?.sku ?? '',
      name: i?.name ?? '',
      kind: i?.kind ?? 'stock',
      salePrice: i ? trim(i.sale_price) : '',
      purchasePrice: i ? trim(i.purchase_price) : '',
      incomeAccountId: i?.income_account_id ?? '',
      expenseAccountId: i?.expense_account_id ?? '',
      taxRateId: i?.tax_rate_id ?? '',
      reorderLevel: i ? trim(i.reorder_level) : '0',
      barcode: i?.barcode ?? '',
      etimsClass: i?.etims_class ?? '',
    }),
    [batches, setBatches] = useState<boolean>(i?.track_batches ?? false),
    [on, setOn] = useState<boolean>(i?.is_active ?? true);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const income = f.incomeAccountId || opts('income')[0]?.[0] || '',
    cost =
      f.expenseAccountId ||
      (all.find((a) => a.type === 'expense' && a.subtype === 'cost-of-sales' && !a.system_key && a.is_active)?.id ??
        opts('expense')[0]?.[0] ??
        '');
  const send = useSend(
    () =>
      api(i ? 'PUT' : 'POST', `/items${i ? `/${i.id}` : ''}`, {
        ...f,
        incomeAccountId: income,
        expenseAccountId: cost,
        salePrice: f.salePrice.trim() || '0',
        purchasePrice: f.purchasePrice.trim() || '0',
        reorderLevel: f.reorderLevel.trim() || '0',
        taxRateId: f.taxRateId || null,
        isActive: on,
        trackBatches: batches && f.kind === 'stock',
      }),
    onClose,
  );
  return (
    <Dialog title={i ? 'Edit product' : 'New product'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <Text label="Name" value={f.name} set={set('name')} required />
          <Text label="Code" value={f.sku} set={set('sku')} required />
          <Text
            label="Barcode"
            value={f.barcode}
            set={set('barcode')}
            maxLength={60}
            hint="Click here, then scan the product."
            onKeyDown={(e: { key: string; preventDefault: () => void }) => e.key === 'Enter' && e.preventDefault()}
          />
          <Select
            label="Type"
            value={f.kind}
            set={set('kind')}
            options={[
              ['stock', 'Goods I keep in stock'],
              ['service', 'Service, or goods I do not count'],
            ]}
          />
          <Select
            label="VAT"
            value={f.taxRateId}
            set={set('taxRateId')}
            required={false}
            placeholder="No VAT"
            options={(rates.data ?? []).map((r) => [r.id, r.name])}
          />
          <Text label="Sale price before VAT" value={f.salePrice} set={set('salePrice')} {...NUM} />
          <Text label="Usual buying price before VAT" value={f.purchasePrice} set={set('purchasePrice')} {...NUM} />
          <Select label="Sales go to" value={income} set={set('incomeAccountId')} options={opts('income')} />
          <Select label="Cost goes to" value={cost} set={set('expenseAccountId')} options={opts('expense')} />
          {kra && f.kind === 'stock' && (
            <Text
              label="KRA item class"
              value={f.etimsClass}
              set={set('etimsClass')}
              inputMode="numeric"
              pattern="\d{8,10}"
              title="8 to 10 digits"
              hint="Leave empty to use the class of the account its sales go to."
            />
          )}
          {f.kind === 'stock' && <Text label="Warn me when stock falls to" value={f.reorderLevel} set={set('reorderLevel')} {...NUM} />}
        </div>
        {f.kind === 'stock' && (
          <label className="check">
            <input type="checkbox" checked={batches} onChange={(e) => setBatches(e.target.checked)} /> Follow batches and expiry dates, such
            as for medicine and food
          </label>
        )}
        <label className="check">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Available for new documents
        </label>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Save product
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function Adjust({ i, onClose }: { i: any; onClose: () => void }) {
  const { all } = useAccounts(),
    kra = useOrg().kra.includes('stock'),
    [gone, setGone] = useState(false),
    [way, setWay] = useState('-'),
    [n, setN] = useState(''),
    [cost, setCost] = useState(''),
    [on, setOn] = useState(today()),
    [note, setNote] = useState(''),
    [branch, setBranch] = useState(''),
    [batch, setBatch] = useState(''),
    [expires, setExpires] = useState(''),
    [picked, setPicked] = useState('');
  const options = all.filter(
      (a) => a.is_active && (a.system_key === 'stock_adjust' || (!a.system_key && (a.type === 'equity' || a.type === 'expense'))),
    ),
    account = picked || options.find((a) => a.system_key === 'stock_adjust')?.id || '';
  const send = useSend(
    () =>
      api('POST', `/items/${i.id}/adjust`, {
        date: on,
        quantity: `${way === '-' ? '-' : ''}${n.trim()}`,
        unitCost: way === '+' && cost.trim() ? cost.trim() : null,
        accountId: account,
        locationId: branch || null,
        batch: batch.trim() || null,
        expiresOn: (way === '+' && expires) || null,
        discarded: kra && way === '-' && gone,
        note,
      }),
    onClose,
  );
  return (
    <Dialog title={`Adjust stock: ${i.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          {trim(i.quantity)} in stock now, worth {money(i.value)}. Use this for a stock count, damage, or the stock you started with.
        </p>
        <div className="grid2">
          <Select
            label="Change"
            value={way}
            set={setWay}
            options={[
              ['-', 'Take away'],
              ['+', 'Add'],
            ]}
          />
          <Text label="How many" value={n} set={setN} required {...NUM} />
          {way === '+' && (
            <Text
              label="Cost of each"
              value={cost}
              set={setCost}
              required={!Number(i.quantity)}
              hint={Number(i.quantity) ? 'Leave empty to use the average cost.' : undefined}
              {...NUM}
            />
          )}
          <Text label="Date" type="date" value={on} set={setOn} required />
          <BranchSelect value={branch} set={setBranch} />
          {i.track_batches && <Text label="Batch" value={batch} set={setBatch} maxLength={60} />}
          {i.track_batches && way === '+' && <Text label="Expiry date" type="date" value={expires} set={setExpires} />}
          <Text label="Reason" value={note} set={setNote} required />
          <Select label="Record against" value={account} set={setPicked} options={options.map((a) => [a.id, `${a.code} ${a.name}`])} />
        </div>
        {kra && way === '-' && (
          <label className="check">
            <input type="checkbox" checked={gone} onChange={(e) => setGone(e.target.checked)} /> These were damaged, expired or lost. KRA is
            told the reason
          </label>
        )}
        {way === '+' && (
          <p className="muted">For stock you already had when you started using Hesabu, record it against Opening Balances.</p>
        )}
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Adjust stock
          </button>
        </div>
      </form>
    </Dialog>
  );
}
function History({ i, onClose }: { i: any; onClose: () => void }) {
  const q = useGet<any[]>(`/items/${i.id}/moves`);
  return (
    <Dialog title={`History: ${i.name}`} onClose={onClose}>
      <Load q={q}>
        {(all) =>
          all.length === 0 ? (
            <p>Nothing has moved yet.</p>
          ) : (
            <Rows
              rows={all}
              find="What, branch or batch"
              words={(m) => [m.note, m.location, m.batch]}
              columns={{ date: (m) => m.id, quantity: (m) => m.quantity, value: (m) => m.value }}
              numbers={['date', 'quantity', 'value']}
              sort="date"
              day={(m) => m.move_date}
            >
              {(rows, list) => (
                <div className="scroll">
                  <table className="small">
                    <thead>
                      <tr>
                        <Th list={list} k="date" date>
                          Date
                        </Th>
                        <th>What</th>
                        <Th list={list} k="quantity" right>
                          Quantity
                        </Th>
                        <Th list={list} k="value" right>
                          Value
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((m) => (
                        <tr key={m.id}>
                          <td className="nowrap">{date(m.move_date)}</td>
                          <td>
                            {m.entry_id ? <Link to={`/journal/${m.entry_id}`}>{m.note}</Link> : m.note}
                            {(m.location || m.batch || m.expires_on) && (
                              <small>
                                {[m.location, m.batch && `batch ${m.batch}`, m.expires_on && `expires ${date(m.expires_on)}`]
                                  .filter(Boolean)
                                  .join(', ')}
                              </small>
                            )}
                          </td>
                          <td className="r num">{trim(m.quantity)}</td>
                          <td className="r">
                            <Money v={m.value} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Rows>
          )
        }
      </Load>
    </Dialog>
  );
}
