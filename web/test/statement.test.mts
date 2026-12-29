import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { convert, guess, readAmount, readDate, readTable } from '../src/lib/statement.ts';
const load = (csv: string) => {
  const t = readTable(csv);
  return convert(t, guess(t));
};

test('M-Pesa layout: title rows, shared receipts, failed payments, commas', () => {
  const r = load(readFileSync(new URL('../../samples/mpesa-statement-sample.csv', import.meta.url), 'utf8'));
  assert.deepEqual(r.problems, []);
  assert.equal(r.skipped, 1);
  assert.deepEqual(
    r.rows.map((x) => [x.reference, x.date, x.amount]),
    [
      ['SMPLA00001', '2026-12-20', '12500.00'],
      ['SMPLA00002', '2026-12-20', '-3000.00'],
      ['SMPLA00002', '2026-12-20', '-23.00'],
      ['SMPLA00004', '2026-12-21', '-500.00'],
    ],
  );
});
test('other M-Pesa layout: withdrawals written as positive numbers', () => {
  const r = load(
    'Receipt No,Completion Time,Details,Transaction Status,Paid in,Withdraw,Balance\nX1,2026-01-26 10:00:00,Charge,COMPLETED,0.00,7.00,10.00\nX2,2026-01-26 10:01:00,In,COMPLETED,50.00,0.00,60.00',
  );
  assert.deepEqual(
    r.rows.map((x) => x.amount),
    ['-7.00', '50.00'],
  );
});
test('bank layouts: debit and credit columns, a single signed column, closing totals', () => {
  const a = load(
    'Transaction Date,Value Date,Narration,Debit,Credit,Balance\n03/04/2026,03/04/2026,Cheque,"1,000.00",,5\n28/04/2026,28/04/2026,Deposit,,200.5,5\nTotal,,,"1,000.00",200.5,',
  );
  assert.deepEqual(
    a.rows.map((x) => [x.date, x.amount]),
    [
      ['2026-04-03', '-1000.00'],
      ['2026-04-28', '200.50'],
    ],
  );
});
test('a row that cannot be read is reported, never dropped quietly', () => {
  const r = load('Date,Description,Amount\n31/02/2026,Bad date,5\n01/02/2026,Bad amount,abc\n02/02/2026,Good,(5)');
  assert.equal(r.problems.length, 2);
  assert.equal(r.rows[0].amount, '-5.00');
});
test('dates and amounts in many shapes', () => {
  for (const s of ['2026-04-03 10:00', '03/04/2026', '3-4-26', '3 Apr 2026', '03-APR-26'])
    assert.equal(readDate(s, 'dmy'), '2026-04-03', s);
  assert.equal(readDate('03/04/2026', 'mdy'), '2026-03-04');
  const g = readTable('Date,Description,Amount\n04/28/2026,x,1');
  assert.equal(guess(g).order, 'mdy');
  assert.deepEqual(
    ['KES 1,234.50', '1,234.50 DR', '', '-', 'x'].map((s) => readAmount(s)?.toFixed(2) ?? null),
    ['1234.50', '-1234.50', '0.00', '0.00', null],
  );
});
