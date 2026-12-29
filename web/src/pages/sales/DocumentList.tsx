import { Link, useNavigate } from 'react-router-dom';
import { Filters, Chips, NoMatch, Th, useList } from '../../components/list';
import { Badge, docStatus, Empty, LinkButton, Load, Money, Page, Pager, useCanEdit, useOrg } from '../../components/ui';
import { t as say } from '../../lib/i18n';
import { date, daysTo, today, useGet } from '../../lib/api';
import { BUYING, FILTERS, Kind, PATH, T } from './document-kinds';
export const late = (due: string) => {
  const n = -daysTo(due);
  return `${n} ${n === 1 ? 'day' : 'days'} late`;
};
export function DocumentList({ kind }: { kind: Kind }) {
  const t = T[kind],
    org = useOrg(),
    nav = useNavigate(),
    edit = useCanEdit(BUYING.includes(kind) ? 'purchases' : 'sales');
  const list = useList('date', 'desc', ['status']),
    q = useGet(`/documents?kind=${kind}&today=${today()}${list.query}`, true);
  return (
    <Page
      title={t.many}
      actions={
        <>
          {kind === 'invoice' && <LinkButton to="/credit-notes">Credit notes</LinkButton>}
          {kind === 'bill' && <LinkButton to="/supplier-credits">Supplier credits</LinkButton>}
          {edit && (
            <LinkButton to={`${PATH[kind]}/new`} primary>
              {say(`New ${t.one}`)}
            </LinkButton>
          )}
        </>
      }
    >
      <Chips list={list} k="status" label="Show" options={FILTERS[kind]} />
      <Filters key={kind} list={list} find={`Number, ${t.contact.toLowerCase()}, reference or amount`} dates />
      <Load q={q}>
        {(d) =>
          d.rows.length === 0 ? (
            list.filtered ? (
              <NoMatch list={list} />
            ) : (
              <Empty>{say(t.empty)}</Empty>
            )
          ) : (
            <>
              <div className="scroll">
                <table className="rows cards">
                  <thead>
                    <tr>
                      <Th list={list} k="number" date>
                        Number
                      </Th>
                      <Th list={list} k="contact">
                        {say(t.contact)}
                      </Th>
                      <Th list={list} k="date" date>
                        Date
                      </Th>
                      {t.due && (
                        <Th list={list} k="due" date>
                          {say(t.due)}
                        </Th>
                      )}
                      <th>Status</th>
                      <Th list={list} k="total" right>
                        Total
                      </Th>
                      {t.left && (
                        <Th list={list} k="left" right>
                          {say(t.left)}
                        </Th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r: any) => (
                      <tr key={r.id} onClick={() => nav(`${PATH[kind]}/${r.id}`)}>
                        <td className="c-a">
                          <Link to={`${PATH[kind]}/${r.id}`} onClick={(e) => e.stopPropagation()}>
                            {r.number ?? 'Draft'}
                          </Link>
                        </td>
                        <td className="c-top">{r.contact}</td>
                        <td className="c-b">{date(r.issue_date)}</td>
                        {t.due && (
                          <td className="c-no">
                            {date(r.due_date)}
                            {docStatus(r)[0] === 'Overdue' && <small className="late">{late(r.due_date)}</small>}
                          </td>
                        )}
                        <td className="c-st">
                          <Badge s={docStatus(r)} />
                        </td>
                        <td className="r c-amt">
                          <Money v={r.total} />
                          {r.currency !== org.currency && <small>{r.currency}</small>}
                        </td>
                        {t.left && <td className="r c-no">{r.status === 'posted' ? <Money v={r.balance} /> : ''}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager {...d} size={list.size} set={list.turn} />
            </>
          )
        }
      </Load>
    </Page>
  );
}
