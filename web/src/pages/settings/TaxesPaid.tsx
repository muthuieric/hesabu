import { useState } from 'react';
import { Problem, Select, useOrg } from '../../components/ui';
import { api, useSend } from '../../lib/api';
export function TaxesPaid() {
  const org = useOrg(),
    owner = org.role === 'owner',
    [sales, setSales] = useState(org.taxes.includes('vat') ? 'vat' : org.taxes.includes('tot') ? 'tot' : ''),
    [inst, setInst] = useState(org.taxes.includes('instalment'));
  const save = useSend(() => api('PUT', '/orgs/current/taxes', { taxes: [sales, inst && 'instalment'].filter(Boolean) }));
  return (
    <section>
      <h2>Taxes this business pays</h2>
      <p className="muted">This decides which dates you are reminded of. PAYE, NSSF and SHIF appear when you have employees.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <fieldset disabled={!owner}>
          <Select
            label="Tax on sales"
            value={sales}
            set={setSales}
            required={false}
            options={[
              ['vat', 'VAT (registered for VAT)'],
              ['tot', 'Turnover tax (sales from 1 to 25 million a year, not registered for VAT)'],
              ['', 'Neither'],
            ]}
          />
          <label className="check">
            <input type="checkbox" checked={inst} onChange={(e) => setInst(e.target.checked)} /> Pays income tax in instalments
          </label>
        </fieldset>
        <Problem error={save.error} />
        {owner && (
          <div className="form-actions">
            {save.isSuccess && <span role="status">Changes saved</span>}
            <button className="primary" disabled={save.isPending}>
              Save changes
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
