import { useState } from 'react';
import { Load, Problem, Text } from '../../components/ui';
import { api, date, useGet, useSend } from '../../lib/api';
import { AREAS } from './Roles';

const LEVELS: [string, string][] = [
  ['none', 'No access'],
  ['view', 'Can view'],
  ['edit', 'Can change'],
];
/** Lets a website, a shop system or a spreadsheet use the books, without anyone's password. */
export function Keys() {
  const q = useGet<any[]>('/keys'),
    [name, setName] = useState(''),
    [ends, setEnds] = useState(''),
    [password, setPassword] = useState(''),
    [can, setCan] = useState<Record<string, string>>({}),
    [copied, setCopied] = useState(false);
  const add = useSend(
      () => api<{ key: string }>('POST', '/keys', { name, can, expiresOn: ends || null, password }),
      () => {
        setName('');
        setCan({});
        setEnds('');
        setPassword('');
        setCopied(false);
      },
    ),
    drop = useSend((id: string) => api('DELETE', `/keys/${id}`));
  return (
    <>
      <section>
        <p>
          A key lets other software read or add to this business, such as a website that makes invoices. It never reaches settings, people
          or connections, and it stops working if the owner who made it leaves. The file docs/api.md explains how to use one.
        </p>
        <Problem error={drop.error} />
        <Load q={q}>
          {(rows) =>
            rows.length === 0 ? (
              <p className="muted">There are no keys.</p>
            ) : (
              <ul className="log">
                {rows.map((k) => (
                  <li key={k.id} className="split">
                    <span>
                      {k.name} <code>{k.hint}</code>
                      <small>
                        {AREAS.filter(([a]) => k.can[a] !== 'none')
                          .map(([a, n]) => `${n}: ${k.can[a] === 'edit' ? 'change' : 'view'}`)
                          .join(', ')}
                        . {k.last_used ? `Last used ${date(k.last_used)}` : 'Never used'}
                        {k.expires_on && `. Ends ${date(k.expires_on)}`}
                      </small>
                    </span>
                    <button
                      className="quiet"
                      onClick={() => window.confirm(`Remove ${k.name}? Whatever uses it stops working at once.`) && drop.mutate(k.id)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )
          }
        </Load>
      </section>
      <section>
        <h2>New key</h2>
        {add.data && (
          <div className="invite-link" role="status">
            <p>
              <b>Copy this key now.</b> You will not see it again. Whoever has it can do what it allows, so never put it in an email, a chat
              or a web page.
            </p>
            <input readOnly aria-label="The new key" value={add.data.key} onFocus={(e) => e.target.select()} />
            <p className="calls">
              <button type="button" onClick={() => void navigator.clipboard?.writeText(add.data!.key).then(() => setCopied(true))}>
                {copied ? 'Copied' : 'Copy key'}
              </button>
            </p>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(undefined);
          }}
        >
          <div className="grid2">
            <Text label="What it is for" value={name} set={setName} required hint="Such as: Shop website" />
            <Text label="Ends on" type="date" value={ends} set={setEnds} hint="Leave empty to keep it until you remove it." />
          </div>
          <div className="grid4">
            {AREAS.map(([a, n]) => (
              <div className="field" key={a}>
                <label htmlFor={`key-${a}`}>{n}</label>
                <select id={`key-${a}`} value={can[a] ?? 'none'} onChange={(e) => setCan({ ...can, [a]: e.target.value })}>
                  {LEVELS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          <Text
            label="Your password"
            type="password"
            autoComplete="current-password"
            value={password}
            set={setPassword}
            required
            hint="Asked again, because a key opens your books to other software."
          />
          <Problem error={add.error} />
          <div className="form-actions">
            <button className="primary" disabled={add.isPending}>
              Make key
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
