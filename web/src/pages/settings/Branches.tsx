import { useState } from 'react';
import { Badge, Load, Problem, Text } from '../../components/ui';
import { api, useGet, useSend } from '../../lib/api';

export function Branches({ owner }: { owner: boolean }) {
  const q = useGet<any[]>('/locations'),
    [f, setF] = useState<{ id?: string; name: string; address: string; isActive: boolean } | null>(null);
  const save = useSend(
    () =>
      api(f!.id ? 'PUT' : 'POST', `/locations${f!.id ? `/${f!.id}` : ''}`, { name: f!.name, address: f!.address, isActive: f!.isActive }),
    () => setF(null),
  );
  return (
    <section>
      <p>
        Follow stock, sales and profit for each shop or store. Anything without a branch belongs to the main store, which is always there.
      </p>
      <Load q={q}>
        {(rows) =>
          rows.length > 0 && (
            <ul className="log">
              {rows.map((b) => (
                <li key={b.id} className="split">
                  <span>
                    {b.name} {!b.is_active && <Badge s={['Closed', 'plain']} />}
                    {b.address && <small>{b.address}</small>}
                  </span>
                  {owner && (
                    <button
                      className="quiet"
                      onClick={() => setF({ id: b.id, name: b.name, address: b.address ?? '', isActive: b.is_active })}
                    >
                      Edit
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Load>
      {owner && !f && <button onClick={() => setF({ name: '', address: '', isActive: true })}>Add a branch</button>}
      {f && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <h2>{f.id ? 'Edit branch' : 'New branch'}</h2>
          <div className="grid2">
            <Text label="Name" value={f.name} set={(name) => setF({ ...f, name })} required />
            <Text label="Address" value={f.address} set={(address) => setF({ ...f, address })} />
          </div>
          {f.id && (
            <label className="check">
              <input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Open
            </label>
          )}
          <Problem error={save.error} />
          <div className="form-actions">
            <button type="button" onClick={() => setF(null)}>
              Cancel
            </button>
            <button className="primary" disabled={save.isPending}>
              Save branch
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
