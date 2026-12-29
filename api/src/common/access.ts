import { ForbiddenException, SetMetadata } from '@nestjs/common';
import type { Ctx } from '../db/db.service';

/** What a person can be given access to. Settings, people and connections are always for owners only. */
export const AREAS = ['sales', 'purchases', 'banking', 'stock', 'payroll', 'accounting', 'reports'] as const;
export type Area = (typeof AREAS)[number];
export type Level = 'none' | 'view' | 'edit';
export type Can = Record<Area, Level>;

const all = (level: Level, over: Partial<Can> = {}): Can => ({ ...(Object.fromEntries(AREAS.map((a) => [a, level])) as Can), ...over });
export const ROLES = {
  owner: { name: 'Owner', about: 'Everything, including settings, people and connections.', can: all('edit') },
  accountant: { name: 'Accountant', about: 'All the books and payroll, but not settings or people.', can: all('edit') },
  sales: {
    name: 'Sales',
    about: 'Invoices, quotes, customers and money received. Sees products.',
    can: all('none', { sales: 'edit', stock: 'view' }),
  },
  purchases: {
    name: 'Purchases',
    about: 'Expenses, bills, suppliers and money paid. Sees products.',
    can: all('none', { purchases: 'edit', stock: 'view' }),
  },
  payroll: { name: 'Payroll', about: 'Employees, payslips and taxes to pay. Nothing else.', can: all('none', { payroll: 'edit' }) },
  staff: { name: 'Staff', about: 'Their own hours, leave and payslips. Nothing else of the business.', can: all('none') },
  viewer: { name: 'Viewer', about: 'Sees everything except payroll, and changes nothing.', can: all('view', { payroll: 'none' }) },
} as const;
export type Preset = keyof typeof ROLES;
export type Role = Preset | 'custom';

/** Missing or unknown levels count as no access. */
export const clean = (can: any): Can =>
  Object.fromEntries(AREAS.map((a) => [a, can?.[a] === 'edit' || can?.[a] === 'view' ? can[a] : 'none'])) as Can;
export const rights = (ctx: { role: Role; can?: Can }): Can => (ctx.role === 'custom' ? clean(ctx.can) : ROLES[ctx.role].can);
export const allowed = (ctx: { role: Role; can?: Can }, area: Area, level: 'view' | 'edit' = 'view') => {
  const l = rights(ctx)[area];
  return l === 'edit' || l === level;
};
/** For checks that depend on the record, such as whether a document is an invoice or a bill. */
export function need(ctx: Ctx, area: Area, level: 'view' | 'edit') {
  if (!allowed(ctx, area, level))
    throw new ForbiddenException(allowed(ctx, area) ? 'You have view-only access to this.' : 'Your access does not include this.');
}
export const areaOf = (kind: string): Area =>
  ['bill', 'order', 'supplier_credit', 'supplier', 'made', 'refund_in'].includes(kind) ? 'purchases' : 'sales';

/** Reading needs "view" and anything else needs "edit", in at least one of these areas. */
export const Needs = (...areas: Area[]) => SetMetadata('needs', areas);
/** Anyone in the business. Only for things every screen uses, such as the list of VAT rates. */
export const AnyMember = () => SetMetadata('needs', 'member');
