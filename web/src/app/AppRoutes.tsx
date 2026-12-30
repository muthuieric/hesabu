import { ComponentType, lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Page } from '../components/ui';
import { Dashboard } from '../pages/home/Dashboard';
import { PATH } from '../pages/sales/document-kinds';
import { Me } from './session';

/** Each area of the app is downloaded the first time it is opened, so the first screen stays quick on a slow connection. */
const page = <M extends Record<string, unknown>, K extends keyof M>(load: () => Promise<M>, name: K) =>
  lazy(async () => ({ default: (await load())[name] as M[K] & ComponentType<any> }));
const documents = () => import('../pages/sales/documents'),
  payroll = () => import('../pages/payroll'),
  books = () => import('../pages/books'),
  costs = () => import('../pages/costs');
const DocumentList = page(documents, 'DocumentList'),
  DocumentEdit = page(documents, 'DocumentEdit'),
  DocumentView = page(documents, 'DocumentView'),
  Payments = page(documents, 'Payments'),
  PaymentNew = page(documents, 'PaymentNew');
const Contacts = page(documents, 'Contacts'),
  Contact = page(documents, 'Contact'),
  Recurring = page(documents, 'Recurring'),
  RecurringEdit = page(documents, 'RecurringEdit'),
  CardPayments = page(documents, 'CardPayments'),
  MpesaReceipts = page(documents, 'MpesaReceipts');
const Expenses = page(costs, 'Expenses'),
  Products = page(costs, 'Products'),
  Places = page(costs, 'Places'),
  Projects = page(costs, 'Projects'),
  Project = page(costs, 'Project'),
  HoursPage = page(costs, 'HoursPage');
const Accounts = page(books, 'Accounts'),
  AccountLedger = page(books, 'AccountLedger'),
  Journal = page(books, 'Journal'),
  JournalNew = page(books, 'JournalNew'),
  JournalView = page(books, 'JournalView'),
  Banking = page(books, 'Banking'),
  BankAccount = page(books, 'BankAccount'),
  Budgets = page(books, 'Budgets'),
  Assets = page(books, 'Assets');
const Payroll = page(payroll, 'Payroll'),
  PayrollRun = page(payroll, 'PayrollRun'),
  Employees = page(payroll, 'Employees'),
  P9 = page(payroll, 'P9'),
  Loans = page(payroll, 'Loans'),
  Leave = page(payroll, 'Leave'),
  Mine = page(payroll, 'Mine'),
  Taxes = page(payroll, 'Taxes');
const Reports = page(() => import('../pages/reports/Reports'), 'Reports'),
  Settings = page(() => import('../pages/settings/Settings'), 'Settings'),
  Connections = page(() => import('../pages/settings/Connections'), 'Connections'),
  SettingsHome = page(() => import('../pages/settings/SettingsHome'), 'SettingsHome'),
  Import = page(() => import('../pages/settings/Import'), 'Import'),
  KraInvoices = page(() => import('../pages/tax/KraInvoices'), 'KraInvoices'),
  Approvals = page(() => import('../pages/home/Approvals'), 'Approvals'),
  Businesses = page(() => import('../pages/home/Businesses'), 'Businesses'),
  Till = page(() => import('../pages/till/Till'), 'Till');

export function AppRoutes({ me, choose }: { me: Me; choose: (id: string, to?: string) => void }) {
  return (
    <Suspense
      fallback={
        <p className="muted" role="status">
          Loading…
        </p>
      }
    >
      <Routes>
        <Route path="/" element={<Dashboard name={me.user.name} />} />
        <Route path="/businesses" element={<Businesses choose={choose} />} />
        {(['invoice', 'bill', 'quote', 'credit_note', 'order', 'supplier_credit'] as const).map((k) => [
          <Route key={k} path={PATH[k]} element={<DocumentList key={k} kind={k} />} />,
          <Route key={`${k}n`} path={`${PATH[k]}/new`} element={<DocumentEdit key={k} kind={k} />} />,
          <Route key={`${k}e`} path={`${PATH[k]}/:id/edit`} element={<DocumentEdit key={k} kind={k} />} />,
          <Route key={`${k}v`} path={`${PATH[k]}/:id`} element={<DocumentView key={k} kind={k} />} />,
        ])}
        {(['received', 'made'] as const).map((k) => [
          <Route key={k} path={`/payments/${k}`} element={<Payments key={k} kind={k} />} />,
          <Route key={`${k}n`} path={`/payments/${k}/new`} element={<PaymentNew key={k} kind={k} />} />,
        ])}
        <Route path="/payments/refund/new" element={<PaymentNew key="refund" kind="refund" />} />
        <Route path="/payments/refund_in/new" element={<PaymentNew key="refund_in" kind="refund_in" />} />
        <Route path="/till" element={<Till />} />
        <Route path="/kra-invoices" element={<KraInvoices />} />
        <Route path="/approvals" element={<Approvals />} />
        <Route path="/import" element={<Import />} />
        <Route path="/fixed-assets" element={<Assets />} />
        <Route path="/products/places" element={<Places />} />
        <Route path="/payroll/loans" element={<Loans />} />
        <Route path="/recurring" element={<Recurring />} />
        <Route path="/recurring/new" element={<RecurringEdit key="new" />} />
        <Route path="/recurring/:id" element={<RecurringEdit />} />
        <Route path="/recurring-costs" element={<Recurring key="costs" costs />} />
        <Route path="/recurring-costs/new" element={<RecurringEdit key="new-cost" costs />} />
        <Route path="/recurring-costs/:id" element={<RecurringEdit key="cost" costs />} />
        <Route path="/products" element={<Products />} />
        <Route path="/projects" element={<Projects />} />
        <Route path="/projects/:id" element={<Project />} />
        <Route path="/time" element={<HoursPage />} />
        <Route path="/my-work" element={<Mine />} />
        <Route path="/budgets" element={<Budgets />} />
        <Route path="/payroll" element={<Payroll />} />
        <Route path="/payroll/employees" element={<Employees />} />
        <Route path="/payroll/p9" element={<P9 />} />
        <Route path="/leave" element={<Leave />} />
        <Route path="/customers/:id" element={<Contact key="c" kind="customer" />} />
        <Route path="/suppliers/:id" element={<Contact key="s" kind="supplier" />} />
        <Route path="/payroll/:id" element={<PayrollRun />} />
        <Route path="/taxes" element={<Taxes />} />
        <Route path="/mpesa" element={<MpesaReceipts />} />
        <Route path="/cards" element={<CardPayments />} />
        <Route path="/connections" element={<Connections />} />
        <Route path="/banking" element={<Banking />} />
        <Route path="/banking/:id" element={<BankAccount />} />
        <Route path="/customers" element={<Contacts key="c" kind="customer" />} />
        <Route path="/suppliers" element={<Contacts key="s" kind="supplier" />} />
        <Route path="/expenses" element={<Expenses />} />
        <Route path="/accounts" element={<Accounts />} />
        <Route path="/accounts/:id" element={<AccountLedger />} />
        <Route path="/journal" element={<Journal />} />
        <Route path="/journal/new" element={<JournalNew />} />
        <Route path="/journal/:id" element={<JournalView />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="/settings" element={<SettingsHome />} />
        <Route path="/settings/business" element={<Settings key="b" me={me.user} tab="business" canLogo={me.canLogo} />} />
        {(
          [
            'account',
            'features',
            'people',
            'roles',
            'vat',
            'activity',
            'invite',
            'requests',
            'data',
            'branches',
            'reminders',
            'keys',
            'plans',
            'subscription',
            'support',
          ] as const
        ).map((t) => (
          <Route key={t} path={`/settings/${t}`} element={<Settings key={t} me={me.user} tab={t} />} />
        ))}
        <Route
          path="*"
          element={
            <Page title="Page not found">
              <p>Use the menu to find what you need.</p>
            </Page>
          }
        />
      </Routes>
    </Suspense>
  );
}
