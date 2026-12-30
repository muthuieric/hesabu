import { useState } from 'react';
import { arrange, Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import {
  Badge,
  BranchSelect,
  Dialog,
  Empty,
  Load,
  Money,
  Page,
  Pager,
  Problem,
  Select,
  Text,
  useBranches,
  useCanEdit,
  Stack,
} from '../../components/ui';
import { addDays, api, date, today, trim, useGet, useSend } from '../../lib/api';

/** What each branch holds, batch by batch, with the ones about to expire easy to find. */
export function Places() {
  const q = useGet<any[]>('/items/report/places'),
    list = useList('name', 'asc', ['place', 'soon']),
    branches = useBranches(),
    edit = useCanEdit('stock'),
    [moving, setMoving] = useState(false),
    now = today();
  const soon = (r: any) => r.expires_on && r.expires_on <= addDays(now, 30);
  return (
    <Page
      title="Branches and expiry"
      actions={
        edit &&
        branches.some((b) => b.is_active) && (
          <button className="primary" onClick={() => setMoving(true)}>
            Move stock
          </button>
        )
      }
    >
      <Load q={q}>
        {(rows) => {
          if (!rows.length) return <Empty>Nothing is in stock. Post a bill for goods, or adjust a product, to begin.</Empty>;
          const a = arrange(
            rows.filter((r) => (!list.get('place') || (r.location_id ?? 'main') === list.get('place')) && (!list.get('soon') || soon(r))),
            list,
            (r) => [r.name, r.sku, r.batch, r.location],
            {
              name: (r) => r.name,
              place: (r) => r.location,
              batch: (r) => r.batch,
              expires: (r) => r.expires_on,
              quantity: (r) => r.quantity,
              value: (r) => r.value,
            },
            ['quantity', 'value'],
          );
          return (
            <>
              <Filters list={list} find="Product, code or batch">
                {branches.length > 0 && (
                  <Pick
                    list={list}
                    k="place"
                    label="Branch"
                    all="All branches"
                    options={[['main', 'Main store'], ...branches.map((b) => [b.id, b.name] as [string, string])]}
                  />
                )}
                <Pick list={list} k="soon" label="Show" all="Everything" options={[['yes', 'Expired or within 30 days']]} />
              </Filters>
              {a.total === 0 ? (
                <NoMatch list={list} />
              ) : (
                <div className="scroll">
                  <Stack amount={4}>
                    <thead>
                      <tr>
                        <Th list={list} k="name">
                          Product
                        </Th>
                        <Th list={list} k="place">
                          Branch
                        </Th>
                        <Th list={list} k="batch">
                          Batch
                        </Th>
                        <Th list={list} k="expires" date>
                          Expires
                        </Th>
                        <Th list={list} k="quantity" right>
                          In stock
                        </Th>
                        <Th list={list} k="value" right>
                          Value
                        </Th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.rows.map((r) => (
                        <tr key={`${r.item_id}${r.location_id}${r.batch}${r.expires_on}`}>
                          <td>
                            {r.name}
                            <small>{r.sku}</small>
                          </td>
                          <td>{r.location}</td>
                          <td>{r.batch}</td>
                          <td>
                            {r.expires_on && date(r.expires_on)}{' '}
                            {r.expires_on && r.expires_on < now ? (
                              <Badge s={['Expired', 'bad']} />
                            ) : (
                              soon(r) && <Badge s={['Soon', 'warn']} />
                            )}
                          </td>
                          <td className="r num">{trim(r.quantity)}</td>
                          <td className="r">
                            <Money v={r.value} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Stack>
                </div>
              )}
              <Pager {...a} />
              <p className="muted">
                What expires first is sold first, and expired goods cannot be sold. To take them off, open Products and stock and adjust the
                product.
                {branches.length === 0 && ' Add branches under Settings to follow stock in more than one place.'}
              </p>
            </>
          );
        }}
      </Load>
      {moving && <Move rows={q.data ?? []} onClose={() => setMoving(false)} />}
    </Page>
  );
}

function Move({ rows, onClose }: { rows: any[]; onClose: () => void }) {
  const branches = useBranches(),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(branches.find((b) => b.is_active)?.id ?? ''),
    [on, setOn] = useState(today()),
    [note, setNote] = useState(''),
    [lines, setLines] = useState([{ key: 1, itemId: '', quantity: '' }]);
  const here = [
    ...rows
      .filter((r) => (r.location_id ?? '') === from)
      .reduce(
        (m, r) => m.set(r.item_id, { name: r.name, n: (m.get(r.item_id)?.n ?? 0) + Number(r.quantity) }),
        new Map<string, { name: string; n: number }>(),
      ),
  ] as [string, { name: string; n: number }][];
  const patch = (k: number, p: object) => setLines(lines.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const send = useSend(
    () =>
      api('POST', '/items/transfer', {
        date: on,
        fromId: from || null,
        toId: to || null,
        note,
        lines: lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, quantity: l.quantity.trim() })),
      }),
    onClose,
  );
  return (
    <Dialog title="Move stock" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="grid2">
          <BranchSelect
            label="From"
            value={from}
            set={(v) => {
              setFrom(v);
              setLines([{ key: Date.now(), itemId: '', quantity: '' }]);
            }}
          />
          <BranchSelect label="To" value={to} set={setTo} />
          <Text label="Date" type="date" value={on} set={setOn} required />
          <Text label="Note" value={note} set={setNote} />
        </div>
        {lines.map((l) => (
          <div className="grid2" key={l.key}>
            <Select
              label="Product"
              value={l.itemId}
              set={(itemId) => patch(l.key, { itemId })}
              placeholder="Choose…"
              options={here.map(([id, x]) => [id, `${x.name} (${trim(x.n.toFixed(4))} here)`])}
            />
            <Text
              label="How many"
              value={l.quantity}
              set={(quantity) => patch(l.key, { quantity })}
              required
              inputMode="decimal"
              pattern="\s*\d+(\.\d{1,4})?\s*"
            />
          </div>
        ))}
        <button type="button" onClick={() => setLines([...lines, { key: Date.now(), itemId: '', quantity: '' }])}>
          Add another product
        </button>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending}>
            Move stock
          </button>
        </div>
      </form>
    </Dialog>
  );
}
