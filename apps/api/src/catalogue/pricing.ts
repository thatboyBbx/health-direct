import { Prisma } from '@prisma/client';
import { prisma, Tx } from '../common/prisma';

/** Today's price for each pack. A price set for one site wins over the price for every site. */
export async function currentPrices(packIds: string[], siteId?: string, tx: Tx = prisma) {
  const prices = await tx.productPrice.findMany({
    where: { packId: { in: packIds }, status: 'APPROVED', effectiveFrom: { lte: new Date() }, OR: [{ siteId: null }, ...(siteId ? [{ siteId }] : [])] },
    orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }],
  });
  const result = new Map<string, Prisma.Decimal>(), specific = new Set<string>();
  for (const price of prices) {
    if (price.siteId) { specific.add(price.packId); result.set(price.packId, price.amount); }
    else if (!specific.has(price.packId)) result.set(price.packId, price.amount);
  }
  return result;
}
/** Latest rate for each non-dollar currency, as units per US dollar. */
export async function currentRates(tx: Tx = prisma) {
  const rates = await tx.exchangeRate.findMany({ distinct: ['currency'], orderBy: [{ currency: 'asc' }, { createdAt: 'desc' }], include: { setBy: { select: { name: true } } } });
  return rates;
}
