import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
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
  ProjectSelect,
  RowMenu,
  Select,
  Text,
  useAccounts,
  useCanEdit,
  VoidDialog,
  PIN,
} from '../../components/ui';
import { api, date, download, isWaiting, shrink, tell, today, upload, useGet, useSend } from '../../lib/api';

function New({ onClose }: { onClose: () => void }) {
  const accounts = useAccounts(),
    rates = useGet<{ id: string; name: string }[]>('/tax-rates'),
    ai = useGet<{ enabled: boolean }>('/ai');
  const [f, setF] = useState({
    date: today(),
    payee: '',
    total: '',
    paidFromId: '',
    accountId: '',
    taxRateId: '',
    description: '',
    reference: '',
    projectId: '',
    locationId: '',
    etimsNo: '',
    supplierPin: '',
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const [file, setFile] = useState<{ id: string; filename: string } | null>(null),
    [preview, setPreview] = useState(''),
    [notes, setNotes] = useState<string[] | null>(null);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  const read = useSend(
    (id: string) => api('POST', `/ai/receipts/${id}`),
    (r) => {
      // Keeps anything already typed. The reading only fills gaps, and the date, which starts as today.
      setF((x) => ({
        ...x,
        payee: x.payee || r.payee,
        total: x.total || r.total,
        date: r.date || x.date,
        reference: x.reference || r.reference,
        description: x.description || r.description,
        accountId: x.accountId || r.accountId,
        taxRateId: x.taxRateId || r.taxRateId,
      }));
      setNotes(r.notes);
    },
  );
  const add = useSend(
    async (p: File) => {
      const b = await shrink(p);
      setPreview(b.type.startsWith('image/') ? URL.createObjectURL(b) : '');
      return upload(b, p.name || 'receipt.jpg');
    },
    (r) => {
      setFile(r);
      setNotes(null);
      if (ai.data?.enabled) read.mutate(r.id);
    },
  );
  const remember = async () => {
    if (!f.payee.trim() || f.accountId) return;
    const b = await api('GET', `/expenses/before?payee=${encodeURIComponent(f.payee.trim())}`).catch(() => null);
    if (b) setF((x) => (x.accountId ? x : { ...x, accountId: b.accountId, taxRateId: x.taxRateId || b.taxRateId || '' }));
  };
  const send = useSend(
    () =>
      api('POST', '/expenses', {
        ...f,
        total: f.total.trim(),
        taxRateId: f.taxRateId || null,
        projectId: f.projectId || null,
        locationId: f.locationId || null,
        fileIds: file ? [file.id] : [],
      }),
    (r) => {
      if (!isWaiting(r)) tell('Expense recorded');
      onClose();
    },
  );
  return (
    <Dialog title="Record expense" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <div className="receipt">
          {preview && <img src={preview} alt="The receipt you added" />}
          <div>
            <label className="button file">
              {add.isPending ? 'Adding…' : file ? 'Use another photo' : 'Add receipt photo'}
              <input
                type="file"
                accept="image/*,application/pdf"
                onChange={(e) => {
                  const p = e.target.files?.[0];
                  e.target.value = '';
                  if (p) add.mutate(p);
                }}
              />
            </label>
            {file && !preview && <p>{file.filename}</p>}
            {read.isPending && <p role="status">Reading the receipt…</p>}
            {notes && <p role="status">Filled in from the receipt. Check every field before saving.</p>}
          </div>
        </div>
        {notes && notes.length > 0 && (
          <div className="notice warn">
            {notes.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </div>
        )}
        <Problem error={add.error ?? read.error} />
        <div className="grid2">
          <Text label="Paid to" value={f.payee} set={set('payee')} required onBlur={remember} />
          <Text
            label="Amount paid, VAT included"
            value={f.total}
            set={set('total')}
            required
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,2})?\s*"
            title="An amount like 1500.00, without commas"
          />
          <Text label="Date" type="date" value={f.date} set={set('date')} required />
          <Select label="Paid from" value={f.paidFromId} set={set('paidFromId')} options={accounts.bank} placeholder="Choose…" />
          <Select label="What it was for" value={f.accountId} set={set('accountId')} options={accounts.spend} placeholder="Choose…" />
          <Select
            label="VAT in this amount"
            value={f.taxRateId}
            set={set('taxRateId')}
            options={(rates.data ?? []).map((r) => [r.id, r.name])}
            placeholder="No VAT"
            required={false}
          />
          <Text label="Description" value={f.description} set={set('description')} />
          <Text label="Receipt or M-Pesa code" value={f.reference} set={set('reference')} />
          <Text
            label="eTIMS invoice number"
            value={f.etimsNo}
            set={set('etimsNo')}
            maxLength={60}
            hint="KRA may refuse the cost without one."
          />
        </div>
        <details>
          <summary>More details</summary>
          <div className="grid2">
            <Text label="Their KRA PIN" value={f.supplierPin} set={set('supplierPin')} {...PIN} />
            <ProjectSelect value={f.projectId} set={set('projectId')} />
            <BranchSelect value={f.locationId} set={set('locationId')} />
          </div>
        </details>
        <Problem error={send.error} />
        <div className="form-actions">
          <button className="primary" disabled={send.isPending || add.isPending || read.isPending}>
            Record expense
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function Expenses() {
  const [params] = useSearchParams(),
    edit = useCanEdit('purchases'),
    accounts = useAccounts();
  const list = useList('date', 'desc', ['accountId', 'paidFromId']),
    [voiding, setVoiding] = useState<any>(null);
  const q = useGet(`/expenses?${list.query.slice(1)}`, true);
  return (
    <Page
      title="Expenses"
      actions={
        edit && (
          <button className="primary in-bar" onClick={() => list.set({ new: '1' })}>
            Record expense
          </button>
        )
      }
    >
      <Filters list={list} find="Name, description, code or amount" dates>
        <Pick list={list} k="accountId" label="For" all="Everything" options={accounts.spend} />
        <Pick list={list} k="paidFromId" label="Paid from" all="All accounts" options={accounts.bank} />
      </Filters>
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            list.filtered ? (
              <NoMatch list={list} />
            ) : (
              <Empty>No expenses yet. Record money you spend on the spot, such as fuel or airtime.</Empty>
            )
          ) : (
            <>
              <div className="scroll">
                <table className="cards">
                  <thead>
                    <tr>
                      <Th list={list} k="number" date>
                        Number
                      </Th>
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      <Th list={list} k="payee">
                        Paid to
                      </Th>
                      <Th list={list} k="account">
                        For
                      </Th>
                      <Th list={list} k="from">
                        Paid from
                      </Th>
                      <Th list={list} k="tax" right>
                        VAT
                      </Th>
                      <Th list={list} k="total" right>
                        Total
                      </Th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((e: any) => (
                      <tr key={e.id}>
                        <td className="c-a">{e.number}</td>
                        <td className="c-b">{date(e.expense_date)}</td>
                        <td className="c-top">
                          {e.payee}
                          {e.description && <small>{e.description}</small>}
                          {e.project && <small>{e.project}</small>}
                          {e.etims_no && <small>eTIMS {e.etims_no}</small>}
                          {e.files?.map((x: any) => (
                            <button key={x.id} className="link small-link" onClick={() => void download(`/files/${x.id}`, x.filename)}>
                              Receipt
                            </button>
                          ))}
                        </td>
                        <td className="c-more">{e.account}</td>
                        <td className="c-no">{e.paid_from}</td>
                        <td className="r c-no">
                          <Money v={e.tax} />
                        </td>
                        <td className="r c-amt">
                          <Money v={e.total} />
                        </td>
                        <td className="r c-st">
                          {e.status === 'void' ? (
                            <Badge s={['Void', 'plain']} />
                          ) : (
                            edit && (
                              <RowMenu name={e.number}>
                                <button className="late" onClick={() => setVoiding(e)}>
                                  Void
                                </button>
                              </RowMenu>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager {...d} size={list.size} set={list.turn} />
            </>
          )
        }
      </Load>
      {params.get('new') && edit && <New onClose={() => list.set({ new: '' })} />}
      {voiding && <VoidDialog what={voiding.number} path={`/expenses/${voiding.id}/void`} onClose={() => setVoiding(null)} />}
    </Page>
  );
}
