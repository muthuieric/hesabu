import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { logoFile } from '../common/cloudinary';
import { dec } from '../common/money';
import { drawLogo, longDate, money } from './pdf';

const FONTS = join(__dirname, '../../assets');
const INK = '#1a1d2e',
  MUTED = '#5b6078',
  LINE = '#c9cddc',
  BRAND = '#1c2250';
type Opt = PDFKit.Mixins.TextOptions & { font?: 'r' | 'b'; size?: number; color?: string };
function open(title: string, author: string, layout: 'portrait' | 'landscape' = 'portrait') {
  const pdf = new PDFDocument({
      size: 'A4',
      layout,
      margins: { top: 40, left: 40, right: 40, bottom: 30 },
      bufferPages: true,
      info: { Title: title, Author: author },
    }),
    chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, no) => {
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => ok(Buffer.concat(chunks)));
    pdf.on('error', no);
  });
  pdf.registerFont('r', join(FONTS, 'Regular.ttf'));
  pdf.registerFont('b', join(FONTS, 'Bold.ttf'));
  const text = (s: string, x: number, y: number, o: Opt = {}) => {
    const { font = 'r', size = 10, color = INK, ...rest } = o;
    pdf.font(font).fontSize(size).fillColor(color).text(s, x, y, rest);
    return pdf.y;
  };
  const rule = (y: number, x: number, r: number, color = LINE) => pdf.moveTo(x, y).lineTo(r, y).lineWidth(0.75).strokeColor(color).stroke();
  return { pdf, done, text, rule };
}
async function top(org: any, o: ReturnType<typeof open>, title: string, under: string[], R: number) {
  const logo = await logoFile(org);
  let y = o.text(org.name, 40, logo ? 40 + drawLogo(o.pdf, logo, 40, 40) : 40, { font: 'b', size: 16, width: 280, color: BRAND });
  for (const s of [org.address, org.phone, org.email, org.tax_pin && `PIN ${org.tax_pin}`].filter(Boolean))
    y = o.text(s, 40, y + 1, { width: 280, color: MUTED });
  let r = o.text(title, R - 220, 40, { font: 'b', size: 16, width: 220, align: 'right' });
  for (const s of under) r = o.text(s, R - 220, r + 1, { width: 220, align: 'right' });
  return Math.max(y, r) + 24;
}

/** Goes with the goods. It shows what and how many, but not prices, and has room for the customer to sign. */
export async function deliveryNotePdf(org: any, d: any) {
  const o = open(`Delivery note ${d.number}`, org.name),
    { text, rule, pdf } = o,
    L = 40,
    R = 555;
  let y = await top(
    org,
    o,
    'Delivery note',
    [d.number, longDate(d.issue_date), ...(d.reference ? [`Your reference ${d.reference}`] : [])],
    R,
  );
  text('Deliver to', L, y, { size: 9, color: MUTED });
  y = text(d.contact, L, y + 13, { font: 'b', width: 300 });
  for (const s of [d.address, d.phone].filter(Boolean)) y = text(s, L, y + 1, { width: 300 });
  y += 22;
  const head = () => {
    text('Description', L, y, { font: 'b', size: 9.5, color: MUTED });
    text('Quantity', R - 80, y, { font: 'b', size: 9.5, color: MUTED, width: 80, align: 'right' });
    y += 17;
    rule(y, L, R, INK);
    y += 7;
  };
  head();
  for (const l of d.lines) {
    pdf.font('r').fontSize(10);
    const h = pdf.heightOfString(l.description, { width: 400 });
    if (y + h > 740) {
      pdf.addPage();
      y = 40;
      head();
    }
    text(l.description, L, y, { width: 400 });
    text(dec(l.quantity).toString(), R - 80, y, { width: 80, align: 'right' });
    y += h + 6;
    rule(y, L, R);
    y += 7;
  }
  if (y > 620) {
    pdf.addPage();
    y = 40;
  }
  y = text('Received in good order and condition.', L, y + 26) + 34;
  for (const [i, s] of ['Name', 'Signature or stamp', 'Date'].entries()) {
    const x = L + i * 178;
    rule(y, x, x + 158, INK);
    text(s, x, y + 5, { size: 9, color: MUTED });
  }
  pdf.end();
  return o.done;
}

export async function statementPdf(org: any, s: any, q: { from: string; to: string }) {
  const customer = s.contact.kind === 'customer',
    o = open(`Statement for ${s.contact.name}`, org.name),
    { text, rule, pdf } = o,
    L = 40,
    R = 555;
  let y = await top(org, o, 'Statement', [`${longDate(q.from)} to ${longDate(q.to)}`], R);
  text(customer ? 'Customer' : 'Supplier', L, y, { size: 9, color: MUTED });
  y = text(s.contact.name, L, y + 13, { font: 'b', width: 300 });
  for (const v of [s.contact.address, s.contact.tax_pin && `PIN ${s.contact.tax_pin}`].filter(Boolean))
    y = text(v, L, y + 1, { width: 300 });
  y += 20;
  const row = (c: (string | null)[], font: 'r' | 'b' = 'r', color = INK) => {
    if (y > 770) {
      pdf.addPage();
      y = 40;
    }
    const h = text(c[1] ?? '', 115, y, { font, color, size: 9.5, width: 195 });
    text(c[0] ?? '', L, y, { font, color, size: 9.5, width: 72 });
    [315, 395, 475].forEach((x, i) => text(c[i + 2] ?? '', x, y, { font, color, size: 9.5, width: 80, align: 'right' }));
    y = Math.max(h, y + 13) + 4;
    rule(y, L, R);
    y += 5;
  };
  row(['Date', 'Details', customer ? 'Charged' : 'Billed', 'Paid', `Balance, ${org.currency}`], 'b', MUTED);
  row([longDate(q.from), 'Balance brought forward', null, null, money(s.opening)]);
  for (const r of s.rows) row([longDate(r.date), r.what, r.charged && money(r.charged), r.paid && money(r.paid), money(r.balance)]);
  y = text(customer ? (dec(s.closing).isNegative() ? 'In credit' : 'Balance due') : 'Balance owed', 315, y + 8, { font: 'b', width: 100 });
  text(`${org.currency} ${money(dec(s.closing).abs().toFixed(2))}`, 400, y - 13, { font: 'b', width: 155, align: 'right' });
  rule(y + 4, 315, R, INK);
  rule(y + 6.5, 315, R, INK);
  if (customer && org.payment_details && dec(s.closing).isPositive()) {
    y = text('How to pay', L, y + 24, { font: 'b' });
    text(org.payment_details, L, y + 2, { width: 400 });
  }
  pdf.end();
  return o.done;
}

/** KRA's P9A tax deduction card. Column letters follow the 2025 form. */
export async function p9Pdf(org: any, year: number, e: any) {
  const o = open(`P9 ${year}, ${e.name}`, org.name, 'landscape'),
    { text, rule, pdf } = o,
    L = 28,
    R = 814;
  text('Kenya Revenue Authority, Domestic Taxes Department', L, 26, { font: 'b', size: 11 });
  text(`Tax deduction card (P9A), year ${year}`, L, 41, { size: 11 });
  const facts = [
    ["Employer's name", org.name],
    ["Employer's PIN", org.tax_pin ?? 'Missing'],
    ["Employee's main name", e.surname],
    ["Employee's PIN", e.kra_pin ?? 'Missing'],
    ["Employee's other names", e.others],
    ['Staff number', e.staff_no],
  ];
  facts.forEach(([k, v], i) => {
    const x = i % 2 ? 480 : L,
      y = 64 + Math.floor(i / 2) * 15;
    text(k, x, y, { size: 9, color: MUTED });
    text(v, x + 125, y, { size: 9, font: 'b', width: 240, height: 12, ellipsis: true });
  });
  const heads = [
    ['Month', ''],
    ['Basic pay and cash allowances', 'A'],
    ['Benefits, non-cash', 'B'],
    ['Value of quarters', 'C'],
    ['Total gross pay', 'D'],
    ['30% of A', 'E1'],
    ['Actual pension', 'E2'],
    ['Fixed limit', 'E3'],
    ['Housing Levy', 'F'],
    ['SHIF', 'G'],
    ['Medical fund (PRMF)', 'H'],
    ['Owner-occupied interest', 'I'],
    ['Total deductions', 'J'],
    ['Chargeable pay', 'K'],
    ['Tax charged', 'L'],
    ['Personal relief', 'M'],
    ['Insurance relief', 'N'],
    ['PAYE tax', 'O'],
  ];
  const first = 52,
    w = (R - L - first) / (heads.length - 1),
    at = (i: number) => (i ? L + first + (i - 1) * w : L);
  heads.forEach(([h, k], i) => {
    text(h, at(i), 116, { size: 6.3, width: (i ? w : first) - 3, align: i ? 'right' : 'left', color: MUTED });
    text(k, at(i), 143, { size: 7.5, font: 'b', width: (i ? w : first) - 3, align: i ? 'right' : 'left' });
  });
  let y = 156;
  rule(y - 2, L, R, INK);
  const line = (name: string, c: string[], font: 'r' | 'b' = 'r') => {
    text(name, L, y + 3, { size: 7.5, font });
    c.forEach((v, i) =>
      text(v && dec(v).isZero() ? '0.00' : v ? money(v) : '', at(i + 1) - 4, y + 3, {
        size: 6.6,
        font,
        width: w + 1,
        align: 'right',
        lineBreak: false,
      }),
    );
    y += 18;
    rule(y - 2, L, R);
  };
  for (const m of e.months) line(m.name, m.cells);
  line('Total', e.totals, 'b');
  rule(y - 0.5, L, R, INK);
  y += 12;
  text(`Total chargeable pay (column K): KES ${money(e.totals[12])}`, L, y, { font: 'b', size: 9.5 });
  text(`Total tax (column O): KES ${money(e.totals[16])}`, 420, y, { font: 'b', size: 9.5 });
  y = text(
    'J is the lowest of E1, E2 and E3, plus F, G, H and I. K is D less J. O is L less M and N, and never below zero. The employee uses these totals to file an annual return on iTax by 30 June.',
    L,
    y + 20,
    { size: 8, color: MUTED, width: 640 },
  );
  text('Prepared from posted payrolls. Signed for the employer:', L, y + 24, { size: 9 });
  rule(y + 35, 290, 520, INK);
  pdf.end();
  return o.done;
}
