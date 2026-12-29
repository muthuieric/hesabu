import { useState } from 'react';
import { Load, Problem, Text } from '../../components/ui';
import { api, date, useGet, useSend } from '../../lib/api';
import { PASSWORD } from '../home/SignIn';
import { TwoStep } from './TwoStep';
export function YourAccount({ user }: { user: { name: string; email: string; mfa: boolean } }) {
  const [current, setCurrent] = useState(''),
    [password, setPassword] = useState('');
  const save = useSend(
      () => api('POST', '/auth/password', { current, password }),
      () => {
        setCurrent('');
        setPassword('');
      },
    ),
    devices = useGet<{ device: string; created_at: string; last_seen: string; here: boolean }[]>('/auth/devices'),
    others = useSend(() => api('POST', '/auth/sign-out-others'));
  return (
    <>
      <section>
        <p>
          {user.name}
          <small>{user.email}</small>
        </p>
        <h2>Change your password</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Text label="Current password" type="password" value={current} set={setCurrent} required autoComplete="current-password" />
          <Text label="New password" value={password} set={setPassword} {...PASSWORD} />
          <Problem error={save.error} />
          <div className="form-actions">
            {save.isSuccess && <span role="status">Password changed. Other devices were signed out.</span>}
            <button className="primary" disabled={save.isPending}>
              Change password
            </button>
          </div>
        </form>
      </section>
      <TwoStep on={user.mfa} />
      <section>
        <h2>Where you are signed in</h2>
        <Load q={devices}>
          {(l) => (
            <ul className="log">
              {l.map((d, i) => (
                <li key={i}>
                  {d.device}
                  {d.here ? ', this one' : ''}
                  <small>
                    Signed in {date(d.created_at)}, last used{' '}
                    {new Date(d.last_seen).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </Load>
        <p className="muted">
          See one you do not know? Sign out the others, then change your password. A device signs itself out after 5 days without use.
        </p>
        <Problem error={others.error} />
        <div className="form-actions">
          {others.isSuccess && (
            <span role="status">
              {(others.data as any).ended ? 'Signed out everywhere else.' : 'You were not signed in anywhere else.'}
            </span>
          )}
          <button disabled={others.isPending} onClick={() => others.mutate(undefined)}>
            Sign out other devices
          </button>
        </div>
      </section>
    </>
  );
}
