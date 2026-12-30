import { useState } from 'react';
import { Badge, Load, PasswordDialog, Problem, Select, Text, useOrg } from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { api, trim, useGet, useSend } from '../../lib/api';
import { InviteLink, Sent, Waiting } from './Invites';
import { AREAS, Roles } from './Roles';
export function People({ me }: { me: { id: string; mfa: boolean } }) {
  const org = useOrg(),
    owner = org.role === 'owner',
    members = useGet<any[]>('/orgs/current/members'),
    roles = useGet<Roles>(owner ? '/roles' : null);
  const [email, setEmail] = useState(''),
    [role, setRole] = useState('sales'),
    [password, setPassword] = useState(''),
    [raise, setRaise] = useState<{ name: string; email: string } | null>(null),
    [relax, setRelax] = useState(false);
  const send = (e: string, r: string, password?: string) =>
    api('POST', '/orgs/current/members', { email: e, password, ...(r.includes('-') ? { role: 'custom', roleId: r } : { role: r }) });
  const add = useSend(
      async () => ({ sent: (await send(email, role, role === 'owner' ? password : undefined)) as Sent, email }),
      () => {
        setEmail('');
        setPassword('');
      },
    ),
    change = useSend((v: { email: string; role: string }) => send(v.email, v.role));
  const approver = useSend((v: { id: string; on: boolean }) => api('PUT', `/approvals/people/${v.id}`, { canApprove: v.on }));
  const remove = useSend((id: string) => api('DELETE', `/orgs/current/members/${id}`)),
    force = useSend((on: boolean) => api('PUT', '/orgs/current/require-mfa', { on }));
  const options: [string, string][] = [...(roles.data?.ready ?? []), ...(roles.data?.own ?? [])].map((r) => [r.id, r.name]),
    chosen = [...(roles.data?.ready ?? []), ...(roles.data?.own ?? [])].find((r) => r.id === role);
  return (
    <>
      <section>
        <Load q={members}>
          {(all) => (
            <Rows
              rows={all}
              find="Name or email"
              words={(m) => [m.name, m.email]}
              columns={{ name: (m) => m.name, role: (m) => m.role_name ?? m.role }}
              sort=""
            >
              {(rows, list) => (
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <Th list={list} k="name">
                          Person
                        </Th>
                        <Th list={list} k="role">
                          Role
                        </Th>
                        <th>Two-step sign-in</th>
                        {org.approval_limit !== null && <th>May approve</th>}
                        <th>
                          <span className="sr">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((m) => (
                        <tr key={m.id}>
                          <td>
                            {m.name}
                            <small>{m.email}</small>
                          </td>
                          <td>
                            {owner && m.id !== me.id && options.length > 0 ? (
                              <select
                                aria-label={`Role of ${m.name}`}
                                value={m.role_id ?? m.role}
                                disabled={change.isPending}
                                onChange={(e) =>
                                  e.target.value === 'owner' ? setRaise(m) : change.mutate({ email: m.email, role: e.target.value })
                                }
                              >
                                {options.map(([v, l]) => (
                                  <option key={v} value={v}>
                                    {l}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              (m.role_name ?? `${m.role[0].toUpperCase()}${m.role.slice(1)}`)
                            )}
                          </td>
                          <td>
                            <Badge s={m.mfa_on ? ['On', 'good'] : ['Off', org.require_mfa ? 'bad' : 'plain']} />
                          </td>
                          {org.approval_limit !== null && (
                            <td>
                              {m.role === 'owner' ? (
                                'Always'
                              ) : (
                                <input
                                  type="checkbox"
                                  aria-label={`${m.name} may approve`}
                                  checked={m.can_approve}
                                  disabled={!owner || approver.isPending}
                                  onChange={(e) => approver.mutate({ id: m.id, on: e.target.checked })}
                                />
                              )}
                            </td>
                          )}
                          <td className="r">
                            {owner && m.id !== me.id && (
                              <button
                                className="quiet"
                                onClick={() => window.confirm(`Remove ${m.name} from ${org.name}?`) && remove.mutate(m.id)}
                              >
                                Remove
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Rows>
          )}
        </Load>
        <Problem error={change.error ?? remove.error ?? approver.error} />
      </section>
      {owner && (
        <section>
          <h2>Add a person</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate(undefined);
            }}
          >
            <div className="grid2">
              <Text label="Email" type="email" value={email} set={setEmail} required hint="They get a link, and join once they accept." />
              <Select label="Role" value={role} set={setRole} options={options} />
            </div>
            {chosen && <p className="muted">{chosen.about ?? summary(chosen.can)}</p>}
            {role === 'owner' && (
              <Text
                label="Your password"
                type="password"
                autoComplete="current-password"
                value={password}
                set={setPassword}
                required
                hint="An owner can do everything, including removing you."
              />
            )}
            <Problem error={add.error} />
            <button disabled={add.isPending}>Add person</button>
          </form>
          {add.data && <InviteLink sent={add.data.sent} email={add.data.email} to={`${org.name} on Hesabu`} />}
        </section>
      )}
      {owner && <Waiting path="/orgs/current/invites" />}
      {owner && <ApprovalLimit now={org.approval_limit} />}
      {owner && (
        <section>
          <h2>Two-step sign-in for everyone</h2>
          <p>
            {org.require_mfa
              ? 'Everyone needs it to open this business.'
              : 'Ask everyone for a code from their phone as well as a password. People without it cannot open this business until they turn it on.'}
          </p>
          <Problem error={force.error} />
          <button disabled={force.isPending} onClick={() => (org.require_mfa ? setRelax(true) : force.mutate(true))}>
            {org.require_mfa ? 'Stop requiring it' : 'Require it'}
          </button>
        </section>
      )}
      {raise && (
        <PasswordDialog
          title={`Make ${raise.name} an owner?`}
          explain="An owner can do everything, including removing you."
          button="Make owner"
          send={(p) => send(raise.email, 'owner', p)}
          onClose={() => setRaise(null)}
        />
      )}
      {relax && (
        <PasswordDialog
          title="Stop requiring two-step sign-in?"
          explain="People could then open this business with a password alone."
          button="Stop requiring it"
          send={(password) => api('PUT', '/orgs/current/require-mfa', { on: false, password })}
          onClose={() => setRelax(false)}
        />
      )}
    </>
  );
}
/** One person enters, another agrees. */
function ApprovalLimit({ now }: { now: string | null }) {
  const [limit, setLimit] = useState(now ? trim(now) : ''),
    save = useSend((v: string | null) => api('PUT', '/approvals/limit', { limit: v }));
  return (
    <section>
      <h2>Approvals</h2>
      <p>
        {now === null
          ? 'Ask for a second person before large amounts leave the business.'
          : 'Payments, expenses, payroll and loans of this amount or more wait until an owner, or someone you ticked above, agrees. Nobody can approve their own.'}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(limit.trim());
        }}
      >
        <Text
          label="From this amount"
          value={limit}
          set={setLimit}
          required
          inputMode="decimal"
          pattern="\s*\d+(\.\d{1,2})?\s*"
          title="An amount like 20000, without commas"
        />
        <Problem error={save.error} />
        <div className="form-actions">
          {now !== null && (
            <button type="button" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Turn off
            </button>
          )}
          <button disabled={save.isPending}>{now === null ? 'Turn on' : 'Save limit'}</button>
        </div>
      </form>
    </section>
  );
}
const summary = (can: Record<string, string>) => {
  const names = (l: string) => AREAS.filter(([a]) => can[a] === l).map((a) => a[1].toLowerCase()),
    edit = names('edit'),
    view = names('view');
  return [edit.length && `Can change ${edit.join(', ')}.`, view.length && `Can view ${view.join(', ')}.`].filter(Boolean).join(' ');
};
