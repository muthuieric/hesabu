import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Dialog, Empty, Load, Money, Page, Problem, Select, useAccounts, useCanEdit, useOrg } from '../../components/ui';
import { Rows } from '../../components/list';
import { api, date, trim, useGet, useSend } from '../../lib/api';

const TO: Record<string, string> = { bill: '/bills', supplier_credit: '/supplier-credits' };
const SHOW: [string, string][] = [
  ['new', 'To decide'],
  ['done', 'Accepted'],
  ['hidden', 'Hidden'],
];
/** What suppliers told KRA they sold to this business. Someone here decides which ones are true. */
export function KraInvoices() {
  const [show, setShow] = useState('new'),
    q = useGet(`/etims-purchases?show=${show}`),
    edit = useCanEdit('purchases'),
    owner = useOrg().role === 'owner',
    [open, setOpen] = useState<any>(null),
    [news, setNews] = useState<number | null>(null);
  const check = useSend(
      () => api('POST', '/etims-purchases/fetch'),
      (r) => setNews(r.found),
    ),
    act = useSend((v: { id: string; what: string; body?: object }) => api('POST', `/etims-purchases/${v.id}/${v.what}`, v.body ?? {}));
  return (
    <Page
      title="Invoices from KRA"
      actions={
        edit &&
        q.data?.on && (
          <button disabled={check.isPending} onClick={() => check.mutate(undefined)}>
            {check.isPending ? 'Asking KRA…' : 'Check now'}
          </button>
        )
      }
    >
      <div className="kra-invoices">
        <p className="muted">
          Suppliers report what they sold you to KRA. Match each one with your bill or expense, and KRA is told that you accept it. If
          something is not yours, ask the supplier to correct it.
        </p>
        <div className="tabs">
          {SHOW.map(([k, name]) => (
            <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>
              {name}
            </button>
          ))}
        </div>
        <Problem error={check.error ?? act.error} />
        <Load q={q}>
          {(d) =>
            !d.on ? (
              <Empty>
                This is turned off.{' '}
                {owner ? (
                  <Link to="/connections">Turn it on under Connections, KRA eTIMS.</Link>
                ) : (
                  'The owner can turn it on under Connections.'
                )}
              </Empty>
            ) : (
              <>
                <p className="muted" role="status">
                  {news !== null && `${news === 0 ? 'Nothing new.' : news === 1 ? '1 new invoice.' : `${news} new invoices.`} `}
                  {d.fetchedAt
                    ? `Last checked ${new Date(d.fetchedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.`
                    : 'Not checked yet.'}
                </p>
                {d.error && !check.error && <p className="notice warn">The last check did not work: {d.error}</p>}
                {d.rows.length === 0 ? (
                  <Empty>
                    {show === 'new'
                      ? 'Nothing to decide. Hesabu asks KRA every two hours.'
                      : show === 'done'
                        ? 'Nothing accepted yet.'
                        : 'Nothing hidden.'}
                  </Empty>
                ) : (
                  <Rows
                    key={show}
                    rows={d.rows as any[]}
                    find="Supplier, PIN, number or amount"
                    words={(p) => [p.supplier, p.supplier_pin, String(p.invoice_no), p.total, p.cost_number]}
                    columns={{ date: (p) => p.sale_date }}
                    sort="date"
                    day={(p) => p.sale_date}
                    choices={[
                      {
                        k: 'kind',
                        label: 'Kind',
                        all: 'All',
                        options: [
                          ['invoice', 'Invoices'],
                          ['credit', 'Credit notes'],
                        ],
                        test: (p, v) => (p.receipt_type === 'R') === (v === 'credit'),
                      },
                    ]}
                  >
                    {(rows) => (
                      <ul className="asks">
                        {rows.map((p: any) => (
                          <Row key={p.id} p={p} edit={edit} busy={act.isPending} act={act.mutate} choose={() => setOpen(p)} />
                        ))}
                      </ul>
                    )}
                  </Rows>
                )}
              </>
            )
          }
        </Load>
      </div>
      {open && <MakeBill p={open} onClose={() => setOpen(null)} />}
    </Page>
  );
}

function Row({ p, edit, busy, act, choose }: { p: any; edit: boolean; busy: boolean; act: (v: any) => void; choose: () => void }) {
  const back = p.receipt_type === 'R',
    linked = p.document_id || p.expense_id,
    name =
      p.cost_kind === 'expense' ? p.cost_number : <Link to={`${TO[p.cost_kind]}/${p.document_id}`}>{p.cost_number ?? 'the draft'}</Link>;
  const accept = (kind: string, costId: string, number: string) =>
    window.confirm(`Tell KRA that you accept this ${back ? 'credit note' : 'invoice'} as ${number}? It cannot be taken back.`) &&
    act({ id: p.id, what: 'accept', body: { kind, costId } });
  return (
    <li>
      <div>
        <b>{p.supplier}</b>{' '}
        {p.status === 'accepted' ? (
          <Badge s={['Accepted', 'good']} />
        ) : p.status === 'queued' ? (
          <Badge s={['Sending', 'warn']} />
        ) : p.status === 'rejected' ? (
          <Badge s={['Refused', 'bad']} />
        ) : null}
        <small>
          {back ? 'Credit note' : 'Invoice'} {p.invoice_no}, {date(p.sale_date)}, PIN {p.supplier_pin}
        </small>
        <small>
          {p.items
            .slice(0, 4)
            .map((i: any) => `${i.name} × ${trim(String(i.quantity))}`)
            .join(', ')}
          {p.items.length > 4 && `, and ${p.items.length - 4} more`}
        </small>
        {p.error && <small className="late">{p.error}</small>}
      </div>
      <b>
        <Money v={p.total} />
        <small>
          VAT <Money v={p.tax} />
        </small>
      </b>
      <p className="calls">
        {p.status === 'accepted' || p.status === 'queued' ? (
          <span>Matched with {name}</span>
        ) : !edit ? null : p.status === 'rejected' ? (
          <>
            <button className="primary" disabled={busy} onClick={() => act({ id: p.id, what: 'retry' })}>
              Send again
            </button>
            <button disabled={busy} onClick={() => act({ id: p.id, what: 'undo' })}>
              Undo the match
            </button>
          </>
        ) : p.status === 'hidden' ? (
          <button disabled={busy} onClick={() => act({ id: p.id, what: 'hide', body: { hidden: false } })}>
            Bring back
          </button>
        ) : linked ? (
          p.cost_status === 'draft' ? (
            <span>You made {name}. Post it to accept this.</span>
          ) : (
            <>
              <span>Matched with {name}, but not sent.</span>
              <button className="primary" disabled={busy} onClick={() => accept(p.cost_kind, p.document_id, p.cost_number)}>
                Accept
              </button>
            </>
          )
        ) : (
          <>
            {p.matches.map((m: any) => (
              <button key={m.id} className="primary" disabled={busy} onClick={() => accept(m.kind, m.id, m.number)}>
                Accept as {m.number}
              </button>
            ))}
            <button disabled={busy} onClick={choose}>
              {back ? 'Make a supplier credit' : 'Make a bill'}
            </button>
            <button className="quiet" disabled={busy} onClick={() => act({ id: p.id, what: 'hide', body: { hidden: true } })}>
              Hide
            </button>
          </>
        )}
      </p>
    </li>
  );
}

function MakeBill({ p, onClose }: { p: any; onClose: () => void }) {
  const { all } = useAccounts(),
    go = useNavigate(),
    back = p.receipt_type === 'R',
    options = all.filter((a) => a.is_active && !a.system_key && a.type === 'expense'),
    [account, setAccount] = useState('');
  const send = useSend(
    () => api('POST', `/etims-purchases/${p.id}/draft`, { accountId: account }),
    (r) => go(`${TO[r.kind]}/${r.id}/edit`),
  );
  return (
    <Dialog title={`${back ? 'Supplier credit' : 'Bill'} from ${p.supplier}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p>
          This makes a draft with the lines KRA has. Products with the same name or barcode as yours are added to stock. You check it before
          it goes into the books. When you post it, KRA is told that you accept the {back ? 'credit note' : 'invoice'}.
        </p>
        <Select
          label="Everything else goes to"
          value={account}
          set={setAccount}
          placeholder="Choose…"
          options={options.map((a) => [a.id, `${a.code} ${a.name}`])}
        />
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending || !account}>
            Make the draft
          </button>
        </div>
      </form>
    </Dialog>
  );
}
