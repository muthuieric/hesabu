// Customer links, hours and project billing, customer notes, leave people ask for, and staff files.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { join, Session, setup, startTestApp } from './helper.mts';

const owner = new Session(),
  other = new Session(),
  staff = new Session(),
  sales = new Session();
let run: any,
  base = '',
  sale = '',
  cost = '',
  cash = '',
  customer = '',
  project = '',
  employee = '',
  staffId = '';
const status = async (s: Session, m: string, p: string, b?: unknown) => (await s.call(m, p, b)).status;
const today = new Date().toISOString().slice(0, 10),
  day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const doc = async (kind: string, o: object = {}, post = true) => {
  const d = await owner.ok('POST', '/documents', {
    kind,
    contactId: customer,
    issueDate: day(-30),
    dueDate: day(30),
    lines: [{ description: 'Painting', quantity: '2', unitPrice: '500.50', accountId: sale, taxRateId: null }],
    ...o,
  });
  if (post) await owner.ok('POST', `/documents/${d.id}/post`);
  return d.id as string;
};
const link = async (id: string) => (await owner.ok('POST', `/documents/${id}/link`)).path.split('#')[1] as string;
const as = async (who: Record<string, string>, sql: string, args: unknown[] = []) => {
  await run.appDb.query('BEGIN');
  try {
    for (const [k, v] of Object.entries(who)) await run.appDb.query('SELECT set_config($1, $2, true)', [`app.${k}`, v]);
    return await run.appDb.query(sql, args);
  } finally {
    await run.appDb.query('ROLLBACK');
  }
};

before(async () => {
  run = await startTestApp();
  base = run.base;
  await setup(owner, 'owner');
  await setup(other, 'other');
  await setup(staff, 'staff');
  await setup(sales, 'sales');
  await join(owner, staff, 'staff@test.local', { role: 'staff' });
  await join(owner, sales, 'sales@test.local', { role: 'sales' });
  staffId = (await staff.ok('GET', '/auth/me')).user.id;
  const a = await owner.ok('GET', '/accounts');
  sale = a.find((x: any) => x.code === '4000').id;
  cash = a.find((x: any) => x.code === '1000').id;
  cost = a.find((x: any) => x.type === 'expense' && !x.system_key).id;
  customer = (await owner.ok('POST', '/contacts', { kind: 'customer', name: 'Baraka Homes', phone: '0712345678' })).id;
});
after(async () => {
  await run?.stop();
});

test('a customer opens a quote with no account, and answers it once', async () => {
  const id = await doc('quote', { notes: 'Two coats' }),
    t = await link(id),
    x = new Session();
  assert.equal(await link(id), t, 'the same link each time');
  const d = await x.ok('GET', `/shared/${t}`);
  assert.deepEqual(
    [d.kind, d.status, d.total, d.contact, d.expired, d.lines.length],
    ['quote', 'issued', '1001.00', 'Baraka Homes', false, 1],
  );
  assert.ok(!/account|contact_id|org_id|entry_id|created_by|project/.test(JSON.stringify(d)), 'nothing internal is sent');
  assert.ok((await owner.ok('GET', `/documents/${id}`)).link.seen_at, 'the business sees that it was opened');
  assert.equal(await status(x, 'POST', `/shared/${t}/answer`, { answer: 'accepted', name: ' ' }), 400);
  const all = await Promise.all(
    ['accepted', 'declined', 'accepted'].map((answer) => x.call('POST', `/shared/${t}/answer`, { answer, name: 'Amina', note: 'Go' })),
  );
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 409, 409]);
  const l = (await owner.ok('GET', `/documents/${id}`)).link;
  assert.deepEqual([l.answered_by, l.answer_note], ['Amina', 'Go']);
  assert.ok(!('token' in l) && !('hash' in l));
  const pdf = await fetch(`${base}/api/shared/${t}/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(
    Buffer.from(await pdf.arrayBuffer())
      .subarray(0, 5)
      .toString(),
    '%PDF-',
  );
});
test('an old quote cannot be accepted, and is listed as expired', async () => {
  const id = await doc('quote', { issueDate: '2026-01-01', dueDate: '2026-01-31' }),
    x = new Session(),
    t = await link(id);
  assert.equal((await x.ok('GET', `/shared/${t}`)).expired, true);
  assert.equal(await status(x, 'POST', `/shared/${t}/answer`, { answer: 'accepted', name: 'Amina' }), 409);
  assert.deepEqual(
    (await owner.ok('GET', `/documents?kind=quote&status=expired&today=${today}`)).rows.map((r: any) => r.id),
    [id],
  );
  assert.ok(!(await owner.ok('GET', `/documents?kind=quote&status=issued&today=${today}`)).rows.some((r: any) => r.id === id));
});
test('links are only for documents that were sent, and can be turned off', async () => {
  const draft = await doc('invoice', {}, false),
    x = new Session();
  assert.equal(await status(owner, 'POST', `/documents/${draft}/link`), 400);
  assert.equal(await status(staff, 'POST', `/documents/${draft}/link`), 403);
  const id = await doc('invoice'),
    t = await link(id);
  assert.equal(await status(other, 'POST', `/documents/${id}/link`), 404);
  assert.equal(await status(x, 'POST', `/shared/${t}/answer`, { answer: 'accepted', name: 'Amina' }), 400, 'an invoice is not answered');
  assert.equal((await x.ok('GET', `/shared/${t}`)).pay, null, 'M-Pesa is not connected');
  assert.equal(await status(x, 'POST', `/shared/${t}/pay`, { phone: '0712345678' }), 400);
  assert.equal(await status(x, 'GET', `/shared/${t.slice(0, -1)}${t.endsWith('A') ? 'B' : 'A'}`), 404);
  await owner.ok('POST', `/documents/${id}/void`, { date: today });
  assert.deepEqual(Object.keys(await x.ok('GET', `/shared/${t}`)).sort(), ['business', 'kind', 'number', 'status']);
  const two = await doc('invoice'),
    u = await link(two);
  await owner.ok('DELETE', `/documents/${two}/link`);
  assert.equal(await status(x, 'GET', `/shared/${u}`), 404);
  assert.notEqual(await link(two), u, 'a new link has a new secret');
});

test('projects keep status, deadline and budget, and older requests still work', async () => {
  const old = await owner.ok('POST', '/projects', { name: 'Old way', contactId: null, isActive: false });
  assert.equal((await owner.ok('GET', `/projects/${old.id}`)).status, 'done');
  const b = {
    name: 'Flat 4',
    contactId: customer,
    status: 'active',
    priority: 'high',
    dueOn: day(20),
    budget: '90000',
    hoursPlanned: '40',
    hourlyRate: '1500',
  };
  project = (await owner.ok('POST', '/projects', b)).id;
  const p = await owner.ok('GET', `/projects/${project}`);
  assert.deepEqual([p.status, p.priority, p.budget, p.hourly_rate, p.is_active], ['active', 'high', '90000.00', '1500.00', true]);
  assert.equal((await sales.ok('GET', `/projects/${project}`)).budget, null, 'sales does not see figures');
  await sales.ok('PUT', `/projects/${project}`, { ...b, budget: null });
  assert.equal((await owner.ok('GET', `/projects/${project}`)).budget, '90000.00', 'and does not wipe what it cannot see');
  assert.equal(await status(staff, 'GET', `/projects/${project}`), 403);
  assert.equal(await status(other, 'GET', `/projects/${project}`), 404);
});
test('everyone logs their own hours, and sees only their own unless they look after sales', async () => {
  const e = { projectId: project, date: today, minutes: 90, note: 'Sanding' },
    mine = (await staff.ok('POST', '/time', e)).id,
    his = (await owner.ok('POST', '/time', { ...e, minutes: 20, note: 'Site visit' })).id;
  await owner.ok('POST', '/time', { ...e, minutes: 60, billable: false });
  assert.deepEqual(
    (await staff.ok('GET', '/time')).rows.map((r: any) => r.id),
    [mine],
  );
  const all = await sales.ok('GET', '/time');
  assert.deepEqual([all.total, all.minutes], [3, 170]);
  assert.equal(await status(staff, 'PUT', `/time/${his}`, e), 404, 'someone else’s cannot even be found');
  assert.equal(await status(staff, 'DELETE', `/time/${his}`), 404);
  assert.equal(await status(other, 'DELETE', `/time/${mine}`), 404);
  assert.equal(await status(staff, 'POST', '/time', { ...e, minutes: 1440 }), 400, 'a day has 24 hours');
  assert.equal(await status(other, 'POST', '/time', e), 400, 'nor someone else’s project');
  await assert.rejects(
    as(
      { org_id: owner.org, user_id: staffId, role: 'custom', can: '{"sales":"edit"}' },
      `INSERT INTO time_entries (org_id, project_id, user_id, worked_on, minutes) SELECT $1, $2, user_id, $3, 5 FROM memberships WHERE org_id = $1 AND role = 'owner'`,
      [owner.org, project, today],
    ),
    /row-level security/,
    'the database refuses hours in another person’s name',
  );
});
test('unbilled hours and expenses go on an invoice once, and come back if it is dropped', async () => {
  await owner.ok('POST', '/expenses', {
    date: today,
    payee: 'Crown Paints',
    description: 'Paint',
    accountId: cost,
    paidFromId: cash,
    total: '2000',
    taxRateId: null,
    projectId: project,
  });
  const p = await owner.ok('GET', `/projects/${project}`);
  assert.deepEqual([p.minutes, p.minutes_billable, p.minutes_unbilled, p.time.length, p.expenses.length], [170, 110, 110, 2, 1]);
  assert.deepEqual((await sales.ok('GET', `/projects/${project}`)).expenses, [], 'sales does not see what was spent');
  const b = {
    timeIds: p.time.map((t: any) => t.id),
    expenseIds: [p.expenses[0].id],
    accountId: sale,
    taxRateId: null,
    date: today,
    dueDate: day(30),
  };
  assert.equal(await status(sales, 'POST', `/projects/${project}/bill`, b), 403, 'and cannot bill it');
  assert.equal(await status(other, 'POST', `/projects/${project}/bill`, b), 404);
  const both = await Promise.all([1, 2].map(() => owner.call('POST', `/projects/${project}/bill`, b)));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'pressing twice bills once');
  const id = both.find((r) => r.status === 201)!.body.id,
    d = await owner.ok('GET', `/documents/${id}`);
  // 1.8333 hours at 1,500 and paint at 2,000
  assert.deepEqual([d.status, d.project_id, d.lines.length, d.lines[0].quantity, d.total], ['draft', project, 2, '1.8333', '4749.95']);
  assert.equal((await owner.ok('GET', `/projects/${project}`)).minutes_unbilled, 0);
  assert.equal(await status(staff, 'DELETE', `/time/${p.time.find((t: any) => t.note === 'Sanding').id}`), 409, 'billed hours are locked');
  await owner.ok('DELETE', `/documents/${id}`);
  let q = await owner.ok('GET', `/projects/${project}`);
  assert.deepEqual([q.minutes_unbilled, q.expenses.length], [110, 1], 'a deleted draft frees them');
  const again = (await owner.ok('POST', `/projects/${project}/bill`, { ...b, each: true, rate: '1200' })).id;
  assert.equal((await owner.ok('GET', `/documents/${again}`)).lines.length, 3);
  await owner.ok('POST', `/documents/${again}/post`);
  await owner.ok('POST', `/documents/${again}/void`, { date: today });
  q = await owner.ok('GET', `/projects/${project}`);
  assert.deepEqual([q.minutes_unbilled, q.expenses.length], [110, 1], 'so does a void');
});

test('notes, people and follow-ups belong to those who look after that contact', async () => {
  const c = `/contacts/${customer}`;
  const person = (await sales.ok('POST', `${c}/people`, { name: 'Amina', job: 'Manager', phone: '0700 000 000', email: '' })).id;
  await sales.ok('PUT', `${c}/people/${person}`, { name: 'Amina Ali', email: 'a@test.local' });
  const note = (await sales.ok('POST', `${c}/notes`, { body: 'Wants a price for the roof', followUp: day(-1) })).id;
  const d = await owner.ok('GET', c);
  assert.deepEqual([d.people[0].name, d.notes[0].person, d.notes[0].follow_up], ['Amina Ali', 'sales', day(-1)]);
  assert.equal((await sales.ok('GET', '/contacts?kind=customer')).find((x: any) => x.id === customer).follow_up, day(-1));
  assert.equal((await sales.ok('GET', `/reports/dashboard?today=${today}`)).todo.follow_ups, 1);
  for (const s of [staff, other]) assert.ok([403, 404].includes(await status(s, 'GET', c)));
  assert.equal(await status(other, 'POST', `${c}/notes`, { body: 'x' }), 404);
  await sales.ok('POST', `${c}/notes/${note}/done`);
  assert.equal(await status(sales, 'POST', `${c}/notes/${note}/done`), 404);
  assert.equal((await sales.ok('GET', `/reports/dashboard?today=${today}`)).todo.follow_ups, 0);
  const supplier = (await owner.ok('POST', '/contacts', { kind: 'supplier', name: 'Crown' })).id;
  await owner.ok('POST', `/contacts/${supplier}/notes`, { body: 'Slow to deliver' });
  assert.equal(await status(sales, 'GET', `/contacts/${supplier}`), 403);
  const seen = await as({ org_id: owner.org, role: 'sales', can: '{"sales":"edit"}' }, 'SELECT body FROM contact_notes');
  assert.deepEqual(
    seen.rows.map((r: any) => r.body),
    ['Wants a price for the roof'],
    'the database hides supplier notes from sales',
  );
  await sales.ok('DELETE', `${c}/notes/${note}`);
  await sales.ok('DELETE', `${c}/people/${person}`);
});

const PERSON = {
  staffNo: '1',
  name: 'Staff One',
  startDate: '2025-01-01',
  endDate: null,
  basic: '50000',
  personalRelief: true,
  paysNssf: true,
  insurancePremium: '0',
  payMethod: 'bank',
  items: [],
};
test('someone on the payroll asks for leave, and someone else answers', async () => {
  assert.equal(await status(staff, 'GET', `/mine?today=${today}`), 404, 'not linked yet');
  employee = (await owner.ok('POST', '/payroll/employees', PERSON)).id;
  const stranger = (await other.ok('GET', '/auth/me')).user.id;
  assert.equal(
    await status(owner, 'PUT', `/payroll/employees/${employee}`, { ...PERSON, userId: stranger }),
    400,
    'only people in the business',
  );
  await owner.ok('PUT', `/payroll/employees/${employee}`, { ...PERSON, userId: staffId });
  await owner.ok('PUT', `/payroll/employees/${employee}`, PERSON);
  assert.equal(
    (await staff.ok('GET', '/auth/me')).orgs.find((o: any) => o.id === owner.org).on_payroll,
    true,
    'saving without it keeps the link',
  );
  const ask = { kind: 'annual', starts: day(10), ends: day(12), days: '3', note: 'Family' },
    id = (await staff.ok('POST', '/mine/leave', ask)).id;
  assert.equal(await status(staff, 'POST', '/mine/leave', ask), 400, 'not the same days twice');
  assert.equal(await status(staff, 'POST', '/mine/leave', { ...ask, starts: '2024-01-01', ends: '2024-01-02', days: '1' }), 400);
  assert.equal(await status(owner, 'POST', '/mine/leave', ask), 404, 'the owner is not an employee');
  assert.equal(await status(staff, 'POST', `/leave/requests/${id}/approve`, {}), 403);
  assert.equal(await status(sales, 'POST', `/leave/requests/${id}/approve`, {}), 403);
  assert.equal(await status(other, 'POST', `/leave/requests/${id}/approve`, {}), 404);
  assert.equal((await owner.ok('GET', `/reports/dashboard?today=${today}`)).todo.leave, 1);
  assert.equal((await sales.ok('GET', `/reports/dashboard?today=${today}`)).todo.leave, null);
  const left = Number((await staff.ok('GET', `/mine?today=${today}`)).leave.balance);
  await owner.ok('POST', `/leave/requests/${id}/approve`, { note: 'Enjoy' });
  assert.equal(await status(owner, 'POST', `/leave/requests/${id}/decline`, {}), 409);
  let me = await staff.ok('GET', `/mine?today=${today}`);
  assert.deepEqual([me.requests[0].status, me.requests[0].answer, Number(me.leave.balance)], ['approved', 'Enjoy', left - 3]);
  assert.equal(await status(staff, 'POST', `/mine/leave/${id}/cancel`), 400, 'an answered one is not theirs to undo');
  const entry = (await owner.ok('GET', `/leave?today=${today}`)).entries[0].id;
  await owner.ok('DELETE', `/leave/${entry}`);
  me = await staff.ok('GET', `/mine?today=${today}`);
  assert.deepEqual([me.requests[0].status, Number(me.leave.balance)], ['cancelled', left]);
  const two = (await staff.ok('POST', '/mine/leave', ask)).id;
  await staff.ok('POST', `/mine/leave/${two}/cancel`);
  // Straight at the database, as this person: they cannot approve their own.
  const three = (await staff.ok('POST', '/mine/leave', ask)).id;
  await assert.rejects(
    as(
      { org_id: owner.org, user_id: staffId, role: 'custom', can: '{}' },
      `UPDATE leave_requests SET status = 'approved', decided_at = now() WHERE id = $1`,
      [three],
    ),
    /row-level security/,
  );
});
test('they see their own posted payslips, and nobody else’s', async () => {
  await owner.ok('POST', '/payroll/employees', { ...PERSON, staffNo: '2', name: 'Someone Else', basic: '99000' });
  const r = (await owner.ok('POST', '/payroll/runs', { period: '2026-06', wageAccountId: cost })).id;
  assert.equal((await staff.ok('GET', `/mine?today=${today}`)).payslips.length, 0, 'a draft is not shown');
  await owner.ok('POST', `/payroll/runs/${r}/post`);
  const slips = (await staff.ok('GET', `/mine?today=${today}`)).payslips,
    all = (await owner.ok('GET', `/payroll/runs/${r}`)).slips;
  assert.deepEqual(
    slips.map((s: any) => [s.period, s.gross]),
    [['2026-06-01', '50000.00']],
  );
  const pdf = (id: string) => fetch(`${base}/api/mine/payslips/${id}`, { headers: { cookie: staff.cookie, 'x-org-id': owner.org } });
  assert.equal((await pdf(slips[0].id)).status, 200);
  assert.equal((await pdf(all.find((s: any) => s.employee.name === 'Someone Else').id)).status, 404);
  assert.equal(await status(staff, 'GET', '/payroll/employees'), 403);
  await owner.ok('DELETE', `/orgs/current/members/${staffId}`);
  assert.equal(await status(staff, 'GET', `/mine?today=${today}`), 403, 'leaving the business ends it');
});
test('staff files are as private as pay', async () => {
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 1)]),
    up = (s: Session, q: string) =>
      fetch(`${base}/api/files?name=a.jpg&${q}`, {
        method: 'POST',
        body: JPEG,
        headers: { 'content-type': 'image/jpeg', cookie: s.cookie, 'x-org-id': s.org },
      }),
    f = await (await up(owner, `employeeId=${employee}`)).json(),
    g = await (await up(sales, `contactId=${customer}`)).json();
  assert.equal((await up(sales, `employeeId=${employee}`)).status, 403);
  assert.equal((await up(other, `employeeId=${employee}`)).status, 404);
  assert.equal((await up(owner, `employeeId=${employee}&contactId=${customer}`)).status, 400);
  const get = async (s: Session, id: string) =>
    (await fetch(`${base}/api/files/${id}`, { headers: { cookie: s.cookie, 'x-org-id': s.org } })).status;
  assert.deepEqual([await get(owner, f.id), await get(sales, f.id), await get(other, f.id)], [200, 404, 404]);
  assert.deepEqual([await get(sales, g.id), await get(other, g.id)], [200, 404]);
  assert.equal((await owner.ok('GET', '/payroll/employees')).find((e: any) => e.id === employee).files[0].id, f.id);
  assert.equal((await owner.ok('GET', `/contacts/${customer}`)).files.length, 1);
  assert.equal(await status(sales, 'DELETE', `/files/${f.id}`), 404);
});
