import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { Filters, NoMatch, Pick, Th, useList } from '../../components/list';
import { Badge, Dialog, Empty, Load, Page, Pager, Problem, Select, Text, useCanEdit, useOrg, Stack } from '../../components/ui';
import { api, clock, date, today, toMinutes, useGet, useSend } from '../../lib/api';

/** Hours worked on projects. Everyone logs their own. */
export function HoursPage() {
  const list = useList('date'),
    writes = useOrg().role !== 'viewer';
  return (
    <Page
      title="Hours"
      actions={
        writes && (
          <button className="primary" onClick={() => list.set({ new: '1' })}>
            Log hours
          </button>
        )
      }
    >
      <Hours />
      {writes && list.get('new') && <EntryDialog onClose={() => list.set({ new: '' })} />}
    </Page>
  );
}
/** The list itself, for every project or for one. */
export function Hours({ project }: { project?: string }) {
  const list = useList('date', 'desc', ['state', 'whose']),
    everyone = useCanEdit('sales', 'accounting'),
    writes = useOrg().role !== 'viewer',
    [editing, setEditing] = useState<any>(null),
    q = useGet(`/time?${list.query.slice(1)}${project ? `&projectId=${project}` : ''}`, true),
    drop = useSend((id: string) => api('DELETE', `/time/${id}`));
  return (
    <>
      <Load q={q}>
        {(d) =>
          d.total === 0 && !list.filtered ? (
            project ? (
              <p className="muted">No hours logged on this project yet.</p>
            ) : (
              <Empty>No hours yet. Log what you worked on, and it can go straight onto the customer's invoice.</Empty>
            )
          ) : (
            <>
              <Filters list={list} find="Work, project or person" dates>
                <Pick
                  list={list}
                  k="state"
                  label="Show"
                  all="All"
                  options={[
                    ['unbilled', 'Not billed yet'],
                    ['billed', 'On an invoice'],
                    ['free', 'Not charged'],
                  ]}
                />
                <Pick list={list} k="whose" label="Whose" all="Everyone" options={[['mine', 'Mine']]} />
              </Filters>
              {d.total === 0 ? (
                <NoMatch list={list} />
              ) : (
                <>
                  <p>
                    <b className="num">{clock(d.minutes)}</b> hours in all
                  </p>
                  <div className="scroll">
                    <Stack top={project ? 1 : 2} amount={project ? 4 : 5}>
                      <thead>
                        <tr>
                          <Th list={list} k="date" date>
                            Date
                          </Th>
                          {!project && (
                            <Th list={list} k="project">
                              Project
                            </Th>
                          )}
                          <th>Work</th>
                          <Th list={list} k="person">
                            Person
                          </Th>
                          <th>Status</th>
                          <Th list={list} k="time" right>
                            Hours
                          </Th>
                          <th>
                            <span className="sr">Actions</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.rows.map((t: any) => (
                          <tr key={t.id}>
                            <td className="nowrap">{date(t.worked_on)}</td>
                            {!project && (
                              <td>
                                <Link to={`/projects/${t.project_id}`}>{t.project}</Link>
                              </td>
                            )}
                            <td>{t.note}</td>
                            <td>{t.person}</td>
                            <td>
                              <Badge
                                s={
                                  t.document_id
                                    ? [t.invoice ? `On ${t.invoice}` : 'On a draft', 'good']
                                    : t.billable
                                      ? ['Not billed', 'warn']
                                      : ['Not charged', 'plain']
                                }
                              />
                            </td>
                            <td className="r num">{clock(t.minutes)}</td>
                            <td className="r nowrap">
                              {writes && !t.document_id && (t.mine || everyone) && (
                                <>
                                  <button className="quiet" onClick={() => setEditing(t)}>
                                    Edit
                                  </button>
                                  <button className="quiet" onClick={() => window.confirm('Remove these hours?') && drop.mutate(t.id)}>
                                    Remove
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </Stack>
                  </div>
                  <Pager {...d} size={list.size} set={list.turn} />
                </>
              )}
            </>
          )
        }
      </Load>
      <Problem error={drop.error} />
      {editing && <EntryDialog t={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
export function EntryDialog({ t, project, onClose }: { t?: any; project?: string; onClose: () => void }) {
  const projects = useGet<any[]>('/projects'),
    active = (projects.data ?? []).filter((p) => p.is_active || p.id === t?.project_id),
    [f, setF] = useState({
      projectId: t?.project_id ?? project ?? '',
      date: t?.worked_on ?? today(),
      time: t ? clock(t.minutes) : '',
      note: t?.note ?? '',
    }),
    [billable, setBillable] = useState<boolean>(t?.billable ?? true),
    set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v }),
    minutes = toMinutes(f.time);
  const send = useSend(
    () => api(t ? 'PUT' : 'POST', `/time${t ? `/${t.id}` : ''}`, { projectId: f.projectId, date: f.date, minutes, note: f.note, billable }),
    onClose,
  );
  return (
    <Dialog title={t ? 'Edit hours' : 'Log hours'} onClose={onClose}>
      {projects.data && active.length === 0 ? (
        <p>There is no active project yet. Hours are logged on a project, so create one first.</p>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <div className="grid2">
            <Select
              label="Project"
              value={f.projectId}
              set={set('projectId')}
              placeholder="Choose…"
              options={active.map((p) => [p.id, p.name])}
            />
            <Text label="Date" type="date" value={f.date} set={set('date')} max={today()} required />
            <Text
              label="Time spent"
              value={f.time}
              set={set('time')}
              required
              placeholder="1:30"
              hint="Hours and minutes like 1:30, or 1.5"
              pattern="\s*(\d{1,2}:[0-5]\d|\d{1,2}([.,]\d{1,2})?)\s*"
              title="Time like 1:30 or 1.5"
            />
            <Text label="What you did" value={f.note} set={set('note')} maxLength={300} />
          </div>
          <label className="check">
            <input type="checkbox" checked={billable} onChange={(e) => setBillable(e.target.checked)} /> Charge the customer for this
          </label>
          <Problem error={send.error} />
          <div className="form-actions">
            <button className="primary" disabled={send.isPending || !minutes}>
              Save hours
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
