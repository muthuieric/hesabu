import { useState } from 'react';
import { Problem, Text, useOrg } from '../../components/ui';
import { saveBlob, today, useSend } from '../../lib/api';
/** Everything in one file, for the owner's own safe keeping. */
export function YourData() {
  const org = useOrg(),
    [password, setPassword] = useState('');
  const get = useSend(
    async () => {
      const r = await fetch('/api/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-org-id': org.id },
        body: JSON.stringify({ password }),
      }).catch(() => {
        throw new Error('Cannot reach the server. Check your connection and try again.');
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'The download failed.');
      saveBlob(await r.blob(), `hesabu-${today()}.zip`);
    },
    () => setPassword(''),
  );
  return (
    <section>
      <p>
        Download everything {org.name} has here: accounts, journal, invoices, bills, payments, customers, payroll and more. Each part opens
        in Excel or Google Sheets.
      </p>
      <p className="notice warn">The file holds salaries and customer details. Keep it somewhere private, not in a shared folder.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          get.mutate(undefined);
        }}
      >
        <Text label="Your password" type="password" value={password} set={setPassword} required autoComplete="current-password" />
        <Problem error={get.error} />
        <div className="form-actions">
          {get.isSuccess && <span role="status">Downloaded</span>}
          <button className="primary" disabled={get.isPending}>
            {get.isPending ? 'Preparing…' : 'Download everything'}
          </button>
        </div>
      </form>
      <p className="muted">
        Receipt photos are not included. Automatic backups are separate, and are looked after by whoever runs this site.
      </p>
    </section>
  );
}
