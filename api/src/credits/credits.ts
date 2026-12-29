import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { areaOf, need, Needs } from '../common/access';
import { Org, Zod, zDate, zId, zMoney, zVoid } from '../common/http';
import { dec, Decimal, round2, str } from '../common/money';
import { audit, Ctx, Db, Tx } from '../db/db.service';

const Apply = z.object({
  creditId: zId,
  invoiceId: zId,
  date: zDate,
  amount: zMoney.refine((a) => Number(a) > 0, 'Must be more than zero'),
});

@Injectable()
export class Credits {
  private async lockBoth(tx: Tx, creditId: string, invoiceId: string) {
    const rows = (await tx.query('SELECT * FROM documents WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[creditId, invoiceId]])).rows;
    return { credit: rows.find((r) => r.id === creditId), invoice: rows.find((r) => r.id === invoiceId) };
  }

  async apply(tx: Tx, ctx: Ctx, b: z.infer<typeof Apply>) {
    const { credit, invoice } = await this.lockBoth(tx, b.creditId, b.invoiceId);
    const pair = `${credit?.kind}>${invoice?.kind}`;
    if (!['credit_note>invoice', 'supplier_credit>bill'].includes(pair) || credit.contact_id !== invoice.contact_id)
      throw new BadRequestException('Choose a credit note and an invoice for the same customer, or a supplier credit and a bill.');
    need(ctx, areaOf(credit.kind), 'edit');
    if (credit.status !== 'posted' || invoice.status !== 'posted') throw new ConflictException('Both must be posted first.');
    if (b.date < credit.issue_date || b.date < invoice.issue_date)
      throw new BadRequestException('The date cannot be before either document was issued.');
    for (const d of [credit, invoice]) {
      const left = dec(d.total).minus(d.amount_paid);
      if (left.lessThan(b.amount)) throw new ConflictException(`${d.number} has only ${str(left)} left.`);
    }
    if (credit.currency !== invoice.currency || !dec(credit.fx_rate).equals(invoice.fx_rate))
      throw new BadRequestException('Both must use the same currency and exchange rate.');
    const room = [credit, invoice].map((d) => dec(d.base_total).minus(d.base_paid)),
      closes = [credit, invoice].findIndex((d) => dec(d.total).minus(d.amount_paid).equals(b.amount));
    const base = str(Decimal.min(...room, closes >= 0 ? room[closes] : round2(dec(b.amount).times(credit.fx_rate))));
    const {
      rows: [a],
    } = await tx.query(
      'INSERT INTO credit_applications (org_id, credit_id, invoice_id, amount, applied_on, created_by, base_amount) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [ctx.orgId, b.creditId, b.invoiceId, b.amount, b.date, ctx.userId, base],
    );
    await tx.query('UPDATE documents SET amount_paid = amount_paid + $2, base_paid = base_paid + $3 WHERE id = ANY($1)', [
      [b.creditId, b.invoiceId],
      b.amount,
      base,
    ]);
    await audit(tx, ctx, 'used', credit.kind.replace('_', ' '), b.creditId, {
      number: `${credit.number} on ${invoice.number}`,
      amount: b.amount,
    });
    return a;
  }

  async remove(tx: Tx, ctx: Ctx, id: string, date: string) {
    const find = async () => (await tx.query('SELECT * FROM credit_applications WHERE id = $1', [id])).rows[0];
    const before = await find();
    if (!before) throw new NotFoundException('Not found.');
    const { credit } = await this.lockBoth(tx, before.credit_id, before.invoice_id);
    need(ctx, areaOf(credit.kind), 'edit');
    const a = await find(); // read again, now that nobody else can change it
    if (a.removed_on) throw new ConflictException('This was already undone.');
    if (date < a.applied_on) throw new BadRequestException(`The date cannot be before the credit was used (${a.applied_on}).`);
    await tx.query('UPDATE credit_applications SET removed_on = $2 WHERE id = $1', [id, date]);
    await tx.query('UPDATE documents SET amount_paid = amount_paid - $2, base_paid = base_paid - $3 WHERE id = ANY($1)', [
      [a.credit_id, a.invoice_id],
      a.amount,
      a.base_amount,
    ]);
    await audit(tx, ctx, 'undid use of', credit.kind.replace('_', ' '), a.credit_id);
    return { id };
  }
}

@Needs('sales', 'purchases')
@Controller('credits')
export class CreditsController {
  constructor(
    private readonly db: Db,
    private readonly credits: Credits,
  ) {}
  @Post()
  apply(@Org() ctx: Ctx, @Body(new Zod(Apply)) b: z.infer<typeof Apply>) {
    return this.db.run(ctx, (tx) => this.credits.apply(tx, ctx, b));
  }
  @Post(':id/remove')
  remove(@Org() ctx: Ctx, @Param('id', ParseUUIDPipe) id: string, @Body(new Zod(zVoid)) b: z.infer<typeof zVoid>) {
    return this.db.run(ctx, (tx) => this.credits.remove(tx, ctx, id, b.date));
  }
}
