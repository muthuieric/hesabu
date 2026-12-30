import { t as word } from '../lib/i18n';
import { OrgInfo } from '../lib/api';
/** The whole menu lives here. A tab belongs to one section, and `also` lists other addresses that count as being on that tab. */
export interface Tab {
  name: string;
  shown?: string;
  to: string;
  also?: string[];
  feature?: string;
  back?: string;
  area?: string[];
  ownerOnly?: boolean;
  operatorOnly?: boolean;
  needsApprovals?: boolean;
  needsKra?: string;
  needsPayroll?: boolean;
  needsMany?: boolean;
}
export interface Section {
  name: string;
  /** The name in the language chosen. The one above stays the same, because the menu is arranged by it. */
  shown?: string;
  icon: string;
  tabs: Tab[];
}

const SECTIONS: Section[] = [
  {
    name: 'Home',
    icon: 'home',
    tabs: [
      { name: 'Home', to: '/' },
      { name: 'All businesses', to: '/businesses', needsMany: true },
      { name: 'Approvals', to: '/approvals', needsApprovals: true },
      { name: 'My leave and payslips', to: '/my-work', needsPayroll: true },
    ],
  },
  { name: 'Till', icon: 'till', tabs: [{ name: 'Till', to: '/till', area: ['sales'], feature: 'till' }] },
  {
    name: 'Sales',
    icon: 'sales',
    tabs: [
      { name: 'Invoices', to: '/invoices', area: ['sales'], also: ['/credit-notes'] },
      { name: 'Quotes', to: '/quotes', area: ['sales'], feature: 'quotes' },
      { name: 'Recurring', to: '/recurring', area: ['sales'], feature: 'recurring', back: 'recurring invoices' },
      {
        name: 'Payments',
        to: '/payments/received',
        area: ['sales'],
        also: ['/mpesa', '/cards', '/payments/refund'],
        back: 'payments received',
      },
      { name: 'Customers', to: '/customers', area: ['sales'] },
    ],
  },
  {
    name: 'Purchases',
    icon: 'purchases',
    tabs: [
      { name: 'Expenses', to: '/expenses', area: ['purchases'] },
      { name: 'Bills', to: '/bills', area: ['purchases'], also: ['/supplier-credits', '/payments/refund_in'] },
      { name: 'Recurring', to: '/recurring-costs', area: ['purchases'], feature: 'recurring', back: 'recurring bills and expenses' },
      { name: 'Orders', to: '/orders', area: ['purchases'], feature: 'orders', back: 'purchase orders' },
      { name: 'Payments', to: '/payments/made', area: ['purchases'], back: 'payments made' },
      { name: 'From KRA', to: '/kra-invoices', area: ['purchases'], needsKra: 'purchases', back: 'invoices from KRA' },
      { name: 'Suppliers', to: '/suppliers', area: ['purchases'] },
    ],
  },
  { name: 'Banking', icon: 'bank', tabs: [{ name: 'Accounts', to: '/banking', area: ['banking'], back: 'banking' }] },
  {
    name: 'Products',
    icon: 'box',
    tabs: [
      { name: 'Products', to: '/products', area: ['stock'], feature: 'stock' },
      { name: 'Branches and expiry', to: '/products/places', area: ['stock'], feature: 'stock' },
    ],
  },
  {
    name: 'Projects',
    icon: 'folder',
    tabs: [
      { name: 'Projects', to: '/projects', area: ['reports', 'sales', 'purchases', 'accounting'], feature: 'projects' },
      { name: 'Hours', to: '/time', feature: 'projects' },
    ],
  },
  {
    name: 'Payroll and tax',
    icon: 'people',
    tabs: [
      { name: 'Payroll', to: '/payroll', area: ['payroll'], feature: 'payroll' },
      { name: 'Employees', to: '/payroll/employees', area: ['payroll'], feature: 'payroll' },
      { name: 'Loans', to: '/payroll/loans', area: ['payroll'], feature: 'payroll', back: 'loans and deductions' },
      { name: 'Leave', to: '/leave', area: ['payroll'], feature: 'leave' },
      { name: 'P9 forms', to: '/payroll/p9', area: ['payroll'], feature: 'payroll' },
      { name: 'Taxes', to: '/taxes', area: ['payroll'] },
    ],
  },
  { name: 'Reports', icon: 'chart', tabs: [{ name: 'Reports', to: '/reports', area: ['reports'], back: 'all reports' }] },
  {
    name: 'Accounting',
    icon: 'book',
    tabs: [
      { name: 'Accounts', to: '/accounts', area: ['accounting'] },
      { name: 'Journal', to: '/journal', area: ['accounting'], back: 'the journal' },
      { name: 'Budgets', to: '/budgets', area: ['accounting'], feature: 'budgets' },
      { name: 'Assets', to: '/fixed-assets', area: ['accounting'], feature: 'assets' },
    ],
  },
  {
    name: 'Settings',
    icon: 'gear',
    tabs: [
      { name: 'Settings', to: '/settings' },
      { name: 'Business', to: '/settings/business' },
      { name: 'What you use', to: '/settings/features', ownerOnly: true },
      { name: 'Branches', to: '/settings/branches', feature: 'locations' },
      { name: 'Reminders', to: '/settings/reminders', ownerOnly: true },
      { name: 'Connections', to: '/connections', ownerOnly: true, also: ['/settings/keys'] },
      { name: 'Import', to: '/import', area: ['sales', 'purchases', 'stock', 'accounting'] },
      { name: 'People', to: '/settings/people' },
      { name: 'Roles', to: '/settings/roles', ownerOnly: true },
      { name: 'Taxes', to: '/settings/vat' },
      { name: 'Activity', to: '/settings/activity', area: ['accounting'] },
      { name: 'Your account', to: '/settings/account' },
      { name: 'Your data', to: '/settings/data', ownerOnly: true },
      { name: 'Subscription', to: '/settings/subscription', ownerOnly: true },
      { name: 'Support', to: '/settings/support' },
      { name: 'Requests', to: '/settings/requests', operatorOnly: true },
      { name: 'Invite businesses', to: '/settings/invite', operatorOnly: true },
      { name: 'Plans', to: '/settings/plans', operatorOnly: true },
    ],
  },
];
const NEW: [string, string, string, string?][] = [
  ['Invoice', '/invoices/new', 'sales'],
  ['Expense', '/expenses?new=1', 'purchases'],
  ['Payment received', '/payments/received/new', 'sales'],
  ['Bill', '/bills/new', 'purchases'],
  ['Purchase order', '/orders/new', 'purchases', 'orders'],
  ['Payment made', '/payments/made/new', 'purchases'],
  ['Quote', '/quotes/new', 'sales', 'quotes'],
  ['Customer', '/customers?new=1', 'sales'],
  ['Supplier', '/suppliers?new=1', 'purchases'],
  ['Product', '/products?new=1', 'stock', 'stock'],
  ['Hours', '/time?new=1', '', 'projects'],
];
export const newFor = (org: OrgInfo) =>
  NEW.filter(
    ([, , area, feature]) => (area ? org.can[area] === 'edit' : org.role !== 'viewer') && (!feature || org.features.includes(feature)),
  ).map(([name, to]) => [word(name), to] as [string, string]);

export function sectionsFor(org: OrgInfo): Section[] {
  return SECTIONS.map((s) => ({
    ...s,
    tabs: s.tabs.filter(
      (t) =>
        (!t.feature || org.features.includes(t.feature)) &&
        (t.feature !== 'leave' || org.features.includes('payroll')) &&
        (!t.ownerOnly || org.role === 'owner') &&
        (!t.operatorOnly || org.operator) &&
        (!t.needsKra || org.kra.includes(t.needsKra)) &&
        (!t.needsPayroll || org.on_payroll) &&
        (!t.needsMany || org.looksAfter) &&
        (!t.needsApprovals || org.approval_limit !== null) &&
        (!t.area || t.area.some((a) => org.can[a] !== 'none')),
    ),
  }))
    .filter((s) => s.tabs.length)
    .map((s) => (s.name === 'Payroll and tax' && !org.features.includes('payroll') ? { ...s, name: 'Tax', icon: 'people' } : s))
    .map((s) => ({ ...s, shown: word(s.name), tabs: s.tabs.map((x) => ({ ...x, shown: word(x.name) })) }));
}
/** The longest matching address wins, so /payroll/employees is not mistaken for a payroll run. */
export function findSection(sections: Section[], path: string) {
  let best: { section: Section; tab: Tab; length: number } | null = null;
  for (const section of sections)
    for (const tab of section.tabs)
      for (const base of [tab.to, ...(tab.also ?? [])]) {
        if ((path === base || (base !== '/' && path.startsWith(`${base}/`))) && base.length > (best?.length ?? 0))
          best = { section, tab, length: base.length };
      }
  return best;
}

const PATHS: Record<string, string> = {
  home: 'M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1z',
  sales: 'M5 3h10v14l-2.5-1.5L10 17l-2.5-1.5L5 17zM8 7h4M8 10.5h4',
  purchases: 'M3 4h2l2 9h8l2-6.5H6M8 16.5h.01M14 16.5h.01',
  bank: 'M3 8l7-4 7 4M4 8h12M5.5 8v6M10 8v6M14.5 8v6M3.5 16.5h13',
  box: 'M3.5 6.5 10 3l6.5 3.5v7L10 17l-6.5-3.5zM3.5 6.5 10 10l6.5-3.5M10 10v7',
  folder: 'M3 5.5h5l1.5 2H17V16H3z',
  people: 'M7.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 16c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M13 9a2 2 0 1 0 0-4M14 12c1.8.3 3 1.7 3 4',
  chart: 'M4 16.500V10M10 16.500V4M16 16.500V7.500',
  book: 'M10 5.500C8.500 4 6 3.800 3.500 4v11.500c2.500-.2 5 0 6.500 1.500 1.500-1.500 4-1.700 6.500-1.500V4C14 3.800 11.500 4 10 5.500zM10 5.500V17',
  gear: 'M4 6h7M15 6h1M4 14h1M9 14h7M13 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  till: 'M4 9h12v7H4zM6 9V4h8v5M7 12h.01M10 12h.01M13 12h.01M7 14h6',
  chat: 'M4 4h12v9H9.5L6 16v-3H4zM7 7.5h6M7 10h4',
  search: 'M9 14.500a5.500 5.500 0 1 0 0-11 5.500 5.500 0 0 0 0 11zM13 13l4 4',
  plus: 'M10 4v12M4 10h12',
  more: 'M3.500 6h13M3.500 10h13M3.500 14h13',
};
export const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);
