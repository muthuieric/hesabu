import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { Assets, lastMonth } from '../assets/assets';
import { hashPassword } from '../auth/passwords';
import { Documents } from '../documents/documents';
import { env } from '../env';
import { Expenses } from '../expenses/expenses';
import { Ledger } from '../ledger/ledger';
import { FEATURES, Orgs } from '../orgs/orgs';
import { Loans } from '../payroll/loans';
import { Payments } from '../payments/payments';
import { dec } from '../common/money';
import { Stock } from '../stock/stock';
import { Banking } from '../banking/banking';
import { Ctx, Db } from './db.service';

const BUSINESS = 'Mwangaza Traders (sample)';
const EMAIL = 'demo@hesabu.test',
  PASSWORD = 'demo-password';

/** Invented sample data covering the last six months, for trying things out. */
async function seed() {
  if (env.production) throw new Error('The demo login is public, so it must not be created in production.');
  process.env.DISABLE_JOBS = '1';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    const db = app.get(Db),
      docs = app.get(Documents),
      pays = app.get(Payments),
      exps = app.get(Expenses),
      ledger = app.get(Ledger);
    const u = await db.pool.query(
      'INSERT INTO users (name, email, password_hash, may_create_business, is_operator) VALUES ($1,$2,$3,true,true) ON CONFLICT DO NOTHING RETURNING id',
      ['Demo User', EMAIL, await hashPassword(PASSWORD)],
    );
    const userId = u.rows[0]?.id ?? (await db.pool.query('SELECT id FROM users WHERE email = $1', [EMAIL])).rows[0].id;
    const has = await db.run({ userId }, (tx) => tx.query('SELECT 1 FROM organizations WHERE name = $1', [BUSINESS]));
    if (has.rowCount) {
      console.log(`The sample business already exists. Sign in as ${EMAIL} / ${PASSWORD}`);
      return;
    }
    const { id: orgId } = await app
      .get(Orgs)
      .create(userId, { name: BUSINESS, taxPin: null, currency: 'KES', fiscalStartMonth: 1, features: [...FEATURES] });
    const ctx: Ctx = { userId, orgId, role: 'owner' };
    const now = new Date();
    const day = (monthsAgo: number, d: number) => {
      const x = new Date(Date.UTC(now.getFullYear(), now.getMonth() - monthsAgo, d));
      return (x > now ? now : x).toISOString().slice(0, 10);
    };
    const plus = (s: string, n: number) => new Date(Date.parse(s) + n * 86_400_000).toISOString().slice(0, 10);
    await db.run(ctx, async (tx) => {
      const acc = Object.fromEntries((await tx.query('SELECT code, id FROM accounts')).rows.map((r) => [r.code, r.id as string]));
      const vat = (await tx.query('SELECT id FROM tax_rates WHERE rate = 16')).rows[0].id as string;
      const contact = async (kind: string, name: string) =>
        (
          await tx.query('INSERT INTO contacts (org_id, kind, name, email) VALUES ($1,$2,$3,$4) RETURNING id', [
            orgId,
            kind,
            name,
            `${name.split(' ')[0].toLowerCase()}@example.test`,
          ])
        ).rows[0].id as string;
      const customers = [
        await contact('customer', 'Savanna Lodge (sample)'),
        await contact('customer', 'Ziwa Traders (sample)'),
        await contact('customer', 'Baraka School (sample)'),
      ];
      const landlord = await contact('supplier', 'Jengo Properties (sample)');
      await ledger.post(tx, ctx, {
        date: day(6, 1),
        memo: "Owner's starting capital",
        sourceType: 'manual',
        lines: [
          { accountId: acc['1000'], debit: dec(400000) },
          { accountId: acc['3000'], credit: dec(400000) },
        ],
      });
      await tx.query(
        `UPDATE organizations SET payment_details = 'Sample only. Put your till, paybill or bank details here.' WHERE id = $1`,
        [orgId],
      );
      const statement: { date: string; description: string; reference: string | null; amount: string }[] = [];
      let receipt = 0;
      const sales: [string, string][] = [
        ['Website design', '145000'],
        ['Mobile app work', '210000'],
        ['Monthly support', '65000'],
        ['Online shop setup', '185000'],
        ['Training day', '90000'],
        ['Brand package', '160000'],
      ];
      for (let m = 5; m >= 0; m--) {
        for (let i = 0; i < 2; i++) {
          const [description, unitPrice] = sales[(5 - m + i * 3) % sales.length],
            issueDate = day(m, 4 + i * 9),
            contactId = customers[(m + i) % 3];
          const id = await docs.save(tx, ctx, {
            kind: 'invoice',
            contactId,
            issueDate,
            dueDate: plus(issueDate, 14),
            reference: null,
            notes: null,
            lines: [{ description, quantity: '1', unitPrice, accountId: acc['4100'], taxRateId: vat }],
          });
          if (m === 0 && i === 1) continue; // leave one draft
          await docs.post(tx, ctx, id);
          const total = dec(unitPrice).times('1.16').toFixed(2);
          const name = ['SAVANNA LODGE', 'ZIWA TRADERS', 'BARAKA SCHOOL'][(m + i) % 3],
            reference = i ? `SMPL${String(++receipt).padStart(6, '0')}` : null;
          if (reference && m >= 1) {
            statement.push({ date: plus(issueDate, 10), description: `Merchant payment from ${name}`, reference, amount: total });
            statement.push({ date: plus(issueDate, 10), description: 'Merchant payment charge', reference, amount: '-200' });
          }
          if (m >= 2 || (m === 1 && i === 0))
            await pays.create(tx, ctx, {
              kind: 'received',
              contactId,
              date: plus(issueDate, 10),
              accountId: acc[i ? '1010' : '1000'],
              method: i ? 'mpesa' : 'bank',
              reference,
              wht: '0',
              vatWithheld: '0',
              allocations: [{ documentId: id, amount: total }],
            });
        }
        const issueDate = day(m, 1);
        const rent = await docs.save(tx, ctx, {
          kind: 'bill',
          contactId: landlord,
          issueDate,
          dueDate: plus(issueDate, 30),
          reference: null,
          notes: null,
          lines: [{ description: 'Office rent', quantity: '1', unitPrice: '45000', accountId: acc['6000'], taxRateId: vat }],
        });
        await docs.post(tx, ctx, rent);
        if (m)
          await pays.create(tx, ctx, {
            kind: 'made',
            contactId: landlord,
            date: plus(issueDate, 5),
            accountId: acc['1000'],
            method: 'bank',
            reference: null,
            wht: '0',
            vatWithheld: '0',
            allocations: [{ documentId: rent, amount: '52200.00' }],
          });
        const spend = (d: number, payee: string, code: string, total: string, from: string, taxed: boolean) =>
          exps.create(tx, ctx, {
            date: day(m, d),
            payee,
            description: null,
            reference: null,
            paidFromId: acc[from],
            accountId: acc[code],
            taxRateId: taxed ? vat : null,
            total,
            fileIds: [],
          });
        await spend(3, 'Internet provider', '6030', '6960', '1000', true);
        await spend(15, 'Fuel station', '6040', String(8200 + m * 650), '1000', false);
        await spend(26, 'Assistant wages', '6010', '60000', '1000', false);
      }
      const line = (description: string, unitPrice: string) => [
        { description, quantity: '1', unitPrice, accountId: acc['4100'], taxRateId: vat },
      ];
      const quote = await docs.save(tx, ctx, {
        kind: 'quote',
        contactId: customers[0],
        issueDate: day(0, 2),
        dueDate: plus(day(0, 2), 30),
        reference: null,
        notes: 'Includes two rounds of changes.',
        lines: line('Booking website', '240000'),
      });
      await docs.post(tx, ctx, quote);
      const credit = await docs.save(tx, ctx, {
        kind: 'credit_note',
        contactId: customers[0],
        issueDate: day(0, 5),
        dueDate: day(0, 5),
        reference: null,
        notes: null,
        lines: line('Discount for late delivery', '10000'),
      });
      await docs.post(tx, ctx, credit);
      const {
        rows: [project],
      } = await tx.query(`INSERT INTO projects (org_id, name, contact_id) VALUES ($1,'Lodge booking system (sample)',$2) RETURNING id`, [
        orgId,
        customers[0],
      ]);
      const item = async (sku: string, name: string, buy: string, sell: string, reorder: string) =>
        (
          await tx.query(
            `INSERT INTO items (org_id, sku, name, kind, sale_price, purchase_price, income_account_id, expense_account_id, tax_rate_id, reorder_level) VALUES ($1,$2,$3,'stock',$4,$5,$6,$7,$8,$9) RETURNING id`,
            [orgId, sku, name, sell, buy, acc['4000'], acc['5000'], vat, reorder],
          )
        ).rows[0].id as string;
      const router = await item('RTR-1', 'Wi-Fi router', '4200', '6500', '5'),
        cable = await item('CBL-5', 'Network cable, 5 m', '250', '450', '20');
      const supplier = await contact('supplier', 'Umeme Wholesale (sample)');
      const buy = await docs.save(tx, ctx, {
        kind: 'bill',
        contactId: supplier,
        issueDate: day(1, 6),
        dueDate: plus(day(1, 6), 30),
        reference: 'UW-118',
        notes: null,
        lines: [
          { description: 'Wi-Fi router', quantity: '12', unitPrice: '4200', accountId: acc['5000'], taxRateId: vat, itemId: router },
          { description: 'Network cable, 5 m', quantity: '40', unitPrice: '250', accountId: acc['5000'], taxRateId: vat, itemId: cable },
        ],
      });
      await docs.post(tx, ctx, buy);
      const sell = await docs.save(tx, ctx, {
        kind: 'invoice',
        contactId: customers[0],
        projectId: project.id,
        issueDate: day(0, 8),
        dueDate: plus(day(0, 8), 14),
        reference: null,
        notes: null,
        lines: [
          { description: 'Wi-Fi router', quantity: '8', unitPrice: '6500', accountId: acc['4000'], taxRateId: vat, itemId: router },
          { description: 'Installation', quantity: '1', unitPrice: '18000', accountId: acc['4100'], taxRateId: vat },
        ],
      });
      await docs.post(tx, ctx, sell);
      await app.get(Stock).adjust(tx, ctx, cable, {
        date: day(0, 10),
        quantity: '-3',
        unitCost: null,
        accountId: (await tx.query(`SELECT id FROM accounts WHERE system_key = 'stock_adjust'`)).rows[0].id,
        note: 'Damaged (sample)',
      });
      const abroad = await docs.save(tx, ctx, {
        kind: 'invoice',
        contactId: await contact('customer', 'Northwind Travel (sample)'),
        currency: 'USD',
        fxRate: '129.5',
        issueDate: day(0, 11),
        dueDate: plus(day(0, 11), 30),
        reference: null,
        notes: null,
        lines: [{ description: 'Website audit', quantity: '1', unitPrice: '1200', accountId: acc['4100'], taxRateId: null }],
      });
      await docs.post(tx, ctx, abroad);
      for (const [code, amount] of [
        ['4100', '300000'],
        ['4000', '60000'],
        ['6000', '45000'],
        ['6010', '60000'],
        ['6030', '6000'],
        ['6040', '8000'],
      ]) {
        await tx.query(
          `INSERT INTO budgets (org_id, account_id, month, amount) SELECT $1, $2, m::date, $3 FROM generate_series($4::date, $4::date + interval '11 months', interval '1 month') m`,
          [orgId, acc[code], amount, `${now.getFullYear()}-01-01`],
        );
      }
      const people: [string, string, string, string, object[]][] = [
        ['1', 'Employee One (sample)', 'Designer', '95000', [{ kind: 'earning', name: 'House allowance', amount: '15000' }]],
        ['2', 'Employee Two (sample)', 'Developer', '140000', [{ kind: 'deduction', name: 'SACCO', amount: '5000' }]],
        ['3', 'Employee Three (sample)', 'Office assistant', '32000', []],
      ];
      for (const [no, name, job, basic, items] of people)
        await tx.query(
          'INSERT INTO employees (org_id, staff_no, name, job_title, start_date, basic, items) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [orgId, no, name, job, day(6, 1), basic, JSON.stringify(items)],
        );
      const branch = (
        await tx.query(`INSERT INTO locations (org_id, name, address) VALUES ($1, 'Westlands (sample)', 'Nairobi') RETURNING id`, [orgId])
      ).rows[0].id as string;
      await tx.query(
        `UPDATE items SET barcode = '61600' || lpad((row_number)::text, 8, '0') FROM (SELECT id, row_number() OVER (ORDER BY name) FROM items) n WHERE n.id = items.id`,
      );
      await tx.query('INSERT INTO tills (org_id, name, cash_account_id, mpesa_account_id) VALUES ($1,$2,$3,$4)', [
        orgId,
        'Counter (sample)',
        acc['1020'],
        acc['1010'],
      ]);
      await app.get(Assets).add(tx, ctx, {
        name: 'Delivery motorbike (sample)',
        serial: null,
        assetAccountId: acc['1500'],
        depreciationAccountId: acc['1510'],
        expenseAccountId: acc['6090'],
        locationId: branch,
        boughtOn: day(5, 3),
        cost: '180000',
        residual: '30000',
        method: 'straight',
        months: 60,
        starts: day(5, 3).slice(0, 7),
        opening: '0',
        paidFromId: acc['3900'],
      });
      await app.get(Assets).depreciate(tx, ctx, lastMonth(day(0, 1)));
      const first = (await tx.query(`SELECT id FROM employees WHERE staff_no = '1'`)).rows[0].id as string;
      await app.get(Loans).give(tx, ctx, {
        employeeId: first,
        kind: 'advance',
        name: 'Salary advance',
        reference: null,
        total: '20000',
        monthly: '5000',
        starts: day(0, 1).slice(0, 7),
        date: day(0, 1),
        paidFromId: acc['1000'],
      });
      const next = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1)).toISOString().slice(0, 10);
      await tx.query(
        `INSERT INTO recurring_invoices (org_id, created_by, name, contact_id, frequency, start_date, next_date, due_days, auto_post, auto_email, lines) VALUES ($1,$2,'Monthly support (sample)',$3,'monthly',$4,$4,14,false,false,$5)`,
        [orgId, userId, customers[1], next, JSON.stringify(line('Monthly support', '65000'))],
      );
      statement.push({ date: day(1, 27), description: 'Airtime purchase', reference: 'SMPL900001', amount: '-1500' });
      await app.get(Banking).import(tx, ctx, acc['1010'], {
        filename: 'sample-mpesa-statement.csv',
        rows: statement.sort((a, b) => a.date.localeCompare(b.date)),
      });
    });
    console.log(`Sample business created. Sign in as ${EMAIL} / ${PASSWORD}`);
  } finally {
    await app.close();
  }
}
seed().catch((e) => {
  console.error(e);
  process.exit(1);
});
