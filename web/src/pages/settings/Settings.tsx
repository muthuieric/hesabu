import { useState } from 'react';
import { Filters, NoMatch, useList } from '../../components/list';
import { Field, Load, Page, Pager, Problem, Text, useCanEdit, useOrg, PIN, PHONE } from '../../components/ui';
import { api, trim, useGet, useSend } from '../../lib/api';
import { Branches } from './Branches';
import { FeaturePicker } from './FeaturePicker';
import { InviteBusiness } from './Invites';
import { Requests } from './Requests';
import { Keys } from './Keys';
import { LogoForm } from './LogoForm';
import { People } from './People';
import { Support } from './Support';
import { PlansAdmin, Subscription } from './Plans';
import { RemindersForm } from './RemindersForm';
import { RolesPage } from './Roles';
import { TaxesPaid } from './TaxesPaid';
import { YourAccount } from './YourAccount';
import { YourData } from './YourData';

export function Settings({
  me,
  tab,
  canLogo = false,
}: {
  canLogo?: boolean;
  me: { id: string; name: string; email: string; mfa: boolean };
  tab:
    | 'account'
    | 'roles'
    | 'business'
    | 'features'
    | 'people'
    | 'vat'
    | 'activity'
    | 'invite'
    | 'requests'
    | 'data'
    | 'branches'
    | 'reminders'
    | 'keys'
    | 'plans'
    | 'subscription'
    | 'support';
}) {
  const org = useOrg(),
    owner = org.role === 'owner',
    edit = useCanEdit('accounting');
  const [name, setName] = useState(org.name),
    [pin, setPin] = useState(org.tax_pin ?? ''),
    [lock, setLock] = useState(org.lock_date ?? '');
  const [extra, setExtra] = useState({
    email: org.email ?? '',
    phone: org.phone ?? '',
    address: org.address ?? '',
    paymentDetails: org.payment_details ?? '',
  });
  const [rn, setRn] = useState(''),
    [rr, setRr] = useState('');
  const rates = useGet<any[]>('/tax-rates'),
    list = useList('at'),
    log = useGet(tab === 'activity' ? `/orgs/current/activity?${list.query.slice(1)}` : null, true);
  const save = useSend(() => api('PATCH', '/orgs/current', { name, taxPin: pin, lockDate: lock || null, ...extra }));
  const [features, setFeatures] = useState(org.features),
    keep = useSend(() => api('PUT', '/orgs/current/features', { features }));
  const rate = useSend(
    () => api('POST', '/tax-rates', { name: rn, rate: rr.trim() }),
    () => {
      setRn('');
      setRr('');
    },
  );
  return (
    <Page
      title={
        {
          business: 'Business details',
          features: 'What you use',
          people: 'People',
          roles: 'Roles',
          vat: 'Taxes',
          invite: 'Invite businesses',
          requests: 'Requests',
          data: 'Your data',
          activity: 'Activity',
          account: 'Your account',
          branches: 'Branches',
          reminders: 'Reminders',
          keys: 'Access for other software',
          plans: 'Plans',
          subscription: 'Subscription',
          support: 'Support',
        }[tab]
      }
    >
      <div className={`settings one${['people', 'roles', 'plans', 'subscription', 'keys', 'requests'].includes(tab) ? ' broad' : ''}`}>
        {tab === 'features' && (
          <section>
            <p>Untick what you do not need and it leaves the menus. Nothing is deleted, and you can bring it back at any time.</p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                keep.mutate(undefined);
              }}
            >
              <fieldset disabled={!owner}>
                <FeaturePicker value={features} set={setFeatures} />
              </fieldset>
              <Problem error={keep.error} />
              {owner && (
                <div className="form-actions">
                  {keep.isSuccess && <span role="status">Changes saved</span>}
                  <button className="primary" disabled={keep.isPending}>
                    Save changes
                  </button>
                </div>
              )}
            </form>
          </section>
        )}
        {tab === 'business' && <LogoForm canLogo={canLogo} />}
        {tab === 'business' && (
          <section>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate(undefined);
              }}
            >
              <fieldset disabled={!owner}>
                <Text label="Name" value={name} set={setName} required />
                <Text label="KRA PIN" value={pin} set={setPin} {...PIN} />
                <div className="grid2">
                  <Text
                    label="Email"
                    type="email"
                    value={extra.email}
                    set={(email) => setExtra({ ...extra, email })}
                    hint="Customers reply to this address."
                  />
                  <Text label="Phone" value={extra.phone} set={(phone) => setExtra({ ...extra, phone })} {...PHONE} />
                </div>
                <Text label="Address" value={extra.address} set={(address) => setExtra({ ...extra, address })} />
                <Field label="How customers pay you" hint="Printed on every invoice, such as your till or paybill number.">
                  {(i) => (
                    <textarea
                      id={i}
                      rows={3}
                      maxLength={500}
                      value={extra.paymentDetails}
                      onChange={(e) => setExtra({ ...extra, paymentDetails: e.target.value })}
                    />
                  )}
                </Field>
                <Text
                  label="Books closed up to"
                  type="date"
                  value={lock}
                  set={setLock}
                  hint="Nothing can be posted on or before this date. Set it after filing returns."
                />
              </fieldset>
              <Problem error={save.error} />
              {owner && (
                <div className="form-actions">
                  <button className="primary" disabled={save.isPending}>
                    Save changes
                  </button>
                  {save.isSuccess && <span role="status">Changes saved</span>}
                </div>
              )}
            </form>
          </section>
        )}
        {tab === 'people' && <People me={me} />}
        {tab === 'roles' && (owner ? <RolesPage /> : <p>Only the owner can change roles.</p>)}
        {tab === 'invite' && (org.operator ? <InviteBusiness /> : <p>Only the person who runs this server can invite businesses.</p>)}
        {tab === 'requests' && (org.operator ? <Requests /> : <p>Only the person who runs this server can see requests.</p>)}
        {tab === 'branches' && <Branches owner={owner} />}
        {tab === 'reminders' && (owner ? <RemindersForm /> : <p>Only the owner can change reminders.</p>)}
        {tab === 'keys' && (owner ? <Keys /> : <p>Only the owner can make keys.</p>)}
        {tab === 'subscription' && <Subscription />}
        {tab === 'support' && <Support me={me} />}
        {tab === 'plans' && (org.operator ? <PlansAdmin /> : <p>Only the person who runs this server can change plans.</p>)}
        {tab === 'data' && (owner ? <YourData /> : <p>Only the owner can download everything.</p>)}
        {tab === 'vat' && <TaxesPaid />}
        {tab === 'vat' && (
          <section>
            <h2>VAT rates</h2>
            <Load q={rates}>
              {(rows) => (
                <table>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id}>
                        <td>{r.name}</td>
                        <td className="r num">{trim(r.rate)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Load>
            {edit && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  rate.mutate(undefined);
                }}
              >
                <div className="grid2">
                  <Text label="Name" value={rn} set={setRn} required />
                  <Text label="Rate, %" value={rr} set={setRr} required inputMode="decimal" />
                </div>
                <button disabled={rate.isPending}>Add rate</button>
              </form>
            )}
            <Problem error={rate.error} />
          </section>
        )}
        {tab === 'activity' && (
          <section>
            <Filters list={list} find="Person, action or number" dates />
            <Load q={log}>
              {({ rows, ...pages }) =>
                rows.length === 0 ? (
                  <NoMatch list={list} />
                ) : (
                  <>
                    <ul className="log">
                      {rows.map((a: any) => (
                        <li key={a.id}>
                          {a.user} {a.action} {a.entity.replace('_', ' ')} {a.details?.number}
                          <small>{new Date(a.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</small>
                        </li>
                      ))}
                    </ul>
                    <Pager {...pages} size={list.size} set={list.turn} />
                  </>
                )
              }
            </Load>
          </section>
        )}
        {tab === 'account' && <YourAccount user={me} />}
      </div>
    </Page>
  );
}
