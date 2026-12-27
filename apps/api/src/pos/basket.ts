import { BadRequestException, ConflictException } from '@nestjs/common';
import { AmountType, Prisma, SupplyCategory } from '@prisma/client';
import { currentPrices } from '../catalogue/pricing';
import { Tx } from '../common/prisma';
import { decimal, Input, int, list, oneOf, str, unique } from '../common/validate';

/** Categories that need a prescription, and those that only a pharmacist may supply. Together they are the dispensary. */
export const PRESCRIPTION_ONLY: SupplyCategory[] = ['PRESCRIPTION', 'PRESCRIPTION_10', 'SPECIAL_RESTRICTED', 'DANGEROUS_DRUG'];
export const DISPENSARY: SupplyCategory[] = ['PHARMACIST_INITIATED', ...PRESCRIPTION_ONLY];
export const OVER_THE_COUNTER: SupplyCategory[] = ['HOUSEHOLD_REMEDY', 'PHARMACY_MEDICINE'];

export type Money = Prisma.Decimal;
export const zero = new Prisma.Decimal(0), cents = (value: Money) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP), sum = (values: Money[]) => values.reduce((a, b) => a.add(b), zero);
export type Amount = { type: AmountType; value: Money };
export type BasketLine = { packId: string; packs: number };

export const readLines = (value: unknown) => {
  const lines = list(value, 'items', 1, 100).map(l => ({ packId: str(l.packId, 'Item'), packs: int(l.packs, 'Quantity', 1, 10_000), raw: l }));
  unique(lines.map(l => l.packId), 'Combine repeated items into one line.');
  return lines;
};
export function readAmount(value: Input | null | undefined, label: string): Amount | null {
  if (!value) return null;
  const type = oneOf(value.type, Object.values(AmountType), `${label} type`), amount = decimal(value.value, label, 2, '0.01');
  if (type === 'PERCENT' && amount.gt(100)) throw new BadRequestException(`${label} cannot be more than 100%.`);
  return { type, value: amount };
}
const share = (amount: Amount, base: Money) => amount.type === 'PERCENT' ? cents(base.mul(amount.value).div(100)) : Prisma.Decimal.min(amount.value, base);

/** How a medical aid pays: a share of the covered items, or a fixed amount per pack. Either can stop at a maximum. */
export type AidTerms = { covered: Set<string>; amount: Amount | null; fixed: Map<string, Money>; max: Money | null };

/** Prices a basket at today's prices: discount is spread over the lines, then VAT and the medical aid share are worked out. */
export async function priceBasket(tx: Tx, siteId: string, basket: BasketLine[], discount: Amount | null, aid?: AidTerms | null) {
  const packs = new Map((await tx.productPack.findMany({ where: { id: { in: basket.map(b => b.packId) }, isActive: true, product: { isActive: true } }, include: { product: { include: { taxCategory: true } } } })).map(p => [p.id, p]));
  const prices = await currentPrices([...packs.keys()], siteId, tx);
  const found = basket.map(({ packId, packs: count }) => {
    const pack = packs.get(packId); if (!pack) throw new ConflictException('An item in this sale is no longer sold.');
    const { product } = pack, name = `${product.name} ${product.strength}`.trim(), price = prices.get(packId);
    if (product.supplyCategory === 'UNCLASSIFIED') throw new ConflictException(`${name} cannot be sold until a pharmacist sets its supply category.`);
    if (!product.taxCategory) throw new ConflictException(`${name} cannot be sold until its tax category is set.`);
    if (!price) throw new ConflictException(`${name}, ${pack.name} has no approved price.`);
    return { productId: product.id, packId, name, supplyCategory: product.supplyCategory, description: `${name}${product.brandName ? ` (${product.brandName})` : ''}, ${pack.name}`, packs: count, quantity: count * pack.unitsPerPack, packPrice: price, tax: product.taxCategory, gross: price.mul(count) };
  });
  const subtotal = sum(found.map(l => l.gross));
  if (discount?.type === 'AMOUNT' && discount.value.gt(subtotal)) throw new BadRequestException('The discount is more than the sale.');
  const off = discount ? share(discount, subtotal) : zero;
  let run = zero, given = zero;
  const priced = found.map(({ gross, tax, ...l }) => {
    run = run.add(gross); const soFar = cents(run.mul(off).div(subtotal)), lineDiscount = soFar.sub(given); given = soFar;
    const lineTotal = gross.sub(lineDiscount);
    return { ...l, discount: lineDiscount, lineTotal, taxCategoryId: tax.id, taxPercent: tax.ratePercent, tax: cents(lineTotal.mul(tax.ratePercent).div(tax.ratePercent.add(100))) };
  });
  const total = subtotal.sub(off), covered = sum(priced.filter(l => aid?.covered.has(l.packId)).map(l => l.lineTotal)), weigh = (l: (typeof priced)[number]) => !aid?.covered.has(l.packId) ? zero : aid.amount ? l.lineTotal : Prisma.Decimal.min((aid.fixed.get(l.packId) || zero).mul(l.packs), l.lineTotal);
  const weights = sum(priced.map(weigh)), beforeCap = !aid ? zero : aid.amount ? share(aid.amount, covered) : weights, aidUsd = aid?.max ? Prisma.Decimal.min(beforeCap, aid.max) : beforeCap;
  let coveredRun = zero, aidGiven = zero;
  const lines = priced.map(l => {
    if (weigh(l).eq(0)) return { ...l, aidUsd: zero };
    coveredRun = coveredRun.add(weigh(l)); const soFar = cents(coveredRun.mul(aidUsd).div(weights)), part = soFar.sub(aidGiven); aidGiven = soFar;
    return { ...l, aidUsd: part };
  });
  return { lines, subtotal, discount: off, total, tax: sum(lines.map(l => l.tax)), aidUsd, dispensary: lines.filter(l => DISPENSARY.includes(l.supplyCategory)) };
}
export type Basket = Awaited<ReturnType<typeof priceBasket>>;

/** Why a pharmacist has to see this order before it can be paid. An empty list means the till can go ahead. */
export function reviewReasons(basket: Basket, aidRequested: boolean) {
  return [
    ...(basket.dispensary.length ? [`Dispensary: ${basket.dispensary.map(l => l.name).join(', ')}`] : []),
    ...(basket.discount.gt(0) ? ['A pharmacist must authorise every discount'] : []),
    ...(aidRequested ? ['Paying with medical aid'] : []),
  ];
}
