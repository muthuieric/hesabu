import { Badge, Load, Money, Page, useOrg } from '../../components/ui';
import { Rows, Th } from '../../components/list';
import { date, daysTo, OrgInfo, today, useGet } from '../../lib/api';
import { Me } from '../../app/session';
import { Job, jobs, many } from './jobs';

interface Client {
  id: string;
  name: string;
  locked?: boolean;
  ended?: boolean;
  currency: string;
  seesTaxes: boolean;
  taxes: { name: string; label: string; due: string; payBy: string; amount: string | null; late: boolean }[];
  overdue: Record<'invoices' | 'bills', { count: number; amount: string } | null>;
  todo: Record<string, any>;
  lastEntry: string | null;
}
/** Deadlines have a list of their own, so they are left out of the rest. */
const work = (c: Client, org?: OrgInfo): Job[] => {
  const late = (k: 'invoices' | 'bills') => c.overdue[k] && { overdue: c.overdue[k].amount, overdueCount: c.overdue[k].count };
  return org && !c.locked ? jobs({ ...c.todo, taxes: [] }, late('invoices'), late('bills'), org) : [];
};
const SHOWN = 3;
const when = (due: string, late: boolean) => {
  const n = daysTo(due);
  return late ? 'Late' : n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
};

/** For someone who keeps the books of several businesses: every deadline and every problem on one screen. */
export function Businesses({ choose }: { choose: (id: string, to?: string) => void }) {
  const q = useGet<{ clients: Client[] }>(`/clients?today=${today()}`),
    me = useGet<Me>('/auth/me').data,
    here = useOrg();
  return (
    <Page title="All businesses">
      <Load q={q}>
        {({ clients }) => {
          const dues = clients.flatMap((c) =>
              c.locked ? [] : c.taxes.map((t) => ({ ...t, id: c.id, client: c.name, currency: c.currency })),
            ),
            all = clients.map((c) => ({
              ...c,
              jobs: work(
                c,
                me?.orgs.find((o) => o.id === c.id),
              ),
            })),
            wrong = (c: (typeof all)[number]) => c.jobs.filter((j) => j[3]).length + (c.locked ? 0 : c.taxes.filter((t) => t.late).length);
          return (
            <>
              <section className="deadlines">
                <h2>Deadlines</h2>
                {dues.length === 0 ? (
                  <p className="muted">No tax returns are due in the next 30 days.</p>
                ) : (
                  <Rows
                    rows={dues}
                    find="Business or tax"
                    words={(d) => [d.client, d.name, d.label]}
                    columns={{ client: (d) => d.client, name: (d) => d.name, due: (d) => d.payBy, amount: (d) => d.amount }}
                    numbers={['amount']}
                    sort="due"
                    dir="asc"
                    choices={[
                      { k: 'late', label: 'Show', all: 'All deadlines', options: [['yes', 'Late only']], test: (d) => d.late },
                      {
                        k: 'who',
                        label: 'Business',
                        all: 'Every business',
                        options: clients.filter((c) => !c.locked).map((c) => [c.id, c.name]),
                        test: (d, v) => d.id === v,
                      },
                    ]}
                  >
                    {(rows, list) => (
                      <div className="scroll">
                        <table className="cards">
                          <thead>
                            <tr>
                              <Th list={list} k="client">
                                Business
                              </Th>
                              <Th list={list} k="name">
                                What to file
                              </Th>
                              <Th list={list} k="due" date>
                                Pay by
                              </Th>
                              <th>Status</th>
                              <Th list={list} k="amount" right>
                                Amount
                              </Th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((d) => (
                              <tr key={`${d.id}${d.name}${d.label}`}>
                                <td className="c-a">
                                  <button className="link" onClick={() => choose(d.id, '/taxes')}>
                                    {d.client}
                                  </button>
                                </td>
                                <td className="c-top">
                                  {d.name}
                                  <small>{d.label}</small>
                                </td>
                                <td className="c-b nowrap">{date(d.payBy)}</td>
                                <td className="c-st">
                                  <Badge s={[when(d.payBy, d.late), d.late ? 'bad' : daysTo(d.payBy) <= 7 ? 'warn' : 'plain']} />
                                </td>
                                <td className="r c-amt">
                                  {d.amount ? (
                                    <>
                                      {d.currency !== here.currency && `${d.currency} `}
                                      <Money v={d.amount} />
                                    </>
                                  ) : (
                                    <span className="muted">Not known yet</span>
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
              </section>
              <section>
                <h2>What each business needs</h2>
                <Rows
                  rows={all}
                  find="Business"
                  words={(c) => [c.name]}
                  columns={{ wrong: (c) => String(wrong(c) * 1000 + c.jobs.length), name: (c) => c.name }}
                  numbers={['wrong']}
                  sort="wrong"
                  choices={[
                    {
                      k: 'show',
                      label: 'Show',
                      all: 'All of them',
                      options: [['wrong', 'With something late or wrong']],
                      test: (c) => wrong(c) > 0,
                    },
                  ]}
                >
                  {(rows) => (
                    <ul className="clients">
                      {rows.map((c) => (
                        <li key={c.id}>
                          <header>
                            <button className="link" onClick={() => choose(c.id)}>
                              {c.name}
                            </button>
                            {c.ended && <Badge s={['View only', 'bad']} />}
                            {!c.locked && c.lastEntry && <small>Last entry {date(c.lastEntry)}</small>}
                          </header>
                          {c.locked ? (
                            <p className="muted">
                              This business asks for two-step sign-in. Open it to turn that on, and then it shows here.
                            </p>
                          ) : c.jobs.length === 0 ? (
                            <p className="muted">Nothing is waiting.</p>
                          ) : (
                            <ul>
                              {c.jobs.slice(0, SHOWN).map(([what, why, to, late]) => (
                                <li key={what}>
                                  <button className={late ? 'link late' : 'link'} onClick={() => choose(c.id, to)}>
                                    {what}
                                  </button>
                                  <small>{why}</small>
                                </li>
                              ))}
                              {c.jobs.length > SHOWN && (
                                <li>
                                  <button className="link" onClick={() => choose(c.id)}>
                                    {many(c.jobs.length - SHOWN, 'more thing', 'more things')}
                                  </button>
                                </li>
                              )}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </Rows>
              </section>
            </>
          );
        }}
      </Load>
    </Page>
  );
}
