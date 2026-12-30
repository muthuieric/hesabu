import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dateOrder, readOldFile, toDate } from '../src/lib/old-books.ts';

const col = (key: string, label: string, ...also: string[]) => ({ key, label, also });
const PEOPLE = [
  col('name', 'Name', 'customer'),
  col('email', 'Email'),
  col('phone', 'Phone', 'phone numbers'),
  col('address', 'Address', 'billing address'),
];
const OWED = [
  col('name', 'Customer'),
  col('number', 'Invoice number', 'num'),
  col('date', 'Date'),
  col('amount', 'Amount still owed', 'open balance'),
];
const BOOKS = [col('account', 'Account code or name', 'account'), col('debit', 'Debit'), col('credit', 'Credit')];
const FOOT = ['Wednesday, Dec 30, 2026 02:10:11 PM GMT+3 - Accrual Basis'];
const pick = (f: ReturnType<typeof readOldFile>, k: string) => f.rows.map((r) => r[Number(f.map[k])]);

test('invoices listed under a customer, with totals and a footer', () => {
  const f = readOldFile(
    [
      ['Zawadi Stores'],
      ['Open Invoices'],
      [''],
      ['', 'Date', 'Num', 'Open Balance'],
      ['Hotel'],
      ['', '12/03/2026', '1', '10'],
      ['Kitchen'],
      ['', '12/04/2026', '2', '20'],
      ['Total for Kitchen', '', '', '20'],
      ['', '12/05/2026', '3', '30'],
      ['Total for Hotel with sub-customers', '', '', '60'],
      ['Total Kenya'],
      ['', '12/06/2026', '4', '40'],
      ['Total for Total Kenya', '', '', '40'],
      ['TOTAL', '', '', '100'],
      [''],
      FOOT,
    ],
    'invoices',
    OWED,
  );
  assert.deepEqual(pick(f, 'name'), ['Hotel', 'Kitchen', 'Hotel', 'Total Kenya']);
  assert.deepEqual(pick(f, 'amount'), ['10', '20', '30', '40']);
  assert.deepEqual(f.at, [6, 8, 10, 13], 'the rows as the spreadsheet numbers them');
  assert.deepEqual(f.left, ['4 rows of totals']);
});

test('a plain list is taken as it is, whatever people are called', () => {
  const f = readOldFile(
    [
      ['Name', 'Email'],
      ['Total', ''],
      ['Total Kenya', 'a@x.co; b@x.co'],
      ['Friday, 1 May 2026', ''],
    ],
    'customers',
    PEOPLE,
  );
  assert.deepEqual(pick(f, 'name'), ['Total', 'Total Kenya', 'Friday, 1 May 2026']);
  assert.equal(pick(f, 'email')[1], 'a@x.co');
  assert.deepEqual(f.left, []);
});

test('phones and addresses kept in pieces', () => {
  let f = readOldFile(
    [
      ['Name', 'Street Address', 'City', 'Phone'],
      ['A', 'Box 1', 'Thika', '0712'],
      ['B', '', '', ''],
    ],
    'customers',
    PEOPLE,
  );
  assert.deepEqual([pick(f, 'address'), f.head.at(-1)], [['Box 1, Thika', ''], 'Street Address, City']);
  f = readOldFile(
    [['Contacts'], ['Customer', 'Phone Numbers', 'Email'], ['A', 'Phone:0712 345 678 Mobile:0733 000 111', ''], FOOT],
    'customers',
    PEOPLE,
  );
  assert.deepEqual([f.rows.length, pick(f, 'phone')], [1, ['0712 345 678']]);
});

test('a trial balance leaves out what the other lists bring', () => {
  const f = readOldFile(
    [
      ['', 'Dec 30, 26', ''],
      ['', 'Debit', 'Credit'],
      ['1000 · Bank', '5', ''],
      ['1200 · Accounts Receivable', '9', ''],
      ['Accounts Payable (A/P)', '', '4'],
      ['Capital', '', '10'],
      ['TOTAL', '14', '14'],
    ],
    'balances',
    BOOKS,
  );
  assert.deepEqual(pick(f, 'account'), ['1000 Bank', 'Capital']);
  assert.deepEqual(f.left, ['1 row of totals', '1200 Accounts Receivable', 'Accounts Payable (A/P)']);
});

test('which way round the dates are', () => {
  assert.equal(dateOrder(['12/03/2026', '11/15/2026']), 'month');
  assert.equal(dateOrder(['03/12/2026', '15/11/2026']), 'day');
  assert.equal(dateOrder(['12/03/2026', '12/04/2026']), null, 'nobody can tell');
  assert.equal(dateOrder(['31/12/2026', '12/31/2026']), 'both');
  assert.equal(dateOrder(['5/5/2026', '']), 'day');
  assert.equal(dateOrder(['2026-12-31', '']), 'none');
  assert.deepEqual(
    [toDate('12/3/2026', 'month'), toDate('12/3/2026', 'day'), toDate('2026-12-03', 'month')],
    ['2026-12-03', '12/3/2026', '2026-12-03'],
  );
});
