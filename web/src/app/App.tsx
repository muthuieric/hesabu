import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { Load, Problem } from '../components/ui';
import { api, ApiError, queryClient, setOrg, useGet, useSend } from '../lib/api';
import { Forgot, Join, Reset, SignIn, useOptions } from '../pages/home/SignIn';
import { MfaSetup } from '../pages/settings/TwoStep';
import { kept } from '../pages/till/offline';
import { NewBusiness } from './NewBusiness';
import { Shell } from './Shell';
import { Invitation, Me, signOut } from './session';
const Landing = lazy(() => import('../pages/home/Landing')),
  Terms = lazy(async () => ({ default: (await import('../pages/home/Legal')).Terms })),
  Privacy = lazy(async () => ({ default: (await import('../pages/home/Legal')).Privacy })),
  Features = lazy(async () => ({ default: (await import('../pages/home/Public')).Features })),
  Questions = lazy(async () => ({ default: (await import('../pages/home/Public')).Questions })),
  About = lazy(async () => ({ default: (await import('../pages/home/Public')).About })),
  Contact = lazy(async () => ({ default: (await import('../pages/home/Public')).Contact })),
  RequestAccess = lazy(async () => ({ default: (await import('../pages/home/Public')).RequestAccess })),
  OfflineTill = lazy(async () => ({ default: (await import('../pages/till/Till')).OfflineTill }));
const Shared = lazy(() => import('../pages/home/Shared')),
  Account = lazy(() => import('../pages/home/Account'));
/** Pages anyone can open, signed in or not. */
const OPEN: Record<string, ReturnType<typeof lazy>> = {
  '/terms': Terms,
  '/privacy': Privacy,
  '/features': Features,
  '/questions': Questions,
  '/about': About,
  '/contact': Contact,
  '/view': Shared,
  '/account': Account,
};
/** An open server makes the account at once. Any other takes a request, which the person who runs it approves or declines. */
function SignUp() {
  const o = useOptions();
  return !o ? null : o.openSignUp ? (
    <SignIn key="up" isNew />
  ) : (
    <Suspense fallback={null}>
      <RequestAccess />
    </Suspense>
  );
}
const remember = {
  get: () => {
    try {
      return localStorage.getItem('org');
    } catch {
      return null;
    }
  },
  set: (v: string) => {
    try {
      localStorage.setItem('org', v);
    } catch {
      /* private mode */
    }
  },
};
/** Decides what to show: the public pages, an invitation, setting up, or the app itself. */
export function App() {
  const me = useGet<Me>('/auth/me');
  const [chosen, setChosen] = useState(remember.get());
  const [adding, setAdding] = useState(false),
    [settingUp, setSettingUp] = useState(false),
    nav = useNavigate();
  const { pathname } = useLocation(),
    out = me.error instanceof ApiError && me.error.status === 401,
    wasOut = useRef(false);
  // While this is asked again, someone who is signed out stays on the same page, so a half-finished sign-in is not lost.
  if (out || me.data) wasOut.current = out;
  const visitor = out || (me.data === undefined && wasOut.current);
  useEffect(() => {
    if (me.data && !visitor && ['/sign-in', '/sign-up', '/forgot'].includes(pathname)) nav('/', { replace: true });
  }, [me.data, visitor, pathname]);
  if (pathname === '/reset') return <Reset />;
  const Open = OPEN[pathname];
  if (Open)
    return (
      <Suspense fallback={null}>
        <Open />
      </Suspense>
    );
  // The app was opened with no internet, on a device that has an open till. Everything else needs the server.
  if (me.error instanceof ApiError && me.error.status === 0 && kept())
    return (
      <Suspense fallback={null}>
        <OfflineTill />
      </Suspense>
    );
  const choose = (id: string, to = '/') => {
    remember.set(id);
    setOrg(id);
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== '/auth/me' });
    setChosen(id);
    setAdding(false);
    nav(to);
  }; // The open page may belong to the other business, so start at Home unless told otherwise.
  if (pathname === '/invite')
    return (
      <Join
        me={me.data?.user}
        visitor={visitor}
        done={async (id) => {
          await queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
          if (id) choose(id);
          else {
            if (me.data && !visitor) setAdding(true);
            nav('/');
          }
        }}
      />
    );
  if (visitor)
    return (
      <Routes>
        <Route
          path="/"
          element={
            <Suspense fallback={null}>
              <Landing />
            </Suspense>
          }
        />
        <Route path="/sign-in" element={<SignIn key="in" />} />
        <Route path="/sign-up" element={<SignUp />} />
        <Route path="/forgot" element={<Forgot />} />
        <Route path="*" element={<SignIn note="Sign in to open this page." />} />
      </Routes>
    );
  return (
    <Load q={me}>
      {(d) => {
        const found = d.orgs.find((o) => o.id === chosen) ?? d.orgs[0];
        const looksAfter = d.orgs.filter((o) => o.can.accounting !== 'none' || o.can.reports !== 'none').length > 1;
        const org = found && { ...found, looksAfter, canEmail: d.canEmail, operator: d.user.operator, mayCreate: d.user.mayCreate };
        if (!org && !d.user.mayCreate)
          return (
            <main className="gate">
              <div className="kikoy" aria-hidden />
              <div className="gate-box">
                <Logo />
                <h1>No business yet</h1>
                <p>
                  You are signed in as {d.user.email}, but you are not in a business yet.{' '}
                  {d.invitations.length ? 'You have been invited:' : 'Ask its owner to add you.'}
                </p>
                <Invited list={d.invitations} choose={choose} />
                <p className="gate-links">
                  <button className="link" onClick={signOut}>
                    Sign out
                  </button>
                </p>
              </div>
            </main>
          );
        if (!org || adding) return <NewBusiness choose={choose} cancel={org ? () => setAdding(false) : undefined} />;
        setOrg(org.id);
        if ((org.require_mfa && !d.user.mfa) || settingUp)
          return (
            <main className="gate">
              <div className="kikoy" aria-hidden />
              <div className="gate-box">
                <Logo />
                <h1>Two-step sign-in</h1>
                {!d.user.mfa && <p>{org.name} asks everyone to use it.</p>}
                <div onSubmit={() => setSettingUp(true)}>
                  <MfaSetup done={() => setSettingUp(false)} />
                </div>
                {!d.user.mfa && (
                  <p className="gate-links">
                    {d.orgs
                      .filter((o) => o.id !== org.id)
                      .map((o) => (
                        <button
                          key={o.id}
                          className="link"
                          onClick={() => {
                            setSettingUp(false);
                            choose(o.id);
                          }}
                        >
                          Open {o.name}
                        </button>
                      ))}
                    <button className="link" onClick={signOut}>
                      Sign out
                    </button>
                  </p>
                )}
              </div>
            </main>
          );
        return <Shell me={d} org={org} choose={choose} add={() => setAdding(true)} />;
      }}
    </Load>
  );
}

function Invited({ list, choose }: { list: Invitation[]; choose: (id: string) => void }) {
  const join = useSend(
    (id: string) => api<{ orgId: string }>('POST', `/auth/invitations/${id}/accept`),
    async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
      choose(r.orgId);
    },
  );
  return (
    <>
      {list.map((i) => (
        <button key={i.id} className="primary wide" disabled={join.isPending} onClick={() => join.mutate(i.id)}>
          Join {i.business}
        </button>
      ))}
      <Problem error={join.error} />
    </>
  );
}
