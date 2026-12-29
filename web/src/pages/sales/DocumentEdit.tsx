import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Empty, Field, Page, Problem, BranchSelect, ProjectSelect, Select, Text, useAccounts, useHas, useOrg } from '../../components/ui';
import { t as say } from '../../lib/i18n';
import { addDays, api, today, trim, useGet, useSend } from '../../lib/api';
import { blankLine, editLine, Line, Lines, Rate, sendLines } from './Lines';
import { BUYING, CREDITS, Kind, PATH, T } from './document-kinds';
export function DocumentEdit({ kind }: { kind: Kind }) {
  const { id } = useParams(),
    [params] = useSearchParams();
  const from = params.get('from'); // a credit note started from an invoice
  const existing = useGet(id || from ? `/documents/${id ?? from}` : null);
  const rates = useGet<Rate[]>('/tax-rates');
  const contacts = useGet<{ id: string; name: string }[]>(`/contacts?kind=${T[kind].contacts}`);
  const accounts = useAccounts();
  const title = `${id ? 'Edit' : 'New'} ${T[kind].one}`;
  const err = existing.error ?? rates.error ?? contacts.error;
  if (err)
    return (
      <Page title={title}>
        <Problem error={err} />
      </Page>
    );
  if (((id || from) && !existing.data) || !rates.data || !contacts.data || !accounts.ready)
    return (
      <Page title={title}>
        <p className="muted">Loading…</p>
      </Page>
    );
  return (
    <Page title={title}>
      <Editor
        kind={kind}
        id={id}
        doc={existing.data}
        copied={!id && !!from}
        rates={rates.data}
        contacts={contacts.data}
        accounts={BUYING.includes(kind) ? accounts.spend : accounts.income}
      />
    </Page>
  );
}

const CURRENCIES = ['KES', 'USD', 'EUR', 'GBP', 'UGX', 'TZS', 'RWF', 'ZAR', 'AED', 'CNY', 'INR'];
/** The last rate typed for a currency, as a starting point. */
const lastRate = (c?: string) => {
  try {
    return (c && localStorage.getItem(`rate-${c}`)) || '';
  } catch {
    return '';
  }
};
const keepRate = (c: string, r: string) => {
  try {
    localStorage.setItem(`rate-${c}`, r);
  } catch {
    /* private mode */
  }
};

function Editor({
  kind,
  id,
  doc,
  copied,
  rates,
  contacts,
  accounts,
}: {
  kind: Kind;
  id?: string;
  doc?: any;
  copied: boolean;
  rates: Rate[];
  contacts: { id: string; name: string }[];
  accounts: [string, string][];
}) {
  const t = T[kind],
    nav = useNavigate(),
    [params] = useSearchParams(),
    org = useOrg(),
    currencies = useHas('currencies');
  const old = copied ? undefined : doc;
  const [contactId, setContact] = useState<string>(doc?.contact_id ?? params.get('contact') ?? '');
  const [issue, setIssue] = useState<string>(old?.issue_date ?? today()),
    [due, setDue] = useState<string>(old?.due_date ?? addDays(today(), 30));
  const [reference, setRef] = useState<string>(copied ? '' : (old?.reference ?? '')),
    [notes, setNotes] = useState<string>(old?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => (doc ? doc.lines.map(editLine) : [blankLine(accounts, rates)]));
  const [projectId, setProject] = useState<string>(doc?.project_id ?? ''),
    [branch, setBranch] = useState<string>(doc?.location_id ?? ''),
    [currency, setCurrency] = useState<string>(doc?.currency ?? org.currency),
    [fxRate, setFx] = useState<string>(doc && doc.currency !== org.currency ? trim(doc.fx_rate) : lastRate(doc?.currency));
  const foreign = currency !== org.currency,
    [etimsNo, setEtims] = useState<string>(old?.etims_no ?? '');
  const sourceId = copied ? doc.id : (old?.source_id ?? null);

  // If posting fails after the draft was saved, trying again reuses that draft instead of making another.
  const [savedId, setSavedId] = useState(id);
  const save = useSend(
    async (post: boolean) => {
      const body = {
        kind,
        sourceId,
        contactId,
        issueDate: issue,
        dueDate: CREDITS.includes(kind) ? issue : due,
        reference,
        notes,
        etimsNo: kind === 'bill' || kind === 'supplier_credit' ? etimsNo : null,
        projectId: projectId || null,
        locationId: branch || null,
        currency,
        fxRate: foreign ? fxRate.trim() : null,
        lines: sendLines(lines),
      };
      if (foreign) keepRate(currency, fxRate.trim());
      const r = await api(savedId ? 'PUT' : 'POST', savedId ? `/documents/${savedId}` : '/documents', body);
      setSavedId(r.id);
      if (post) await api('POST', `/documents/${r.id}/post`);
      return r;
    },
    (r) => nav(`${PATH[kind]}/${r.id}`, { replace: true }),
  );
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    save.mutate((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'post');
  };

  if (!contacts.length)
    return (
      <Empty>
        Add a {t.contacts} first, then come back to create the {t.one}. <Link to={`/${t.contacts}s?new=1`}>Add a {t.contacts}</Link>
      </Empty>
    );
  return (
    <form onSubmit={submit} className="editor">
      {copied && <p className="muted">Copied from {doc.number}. Keep only what you are giving credit for.</p>}
      <div className="grid4">
        <Select
          label={t.contact}
          value={contactId}
          set={setContact}
          options={contacts.filter((c) => !sourceId || c.id === doc.contact_id).map((c) => [c.id, c.name])}
          placeholder={sourceId ? undefined : 'Choose…'}
        />
        <Text label="Date" type="date" value={issue} set={setIssue} required />
        {!CREDITS.includes(kind) && (
          <Text
            label={kind === 'invoice' || kind === 'bill' ? 'Due date' : t.due}
            type="date"
            value={due}
            set={setDue}
            required
            min={issue}
          />
        )}
        <Text
          label={kind === 'bill' ? "Supplier's invoice number" : kind === 'supplier_credit' ? 'Their credit note number' : 'Reference'}
          value={reference}
          set={setRef}
        />
        {(kind === 'bill' || kind === 'supplier_credit') && (
          <Text
            label={kind === 'bill' ? 'eTIMS invoice number' : 'eTIMS credit note number'}
            value={etimsNo}
            set={setEtims}
            maxLength={60}
            hint="You can add it later."
          />
        )}
        <ProjectSelect value={projectId} set={setProject} />
        <BranchSelect value={branch} set={setBranch} />
        {!copied && (currencies || foreign) && (
          <Select
            label="Currency"
            value={currency}
            set={(c) => {
              setCurrency(c);
              setFx(lastRate(c));
            }}
            options={[...new Set([org.currency, currency, ...CURRENCIES])].map((c) => [c, c])}
          />
        )}
        {foreign && !copied && (
          <Text
            label={`One ${currency} in ${org.currency}`}
            value={fxRate}
            set={setFx}
            required
            inputMode="decimal"
            pattern="\s*\d+(\.\d{1,6})?\s*"
            title="A rate like 129.25"
            hint="The rate on the date above."
          />
        )}
      </div>
      <Lines lines={lines} setLines={setLines} accounts={accounts} rates={rates} currency={currency} buying={BUYING.includes(kind)}>
        <Field label={kind === 'bill' || kind === 'supplier_credit' ? 'Notes' : `Note to ${t.contacts}`}>
          {(fid) => <textarea id={fid} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />}
        </Field>
      </Lines>
      <Problem error={save.error} />
      <div className="form-actions">
        <button name="do" value="draft" disabled={save.isPending}>
          Save draft
        </button>
        <button className="primary" name="do" value="post" disabled={save.isPending}>
          {say(`Save and ${t.post.toLowerCase()}`)}
        </button>
      </div>
      <p className="muted">{say(t.saved)}</p>
    </form>
  );
}
