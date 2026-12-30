import { date, money } from '../../lib/api';

/** What to do, why, where, and whether it is late or wrong. */
export type Job = [string, string, string, boolean?];
export const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
type Late = { overdue: string; overdueCount: number } | null;

/** The things waiting for a person in one business, the most pressing first. Used on Home, and for each business in All businesses. */
export function jobs(t: Record<string, any>, r: Late, p: Late, org: { role: string; features: string[] }): Job[] {
  return (
    [
      t.kra && [
        `${many(t.kra, 'document')} refused by KRA`,
        'Fix it, because later invoices wait',
        org.role === 'owner' ? '/connections' : '/invoices',
        true,
      ],
      t.kra_stock && [`${many(t.kra_stock, 'stock movement')} refused by KRA`, 'See why, and send it again', '/connections', true],
      t.kra_purchases && [
        `${many(t.kra_purchases, 'supplier invoice')} at KRA to check`,
        'Accept the ones that are yours',
        '/kra-invoices',
      ],
      t.taxes?.length > 0 && [
        t.taxes.length === 1 ? `${t.taxes[0].name}, ${t.taxes[0].label}` : many(t.taxes.length, 'tax return') + ' to file',
        t.taxes.length === 1
          ? `${t.taxes[0].late ? 'Was due' : 'Due'} ${date(t.taxes[0].due)}`
          : `First is ${t.taxes[0].name}, due ${date(t.taxes[0].due)}`,
        '/taxes',
        t.taxes[0].late,
      ],
      r?.overdueCount && [`${many(r.overdueCount, 'invoice')} overdue`, `${money(r.overdue)} to collect`, '/invoices?status=overdue', true],
      p?.overdueCount && [`${many(p.overdueCount, 'bill')} overdue`, `${money(p.overdue)} to pay`, '/bills?status=overdue', true],
      t.approvals && [`${many(t.approvals, 'request')} to approve`, 'Someone needs your answer', '/approvals', true],
      t.quotes && [`${many(t.quotes, 'accepted quote')} to invoice`, 'The customer said yes', '/quotes?status=accepted'],
      t.leave && [`${many(t.leave, 'person', 'people')} asked for leave`, 'Approve or decline', '/leave'],
      t.follow_ups && [
        `${many(t.follow_ups, 'follow-up')} due`,
        'Someone you meant to call',
        `/${t.follow_up_kind ?? 'customer'}s?owing=follow`,
      ],
      t.expiring && [
        `${many(t.expiring, 'batch', 'batches')} expired or close to it`,
        'Sell first, or take them off the shelf',
        '/products/places?soon=yes',
      ],
      t.mpesa && [`${many(t.mpesa, 'M-Pesa payment')} without an invoice`, 'Choose what each one is for', '/mpesa'],
      t.cards && [`${many(t.cards, 'card payment')} to look at`, 'Choose what each one is for', '/cards'],
      t.bank && [`${many(t.bank, 'bank line')} to review`, 'Match them to your books', `/banking/${t.bank_account}`],
      t.recurring && [`${many(t.recurring, 'recurring invoice')} not sent`, 'See what went wrong', '/recurring', true],
      t.recurring_costs && [`${many(t.recurring_costs, 'recurring cost')} not recorded`, 'See what went wrong', '/recurring-costs', true],
      t.draft_invoices && [`${many(t.draft_invoices, 'draft invoice')}`, 'Finish and post', '/invoices?status=draft'],
      t.draft_bills && [`${many(t.draft_bills, 'draft bill')}`, 'Finish and post', '/bills?status=draft'],
      t.stock && org.features.includes('stock') && [`${many(t.stock, 'product')} running low`, 'Time to reorder', '/products'],
    ] as (false | 0 | null | [string, string, string, boolean?])[]
  ).filter((x): x is [string, string, string, boolean?] => !!x);
}
