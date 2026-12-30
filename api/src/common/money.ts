import Decimal from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };

export const dec = (v: Decimal.Value) => new Decimal(v);
export const round2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const str = (v: Decimal) => v.toFixed(2);
export const sum = (vs: Decimal.Value[]) => vs.reduce<Decimal>((a, b) => a.plus(b), new Decimal(0));

/** Price excludes tax: used on invoice and bill lines. */
export function lineAmounts(quantity: string, unitPrice: string, ratePercent: string, discountPercent = '0') {
  const net = round2(dec(quantity).times(unitPrice).times(dec(100).minus(discountPercent)).div(100));
  return { net, tax: round2(net.times(ratePercent).div(100)) };
}

/** Amount includes tax: used on expenses, where you enter what you actually paid. */
export function splitInclusive(total: string, ratePercent: string) {
  const net = round2(dec(total).div(dec(ratePercent).div(100).plus(1)));
  return { net, tax: dec(total).minus(net) };
}
/** With commas, for people to read. Never for sums. */
export const money = (v: string) =>
  dec(v)
    .toFixed(2)
    .replace(/\B(?=(\d{3})+\.)/g, ',');
