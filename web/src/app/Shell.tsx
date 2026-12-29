import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { AssistantContext, AssistantPanel, useAssistant } from '../components/Assistant';
import { Logo } from '../components/Logo';
import { Search } from '../components/Search';
import { findSection, Icon, newFor, Section, sectionsFor } from '../components/nav';
import { Dialog, Menu, OrgContext, Problem } from '../components/ui';
import { api, OrgInfo, queryClient, useGet, useSend } from '../lib/api';
import { language, setLanguage, t as say } from '../lib/i18n';
import { AppRoutes } from './AppRoutes';
import { Invitation, Me, signOut } from './session';
/** The frame around every page: the menu, search, the assistant and the business switcher. */
export function Shell({ me, org, choose, add }: { me: Me; org: OrgInfo; choose: (id: string) => void; add: () => void }) {
  const loc = useLocation(),
    sections = sectionsFor(org),
    here = findSection(sections, loc.pathname);
  const [sheet, setSheet] = useState(false),
    [finding, setFinding] = useState(false),
    chat = useAssistant('ask'),
    making = newFor(org),
    edit = making.length > 0;
  useEffect(() => {
    setSheet(false);
    setFinding(false);
    window.scrollTo(0, 0);
    // On a phone the tab someone is on may be past the edge.
    document.querySelector('.section-tabs .active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [loc.pathname, loc.search]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setFinding(true);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const switcher = (id: string) => (
    <>
      <label className="sr" htmlFor={id}>
        Business
      </label>
      <select id={id} value={org.id} onChange={(e) => (e.target.value === '+' ? add() : choose(e.target.value))}>
        {me.orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
        {org.mayCreate && <option value="+">Add a business…</option>}
      </select>
    </>
  );
  const link = (s: Section) => (
    <Link
      key={s.name}
      to={s.tabs[0].to}
      className={here?.section === s ? 'active' : ''}
      aria-current={here?.section === s ? 'page' : undefined}
    >
      <Icon name={s.icon} />
      {s.shown}
    </Link>
  );
  const create = making.map(([l, to]) => (
    <Link key={to} to={to}>
      {l}
    </Link>
  ));
  const main = sections.filter((s) => s.name !== 'Settings'),
    settings = sections.find((s) => s.name === 'Settings')!,
    bar = [...['Home', 'Sales', 'Purchases', 'Banking'], ...main.map((s) => s.name), 'Settings']
      .filter((n, i, a) => a.indexOf(n) === i)
      .flatMap((n) => sections.filter((s) => s.name === n));
  const who = (
    <div className="who">
      <Link to="/settings/account">{me.user.name}</Link>
      <button className="link" lang={language === 'en' ? 'sw' : 'en'} onClick={() => setLanguage(language === 'en' ? 'sw' : 'en')}>
        {language === 'en' ? 'Kiswahili' : 'English'}
      </button>
      <button className="link" onClick={signOut}>
        Sign out
      </button>
    </div>
  );
  const tab = here?.tab,
    onTab = tab && loc.pathname === tab.to,
    tabs = here?.section.tabs ?? [];
  return (
    <OrgContext.Provider value={org}>
      <AssistantContext.Provider value={chat}>
        <div className="shell">
          <aside>
            <div className="brand">
              <Logo />
              <button className="find-small" onClick={() => setFinding(true)}>
                <Icon name="search" />
                <span className="sr">Search</span>
              </button>
            </div>
            <div className="kikoy" aria-hidden />
            <div className="side">
              {org.logo && (
                <span className="org-logo">
                  <img src={org.logo} alt={`${org.name} logo`} />
                </span>
              )}
              {switcher('org')}
              {edit && (
                <Menu
                  label={
                    <>
                      <Icon name="plus" />
                      New
                    </>
                  }
                  className="new"
                >
                  {create}
                </Menu>
              )}
              <div className="finds">
                <button className="find" title="Ctrl K" onClick={() => setFinding(true)}>
                  <Icon name="search" />
                  Search
                </button>
                <button className="find" aria-label="Ask Hesabu" onClick={() => chat.show()}>
                  <Icon name="chat" />
                  Ask
                </button>
              </div>
              <nav aria-label="Main">{main.map(link)}</nav>
              <nav aria-label="Settings" className="foot">
                {link(settings)}
              </nav>
              {who}
            </div>
          </aside>
          <main key={org.id}>
            <Asked invitations={me.invitations} choose={choose} />
            <SentForApproval />
            <PayUp owner={org.role === 'owner'} />
            {onTab && tabs.length > 1 && here!.section.name !== 'Settings' && (
              <nav className="section-tabs" aria-label={here!.section.name}>
                {tabs.map((t) => (
                  <NavLink key={t.to} to={t.to} end>
                    {t.shown}
                  </NavLink>
                ))}
              </nav>
            )}
            {here?.section.name === 'Settings' && loc.pathname !== '/settings' && (
              <p className="back">
                <Link to="/settings">Back to settings</Link>
              </p>
            )}
            {tab && here?.section.name !== 'Settings' && (!onTab || (tab.to === '/reports' && loc.search)) && (
              <p className="back">
                <Link to={tab.to}>Back to {tab.back ?? tab.name.toLowerCase()}</Link>
              </p>
            )}
            <AppRoutes me={me} />
          </main>
          <nav className="bar" aria-label="Main, on phones">
            {bar.slice(0, 2).map(link)}
            {edit ? (
              <Menu
                label={
                  <>
                    <Icon name="plus" />
                    <span className="sr">New</span>
                  </>
                }
                className="new"
              >
                {create}
              </Menu>
            ) : (
              bar[3] && link(bar[3])
            )}
            {bar[2] && link(bar[2])}
            <button aria-expanded={sheet} onClick={() => setSheet(true)}>
              <Icon name="more" />
              More
            </button>
          </nav>
          {sheet && (
            <Dialog title="Menu" onClose={() => setSheet(false)}>
              <div className="sheet">
                {switcher('org-phone')}
                <button
                  onClick={() => {
                    setSheet(false);
                    chat.show();
                  }}
                >
                  Ask Hesabu
                </button>
                <nav aria-label="All sections">
                  {sections.map((s) => (
                    <div key={s.name}>
                      {link(s)}
                      {s.tabs.length > 1 && s.name !== 'Settings' && (
                        <p>
                          {s.tabs.map((t) => (
                            <Link key={t.to} to={t.to}>
                              {t.shown}
                            </Link>
                          ))}
                        </p>
                      )}
                    </div>
                  ))}
                </nav>
                {who}
              </div>
            </Dialog>
          )}
          <AssistantPanel chat={chat} />
          <Told />
          {finding && <Search sections={sections} create={making} onClose={() => setFinding(false)} />}
        </div>
      </AssistantContext.Provider>
    </OrgContext.Provider>
  );
}

/** Says that something was done, for a few seconds. */
function Told() {
  const [said, setSaid] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => setSaid({ text: (e as CustomEvent<string>).detail, n: ++n });
    window.addEventListener('hesabu:tell', on);
    return () => window.removeEventListener('hesabu:tell', on);
  }, []);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 4000);
    return () => clearTimeout(t);
  }, [said]);
  return (
    <div className="told" role="status">
      {said && (
        <p key={said.n}>
          <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M4.500 10.500 8.500 14.500 15.500 6" />
          </svg>
          {say(said.text)}
        </p>
      )}
    </div>
  );
}
/** Shown after something above the limit was sent for approval instead of done. */
function SentForApproval() {
  const [on, setOn] = useState(false),
    { pathname } = useLocation();
  useEffect(() => {
    const show = () => {
      setOn(true);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hesabu:waiting', show);
    return () => window.removeEventListener('hesabu:waiting', show);
  }, []);
  useEffect(() => {
    if (pathname === '/approvals') setOn(false);
  }, [pathname]);
  return on ? (
    <div className="notice warn" role="status">
      <p>
        <b>Sent for approval.</b> It is above the limit the owner set, so it is not in the books until someone else agrees.{' '}
        <Link to="/approvals">See approvals</Link>
      </p>
      <button className="quiet" onClick={() => setOn(false)}>
        Close
      </button>
    </div>
  ) : null;
}
/** Only when a trial or a subscription is about to end, or has ended. */
function PayUp({ owner }: { owner: boolean }) {
  const b = useGet('/billing').data;
  if (!b || b.state === 'free' || b.daysLeft === null || b.daysLeft > 5) return null;
  const when =
    b.daysLeft < 0 ? 'has ended' : b.daysLeft === 0 ? 'ends today' : `ends in ${b.daysLeft} ${b.daysLeft === 1 ? 'day' : 'days'}`;
  return (
    <div className={`notice ${b.daysLeft < 0 ? 'bad' : 'warn'}`} role="status">
      <p>
        <b>
          {b.state === 'trial' ? 'The free trial' : 'The subscription'} {when}.
        </b>{' '}
        {b.readOnly ? 'You can see and download everything, but not add to it.' : 'Everything still works.'}{' '}
        {owner ? <Link to="/settings/subscription">See how to pay</Link> : 'Tell the owner.'}
      </p>
    </div>
  );
}

/** Someone asked this person into a business. Nothing happens until they agree. */
function Asked({ invitations, choose }: { invitations: Invitation[]; choose: (id: string) => void }) {
  const answer = useSend(
    (v: { id: string; what: 'accept' | 'decline' }) => api<{ orgId: string | null }>('POST', `/auth/invitations/${v.id}/${v.what}`),
    async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['/auth/me'] });
      if (r.orgId) choose(r.orgId);
    },
  );
  return (
    <>
      {invitations.map((i) => (
        <div key={i.id} className="notice asked">
          <p>
            <b>
              {i.invitedBy ?? 'Someone'} invited you to {i.business}.
            </b>{' '}
            Accept only if you know them.
          </p>
          <p className="calls">
            <button className="primary" disabled={answer.isPending} onClick={() => answer.mutate({ id: i.id, what: 'accept' })}>
              Join
            </button>
            <button className="quiet" disabled={answer.isPending} onClick={() => answer.mutate({ id: i.id, what: 'decline' })}>
              Decline
            </button>
          </p>
          <Problem error={answer.error} />
        </div>
      ))}
    </>
  );
}
