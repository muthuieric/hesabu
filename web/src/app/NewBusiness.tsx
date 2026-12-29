import { useState } from 'react';
import { Problem, Text, PIN } from '../components/ui';
import { api, queryClient, useSend } from '../lib/api';
import { FeaturePicker } from '../pages/settings/FeaturePicker';
/** Setting up a business, in one short form. */
export function NewBusiness({ choose, cancel }: { choose: (id: string) => void; cancel?: () => void }) {
  const [name, setName] = useState(''),
    [pin, setPin] = useState(''),
    [month, setMonth] = useState('1'),
    [features, setFeatures] = useState<string[]>([]);
  const send = useSend(
    () => api('POST', '/orgs', { name, taxPin: pin, fiscalStartMonth: Number(month), features }),
    async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
      choose(r.id);
    },
  );
  return (
    <main className="gate">
      <div className="kikoy" aria-hidden />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate(undefined);
        }}
      >
        <p className="wordmark">Hesabu</p>
        <h1>Set up a business</h1>
        <p className="muted">You get a ready-made list of accounts and VAT rates, and the menus stay short until you ask for more.</p>
        <Text label="Business name" value={name} set={setName} required />
        <Text label="KRA PIN (optional)" value={pin} set={setPin} {...PIN} />
        <div className="field">
          <label htmlFor="fy">Financial year starts in</label>
          <select id="fy" value={month} onChange={(e) => setMonth(e.target.value)}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i} value={i + 1}>
                {new Date(2026, i, 1).toLocaleDateString('en-GB', { month: 'long' })}
              </option>
            ))}
          </select>
        </div>
        <details>
          <summary>Do you need more than invoices, bills and banking?</summary>
          <FeaturePicker value={features} set={setFeatures} />
        </details>
        <Problem error={send.error} />
        <button className="primary wide" disabled={send.isPending}>
          Create business
        </button>
        {cancel && (
          <button type="button" className="link" onClick={cancel}>
            Cancel
          </button>
        )}
      </form>
    </main>
  );
}
