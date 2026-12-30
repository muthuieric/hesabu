import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { logoFile } from '../common/cloudinary';
import { dec, money } from '../common/money';
export { money };
import { LABEL } from '../documents/documents';

const FONTS = join(__dirname, '../../assets');
const INK = '#1a1d2e',
  MUTED = '#5b6078',
  LINE = '#c9cddc',
  BRAND = '#1c2250';
const L = 50,
  R = 545,
  W = R - L,
  BOTTOM = 770;

/** Fits the logo in a box, and says how much room it took. A picture that cannot be read is left out. */
export function drawLogo(pdf: PDFKit.PDFDocument, file: Buffer, x: number, y: number) {
  try {
    const i = (pdf as any).openImage(file),
      scale = Math.min(190 / i.width, 56 / i.height, 1);
    pdf.image(i, x, y, { width: i.width * scale });
    return i.height * scale + 12;
  } catch {
    return 0;
  }
}
const plain = (v: string) => dec(v).toString();
export const longDate = (s: string) =>
  new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Draws an invoice, quote or credit note on A4. */
export async function documentPdf(org: any, d: any): Promise<Buffer> {
  const k = d.etims?.status === 'accepted' ? d.etims : null;
  const qr = k && (await QRCode.toBuffer(k.qr_url, { margin: 0, width: 300 }));
  const pdf = new PDFDocument({
    size: 'A4',
    margins: { top: 50, left: L, right: 50, bottom: 40 },
    bufferPages: true,
    info: { Title: `${LABEL[d.kind as keyof typeof LABEL]} ${d.number ?? 'draft'}`, Author: org.name },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, fail) => {
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => ok(Buffer.concat(chunks)));
    pdf.on('error', fail);
  });
  pdf.registerFont('r', join(FONTS, 'Regular.ttf'));
  pdf.registerFont('b', join(FONTS, 'Bold.ttf'));
  const text = (
    s: string,
    x: number,
    y: number,
    o: PDFKit.Mixins.TextOptions & { font?: 'r' | 'b'; size?: number; color?: string } = {},
  ) => {
    const { font = 'r', size = 10, color = INK, ...rest } = o;
    pdf.font(font).fontSize(size).fillColor(color).text(s, x, y, rest);
    return pdf.y;
  };
  const rule = (y: number, x = L, color = LINE, w = 0.75) => pdf.moveTo(x, y).lineTo(R, y).lineWidth(w).strokeColor(color).stroke();

  const logo = await logoFile(org),
    top = logo ? 50 + drawLogo(pdf, logo, L, 50) : 50;
  let y = text(org.name, L, top, { font: 'b', size: 16, width: 280, color: BRAND });
  for (const s of [org.address, org.phone, org.email, org.tax_pin && `PIN ${org.tax_pin}`].filter(Boolean))
    y = text(s, L, y + 1, { width: 280, color: MUTED });
  let ry = text(LABEL[d.kind as keyof typeof LABEL], 340, 50, { font: 'b', size: 16, width: 205, align: 'right' });
  ry = text(d.number ?? 'Draft', 340, ry + 1, { width: 205, align: 'right' });
  if (d.status === 'void') ry = text('VOID', 340, ry + 2, { font: 'b', size: 14, width: 205, align: 'right', color: '#b3261e' });

  y = Math.max(y, ry) + 26;
  text(d.kind === 'quote' ? 'Prepared for' : d.kind === 'credit_note' ? 'Credit to' : d.kind === 'order' ? 'Supplier' : 'Bill to', L, y, {
    color: MUTED,
    size: 9,
  });
  let cy = text(d.contact, L, y + 13, { font: 'b', width: 250 });
  for (const s of [d.address, d.tax_pin && `PIN ${d.tax_pin}`].filter(Boolean)) cy = text(s, L, cy + 1, { width: 250 });
  const facts: [string, string][] = [['Date', longDate(d.issue_date)]];
  if (d.kind === 'invoice') facts.push(['Due', longDate(d.due_date)]);
  if (d.kind === 'order') facts.push(['Needed by', longDate(d.due_date)]);
  if (d.kind === 'quote') facts.push(['Valid until', longDate(d.due_date)]);
  if (d.kind === 'credit_note' && d.source_number) facts.push(['For invoice', d.source_number]);
  if (d.reference) facts.push(['Reference', d.reference]);
  let fy = y;
  for (const [k, v] of facts) {
    text(k, 340, fy, { color: MUTED, width: 75 });
    fy = Math.max(pdf.y, text(v, 415, fy, { width: 130, align: 'right' })) + 3;
  }

  y = Math.max(cy, fy) + 24;
  const cols = [
    { x: L, w: 215 },
    { x: 270, w: 50 },
    { x: 325, w: 80 },
    { x: 410, w: 40 },
    { x: 455, w: 90 },
  ];
  const row = (cells: string[], at: number, font: 'r' | 'b', color = INK) => {
    let end = at;
    cells.forEach((c, i) => {
      end = Math.max(end, text(c, cols[i].x, at, { width: cols[i].w, align: i ? 'right' : 'left', font, color, size: 9.5 }));
    });
    return end;
  };
  const head = () => {
    y = row(['Description', 'Quantity', 'Price', 'VAT', 'Amount'], y, 'b', MUTED) + 5; // a discount is written under the description, where it needs no column
    rule(y, L, INK);
    y += 7;
  };
  const room = (h: number, withHead = false) => {
    if (y + h > BOTTOM) {
      pdf.addPage();
      y = 50;
      if (withHead) head();
    }
  };
  head();
  for (const x of d.lines) {
    const off = dec(x.discount_percent ?? 0),
      l = off.isZero() ? x : { ...x, description: `${x.description}\nLess ${off.toString()}% discount` };
    pdf.font('r').fontSize(9.5);
    room(Math.min(pdf.heightOfString(l.description, { width: cols[0].w }) + 12, 600), true);
    y = row([l.description, plain(l.quantity), money(l.unit_price), `${plain(l.tax_rate)}%`, money(l.net)], y, 'r') + 5;
    rule(y);
    y += 7;
  }
  room(110);
  y += 6;
  const total = (k: string, v: string, font: 'r' | 'b' = 'r') => {
    text(k, 325, y, { font, width: 110 });
    y = text(money(v), 435, y, { font, width: 110, align: 'right' }) + 5;
  };
  total('Subtotal', d.subtotal);
  total('VAT', d.tax_total);
  rule(y, 325, INK);
  y += 6;
  total(`Total ${d.currency}`, d.total, 'b');
  rule(y, 325, INK);
  rule(y + 2.5, 325, INK);
  y += 12;
  if (d.deposit_total) total(`Deposit to start, ${d.deposit?.percent ?? d.deposit_percent}%`, d.deposit_total);
  if (d.kind === 'invoice' && d.status === 'posted' && !dec(d.amount_paid).isZero()) {
    total('Paid or credited', d.amount_paid);
    total('Left to pay', d.balance, 'b');
  }

  if (d.currency !== org.currency && d.base_total)
    y =
      text(`Equal to ${org.currency} ${money(d.base_total)} at ${plain(d.fx_rate)} per ${d.currency}`, 250, y, {
        size: 9,
        color: MUTED,
        width: 295,
        align: 'right',
      }) + 4;

  for (const [title, body] of [
    ['How to pay', d.kind === 'invoice' && d.status !== 'void' ? org.payment_details : null],
    ['Notes', d.notes],
  ]) {
    if (!body) continue;
    pdf.font('r').fontSize(10);
    room(Math.min(pdf.heightOfString(body, { width: W }) + 34, 600));
    y = text(title, L, y + 14, { font: 'b' });
    y = text(body, L, y + 2, { width: W });
  }
  if (k && qr) {
    room(120);
    y += 20;
    rule(y);
    y += 10;
    pdf.image(qr, L, y, { width: 84 });
    const dash = (s: string) => s.replace(/(.{4})(?=.)/g, '$1-');
    const t = String(k.signed_at ?? ''),
      when = /^\d{14}$/.test(t)
        ? `${t.slice(6, 8)}/${t.slice(4, 6)}/${t.slice(0, 4)} ${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}`
        : t;
    let ky = text(k.environment === 'production' ? 'KRA eTIMS' : 'KRA eTIMS TEST, not a tax invoice', 150, y, { font: 'b', width: 395 });
    for (const [a, b] of [
      ['SCU ID', k.scu_id],
      ['CU invoice number', `${k.scu_id ?? ''}/${k.receipt_no}`],
      ['Date', when],
      ['Internal data', dash(k.internal_data ?? '')],
      ['Receipt signature', dash(k.signature)],
    ])
      ky = text(`${a}: ${b ?? ''}`, 150, ky + 2, { size: 9, width: 395 });
  } else if (d.etims) {
    room(30);
    y = text('Waiting for KRA eTIMS details.', L, y + 14, { color: MUTED });
  }
  const pages = pdf.bufferedPageRange().count;
  if (pages > 1)
    for (let i = 0; i < pages; i++) {
      pdf.switchToPage(i);
      text(`${d.number ?? 'Draft'}, page ${i + 1} of ${pages}`, L, 782, {
        size: 8,
        color: MUTED,
        width: W,
        align: 'right',
        lineBreak: false,
      });
    }
  pdf.end();
  return done;
}
