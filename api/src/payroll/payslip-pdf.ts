import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { dec } from '../common/money';
import { logoFile } from '../common/cloudinary';
import { drawLogo, money } from '../mail/pdf';

const FONTS = join(__dirname, '../../assets');
export async function payslipPdf(org: any, run: any, s: any): Promise<Buffer> {
  const logo = await logoFile(org);
  const pdf = new PDFDocument({ size: 'A4', margin: 50, info: { Title: 'Payslip', Author: org.name } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((ok, fail) => {
    pdf.on('data', (c) => chunks.push(c));
    pdf.on('end', () => ok(Buffer.concat(chunks)));
    pdf.on('error', fail);
  });
  pdf.registerFont('r', join(FONTS, 'Regular.ttf'));
  pdf.registerFont('b', join(FONTS, 'Bold.ttf'));
  const L = 50,
    R = 545,
    e = s.employee,
    month = new Date(`${run.period}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const text = (t: string, x: number, y: number, o: any = {}) => {
    const { font = 'r', size = 10, color = '#1a1d2e', ...rest } = o;
    pdf.font(font).fontSize(size).fillColor(color).text(t, x, y, rest);
    return pdf.y;
  };
  let y = text(org.name, L, logo ? 50 + drawLogo(pdf, logo, L, 50) : 50, { font: 'b', size: 16, color: '#1c2250', width: 300 });
  let ry = text('Payslip', 350, 50, { font: 'b', size: 16, width: 195, align: 'right' });
  ry = text(month, 350, ry, { width: 195, align: 'right' });
  if (run.status !== 'posted')
    ry = text(run.status === 'draft' ? 'DRAFT' : 'VOID', 350, ry, { width: 195, align: 'right', font: 'b', color: '#b3261e' });
  if (org.tax_pin) y = text(`PIN ${org.tax_pin}`, L, y, { color: '#5b6078' });
  y = Math.max(y, ry) + 18;
  const facts = [
    ['Name', e.name],
    ['Staff number', e.staff_no],
    ['Job', e.job_title],
    ['KRA PIN', e.kra_pin],
    ['NSSF number', e.nssf_no],
    ['SHA number', e.sha_no],
  ].filter(([, v]) => v);
  facts.forEach(([k, v], i) => {
    const x = i % 2 ? 300 : L,
      at = y + Math.floor(i / 2) * 17;
    text(k, x, at, { color: '#5b6078', width: 80 });
    text(v, x + 85, at, { width: 160, height: 14, ellipsis: true });
  });
  y += Math.ceil(facts.length / 2) * 17 + 14;
  const row = (k: string, v: string, font = 'r') => {
    if (y > 760) {
      pdf.addPage();
      y = 50;
    }
    const end = text(k, L, y, { font, width: 340 });
    text(money(v), 400, y, { font, width: 145, align: 'right' });
    y = end + 5;
  };
  const rule = () => {
    pdf.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor('#1a1d2e').stroke();
    y += 6;
  };
  const head = (t: string) => {
    y += 10;
    y = text(t, L, y, { font: 'b', size: 11 }) + 4;
  };
  const items = (k: string, minus = false) =>
    s.items.filter((i: any) => i.kind === k).forEach((i: any) => row(i.name, minus ? `-${i.amount}` : i.amount));
  head('Earnings');
  row('Basic pay', s.basic);
  items('earning');
  items('absence', true);
  rule();
  row('Gross pay', s.gross, 'b');
  head('Deductions');
  row('NSSF', s.nssf);
  row('SHIF', s.shif);
  row('Affordable Housing Levy', s.ahl);
  items('pension');
  row('PAYE', s.paye);
  items('deduction');
  rule();
  row('Total deductions', dec(s.nssf).plus(s.shif).plus(s.ahl).plus(s.pension).plus(s.paye).plus(s.deductions).toFixed(2), 'b');
  if (!dec(s.reimbursed).isZero()) {
    head('Refunds of expenses');
    items('reimbursement');
  }
  y += 8;
  rule();
  row(`Net pay ${org.currency}`, s.net, 'b');
  rule();
  head('How PAYE was worked out');
  if (!dec(s.exempt ?? 0).isZero()) row('Tax-free part, for disability', s.exempt);
  row('Taxable pay', s.taxable);
  row('Tax before relief', s.tax);
  row('Relief', s.relief);
  head('Paid by your employer on top');
  row('NSSF', s.employer_nssf);
  row('Affordable Housing Levy', s.employer_ahl);
  row('NITA levy', s.nita);
  pdf.end();
  return done;
}
