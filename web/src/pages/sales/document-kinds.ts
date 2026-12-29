export type Kind = 'invoice' | 'bill' | 'quote' | 'credit_note' | 'order' | 'supplier_credit';
/** Kinds that deal with a supplier. */
export const BUYING: string[] = ['bill', 'order', 'supplier_credit'];
/** Kinds that take money off what someone owes. */
export const CREDITS: string[] = ['credit_note', 'supplier_credit'];
export const PATH: Record<Kind, string> = {
  invoice: '/invoices',
  bill: '/bills',
  quote: '/quotes',
  credit_note: '/credit-notes',
  order: '/orders',
  supplier_credit: '/supplier-credits',
};
/** The words each kind of document uses. */
export const T: Record<
  Kind,
  {
    one: string;
    many: string;
    contact: string;
    contacts: 'customer' | 'supplier';
    post: string;
    saved: string;
    empty: string;
    due: string;
    left: string;
  }
> = {
  invoice: {
    one: 'invoice',
    many: 'Invoices',
    contact: 'Customer',
    contacts: 'customer',
    post: 'Post',
    saved: 'Posting writes the invoice to your books. After that it can be voided, but not edited.',
    empty: 'No invoices here yet. Create one to start tracking what customers owe you.',
    due: 'Due',
    left: 'Left to pay',
  },
  bill: {
    one: 'bill',
    many: 'Bills',
    contact: 'Supplier',
    contacts: 'supplier',
    post: 'Post',
    saved: 'Posting writes the bill to your books. After that it can be voided, but not edited.',
    empty: 'No bills here yet. Add one when a supplier asks you to pay later.',
    due: 'Due',
    left: 'Left to pay',
  },
  quote: {
    one: 'quote',
    many: 'Quotes',
    contact: 'Customer',
    contacts: 'customer',
    post: 'Issue',
    saved: 'Issuing gives the quote a number so you can send it. Quotes never affect your books.',
    empty: 'No quotes here yet. Send one before starting work, then turn it into an invoice when the customer agrees.',
    due: 'Valid until',
    left: '',
  },
  credit_note: {
    one: 'credit note',
    many: 'Credit notes',
    contact: 'Customer',
    contacts: 'customer',
    post: 'Post',
    saved: 'Posting takes this amount off your income and VAT, and off what the customer owes.',
    empty: 'No credit notes here yet. Create one from an invoice when goods come back or a customer was charged too much.',
    due: '',
    left: 'Left to use',
  },
  order: {
    one: 'purchase order',
    many: 'Purchase orders',
    contact: 'Supplier',
    contacts: 'supplier',
    post: 'Issue',
    saved: 'Issuing gives the order an LPO number so you can send it. Orders never affect your books.',
    empty: 'No purchase orders here yet. Send one to a supplier, then turn it into a bill when the goods arrive.',
    due: 'Needed by',
    left: '',
  },
  supplier_credit: {
    one: 'supplier credit',
    many: 'Supplier credits',
    contact: 'Supplier',
    contacts: 'supplier',
    post: 'Post',
    saved: 'Posting takes this amount off your costs and VAT, and off what you owe the supplier.',
    empty: 'No supplier credits here yet. Create one from a bill when you send goods back or were charged too much.',
    due: '',
    left: 'Left to use',
  },
};
export const FILTERS: Record<Kind, [string, string][]> = {
  invoice: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['open', 'Unpaid'],
    ['overdue', 'Overdue'],
    ['paid', 'Paid'],
    ['void', 'Void'],
  ],
  bill: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['open', 'Unpaid'],
    ['overdue', 'Overdue'],
    ['paid', 'Paid'],
    ['void', 'Void'],
  ],
  quote: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['issued', 'Waiting'],
    ['expired', 'Expired'],
    ['accepted', 'Accepted'],
    ['declined', 'Declined'],
  ],
  credit_note: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['open', 'Not fully used'],
    ['paid', 'Used'],
    ['void', 'Void'],
  ],
  supplier_credit: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['open', 'Not fully used'],
    ['paid', 'Used'],
    ['void', 'Void'],
  ],
  order: [
    ['', 'All'],
    ['draft', 'Drafts'],
    ['issued', 'Ordered'],
    ['accepted', 'Billed'],
    ['declined', 'Cancelled'],
  ],
};
export const some = (v: string) => /[1-9]/.test(v);
