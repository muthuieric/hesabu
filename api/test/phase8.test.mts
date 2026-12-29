import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { join as joinBusiness, require, Session, setup, startTestApp } from './helper.mts';
const { findHelp } = require('../dist/assistant/match.js'),
  { periodOf } = require('../dist/assistant/tools.js'),
  { HELP } = require('../dist/assistant/help.js'),
  { checkNewPassword } = require('../dist/auth/passwords.js'),
  { deviceName } = require('../dist/auth/sessions.js');

const owner = new Session(),
  sally = new Session(),
  other = new Session();
let run: any,
  claude: any,
  heard: any[] = [],
  script: ((b: any) => any)[] = [];
const ask = (s: Session, question: string, before: object[] = []) =>
  s.ok('POST', '/assistant/ask', { question, before, today: '2026-06-20' });
before(async () => {
  run = await startTestApp();
  await setup(owner, 'owner');
  await setup(other, 'other');
  await sally.ok('POST', '/auth/register', { name: 'Sally', email: 'sally@test.local', password: 'a-long-password' });
  await joinBusiness(owner, sally, 'sally@test.local', { role: 'sales' });
  const acc = await owner.ok('GET', '/accounts'),
    by = (c: string) => acc.find((a: any) => a.code === c).id,
    cost = acc.find((a: any) => a.type === 'expense' && !a.system_key).id,
    vat = (await owner.ok('GET', '/tax-rates')).find((r: any) => r.name === 'VAT 16%').id;
  const sell = async (name: string, on: string, due: string, price: string) => {
    const c = (await owner.ok('POST', '/contacts', { kind: 'customer', name })).id,
      d = (
        await owner.ok('POST', '/documents', {
          kind: 'invoice',
          contactId: c,
          issueDate: on,
          dueDate: due,
          lines: [{ description: 'x', quantity: '1', unitPrice: price, accountId: by('4000'), taxRateId: vat }],
        })
      ).id;
    await owner.ok('POST', `/documents/${d}/post`);
  };
  await sell('Savanna Lodge', '2026-05-05', '2026-05-20', '10000');
  await sell('Baraka School', '2026-06-05', '2026-07-05', '2000');
  const s = (await owner.ok('POST', '/contacts', { kind: 'supplier', name: 'Jengo Hardware' })).id,
    b = (
      await owner.ok('POST', '/documents', {
        kind: 'bill',
        contactId: s,
        issueDate: '2026-06-01',
        dueDate: '2026-06-30',
        lines: [{ description: 'x', quantity: '1', unitPrice: '500', accountId: cost, taxRateId: vat }],
      })
    ).id;
  await owner.ok('POST', `/documents/${b}/post`);
  claude = createServer((q, r) => {
    let t = '';
    q.on('data', (c) => (t += c));
    q.on('end', () => {
      const b = JSON.parse(t);
      heard.push(b);
      r.setHeader('content-type', 'application/json');
      const next = script.shift();
      if (!next) {
        r.statusCode = 529;
        return r.end('{}');
      }
      r.end(JSON.stringify(next(b)));
    });
  }).listen(0);
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${claude.address().port}`;
});
after(async () => {
  claude.close();
  await run?.stop();
});

test('help finds the right answer for ordinary questions', () => {
  const wants: [string, string][] = [
    ['how do i send an invoice', 'invoice'],
    ['what is hesabu', 'what'],
    ['how can I join', 'join'],
    ['how much does it cost', 'price'],
    ['is my data safe with you?', 'safe'],
    ['when is paye due', 'dates'],
    ['i forgot my pasword', 'password'],
    ['how do i import my m-pesa statement', 'bank'],
    ['where do i get the p9', 'p9'],
    ['does it work with etims', 'etims'],
    ['can i use it on my phone', 'phone'],
    ['how do I add my accountant', 'people'],
    ['how do i run payroll', 'payroll'],
    ['send an LPO to a supplier', 'lpo'],
    ['what is turnover tax', 'tot'],
    ['bei gani', 'price'],
    ['how to give staff leave', 'leave'],
    ['can my employees see their payslip', 'my-payslip'],
    ['share a link on whatsapp', 'share'],
    ['how do i log hours', 'hours'],
    ['remind me to call a customer', 'follow-up'],
    ['how do quotes work', 'quote'],
    ['can I export my data', 'export'],
    ['how do i print a delivery note', 'delivery'],
    ['do you do backups', 'backup'],
    ['prepare my vat return', 'vat-return'],
    ['invoice in dollars', 'currency'],
  ];
  assert.deepEqual(
    wants.filter(([q, id]) => findHelp(q).best?.id !== id).map(([q, id]) => [q, id, findHelp(q).best?.id]),
    [],
  );
  for (const q of ['what is the weather', 'write me a poem', 'xyzzy']) assert.equal(findHelp(q).best, null, q);
  for (const h of HELP) assert.equal(findHelp(h.title).best?.id, h.id, h.title);
});
test('periods in plain words', () => {
  const p = (q: string) => {
    const x = periodOf(q, '2026-06-20');
    return [x.from, x.to];
  };
  assert.deepEqual(p('profit last month'), ['2026-05-01', '2026-05-31']);
  assert.deepEqual(p('sales in october'), ['2025-10-01', '2025-10-31']);
  assert.deepEqual(p('sales in may'), ['2026-05-01', '2026-05-31']);
  assert.deepEqual(p('may i see my profit'), ['2026-06-01', '2026-06-20']);
  assert.deepEqual(p('this year'), ['2026-01-01', '2026-06-20']);
  assert.deepEqual(p('last year'), ['2025-01-01', '2025-12-31']);
  assert.deepEqual(p('march 2024'), ['2024-03-01', '2024-03-31']);
  assert.deepEqual(p('mwezi uliopita'), ['2026-05-01', '2026-05-31']);
  assert.deepEqual(periodOf('last month', '2026-01-15').from, '2025-12-01');
});
test('figures are the same as the reports', async () => {
  const a = await ask(owner, 'Who owes me money?');
  assert.match(a.text, /KES 13,920\.00\. KES 11,600\.00 of that is late/);
  assert.deepEqual(
    a.rows.map((r: any) => r.label),
    ['Savanna Lodge', 'Baraka School'],
  );
  assert.match((await ask(owner, 'What do I owe?')).text, /580\.00/);
  assert.match((await ask(owner, 'did i make a profit this month?')).text, /profit of KES 1,500\.00/);
  assert.match(
    (
      await ask(owner, 'how about last month?', [
        { who: 'you', text: 'did i make a profit' },
        { who: 'assistant', text: 'x' },
      ])
    ).text,
    /May 2026: a profit of KES 10,000\.00/,
  );
  assert.match((await ask(owner, 'how much vat do i owe for last month')).text, /1,600\.00 for May 2026/);
  assert.match((await ask(owner, 'how much does savanna owe?')).text, /Savanna Lodge owes you KES 11,600\.00/);
  assert.match((await ask(owner, 'nani ana deni')).text, /13,920/);
  assert.match((await ask(owner, 'which invoices are overdue')).text, /1 invoice is late/);
  assert.match((await ask(owner, 'how much cash do i have')).text, /KES 0\.00/);
  assert.match((await ask(owner, 'who are my best customers this year')).rows[0].label, /Savanna/);
  assert.match((await ask(owner, 'what did i spend the most on')).text, /500\.00/);
  assert.match((await ask(owner, 'when are my taxes due')).text, /No returns are due|Next to file/);
});
test('the assistant never tells anyone more than their access allows', async () => {
  for (const q of [
    'did i make a profit',
    'what do i owe',
    'how much cash do i have',
    'when are my taxes due',
    'how much vat do i owe',
    'what did i spend this month',
  ])
    assert.match((await ask(sally, q)).text, /access does not include/, q);
  assert.match((await ask(sally, 'who owes me money')).text, /13,920/);
  assert.doesNotMatch(JSON.stringify(await ask(sally, 'how much do we owe jengo?')), /580/);
  assert.doesNotMatch(JSON.stringify(await ask(other, 'how much does savanna owe')), /11,600|Savanna Lodge/);
});
test('with a key: Claude picks a look-up, gets only what the person may see, and cannot be steered further', async () => {
  process.env.ANTHROPIC_API_KEY = 'test';
  await ask(owner, 'compare my two months in a clever way');
  assert.equal(heard.length, 0, 'off until the owner turns it on');
  await owner.ok('PUT', '/ai', { enabled: true });
  script = [
    () => ({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 't1', name: 'profit', input: { from: '2026-05-01', to: '2026-05-31' } }],
    }),
    (b) => ({
      stop_reason: 'end_turn',
      content: [
        {
          type: 'text',
          text: `May was better. ${JSON.stringify(b.messages.at(-1).content[0].content).includes('10,000.00') ? 'seen' : 'missing'}`,
        },
      ],
    }),
  ];
  const a = await ask(owner, 'compare my two months in a clever way');
  assert.equal(a.text, 'May was better. seen');
  assert.equal(a.rows.find((r: any) => r.label === 'Profit').value, '10,000.00');
  assert.equal(heard[0].messages[0].role, 'user');
  heard = [];
  script = [
    () => ({
      stop_reason: 'tool_use',
      content: [
        { type: 'tool_use', id: 't1', name: 'profit', input: {} },
        { type: 'tool_use', id: 't2', name: 'drop_tables', input: {} },
      ],
    }),
    () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'no' }] }),
  ];
  await ask(sally, 'compare my two months in a clever way');
  assert.deepEqual(
    heard[0].tools.map((t: any) => t.name),
    ['who_owes_me', 'late_invoices', 'low_stock', 'person'],
  );
  assert.ok(heard[1].messages.at(-1).content.every((c: any) => c.is_error));
  script = [];
  assert.ok((await ask(owner, 'compare my two months in a clever way')).text, 'falls back when Claude does not answer');
});
test('visitors get help only, without cost, and only so many questions', async () => {
  const v = new Session();
  heard = [];
  const a = await v.ok('POST', '/assistant/help', { question: 'how do I join?' });
  assert.match(a.text, /invitation/);
  assert.equal(a.links, undefined);
  assert.equal(heard.length, 0);
  assert.doesNotMatch(JSON.stringify(await v.ok('POST', '/assistant/help', { question: 'how much does savanna lodge owe' })), /11,600/);
  let refused = 0;
  for (let i = 0; i < 45; i++) if ((await v.call('POST', '/assistant/help', { question: 'hi' })).status === 429) refused++;
  assert.ok(refused > 0);
  assert.equal((await v.call('POST', '/assistant/help', { question: 'x'.repeat(500) })).status, 400);
});
test('an owner can take all their data away, and nobody else can', async () => {
  const get = (s: Session, password: string) =>
    fetch(`${run.base}/api/export`, {
      method: 'POST',
      headers: { cookie: s.cookie, 'x-org-id': s.org, 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    });
  assert.equal((await get(sally, 'a-long-password')).status, 403);
  assert.equal((await get(owner, 'wrong')).status, 400);
  const r = await get(owner, 'a-long-password');
  assert.equal(r.headers.get('content-type'), 'application/zip');
  writeFileSync('/tmp/hesabu-export.zip', Buffer.from(await r.arrayBuffer()));
  const list = execFileSync('unzip', ['-l', '/tmp/hesabu-export.zip']).toString();
  execFileSync('unzip', ['-tq', '/tmp/hesabu-export.zip']);
  assert.match(list, /journal\.csv/);
  const all = execFileSync('unzip', ['-p', '/tmp/hesabu-export.zip']).toString();
  assert.match(all, /Savanna Lodge/);
  assert.doesNotMatch(all, /password|token_hash|consumer|passkey|other Ltd/i);
});
test('leaked passwords are refused, and a silent service does not lock anyone out', async () => {
  let asked = '';
  const s = createServer((q, r) => {
      asked = q.url!;
      r.end('0000000000000000000000000000000000A:5\r\nE4C7E98F6D6C4C1C9A4A0B9D5B1F2E3D4C5:0');
    }).listen(0),
    { createHash } = await import('node:crypto'),
    h = createHash('sha1').update('orange-tractor-window').digest('hex').toUpperCase();
  process.env.PASSWORD_LEAK_CHECK = `http://127.0.0.1:${(s.address() as any).port}/`;
  await checkNewPassword('orange-tractor-window');
  assert.equal(asked, `/${h.slice(0, 5)}`, 'only five characters leave the server');
  s.close();
  const t = createServer((_, r) => r.end(`${h.slice(5)}:12`)).listen(0);
  process.env.PASSWORD_LEAK_CHECK = `http://127.0.0.1:${(t.address() as any).port}/`;
  await assert.rejects(checkNewPassword('orange-tractor-window'), /data leak/);
  t.close();
  process.env.PASSWORD_LEAK_CHECK = 'http://127.0.0.1:1/';
  await checkNewPassword('orange-tractor-window');
  process.env.PASSWORD_LEAK_CHECK = 'off';
});
test('devices have names people recognise', () => {
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36'), 'Chrome on Android');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19) AppleWebKit Version/19 Mobile Safari'), 'Safari on iPhone');
  assert.equal(deviceName(''), 'Unknown device');
});
