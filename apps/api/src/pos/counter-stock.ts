import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Me } from '../common/access';
import { prisma, Tx } from '../common/prisma';
import { today } from '../common/validate';
import { Dispensed, dispenseStock, reverseDispensing } from '../dispensing-bridge';

/**
 * The only door between the counter (till and dispensary) and the stock system.
 * Only product ids, quantities and our own reference go through it: never a patient, a prescription or free text, because warehouse staff can read what arrives.
 */
type Want = { productId: string; quantity: number; name: string };
const at = (me: Me, siteId: string) => ({ id: me.id, branchId: siteId });

export const handOver = (tx: Tx, me: Me, siteId: string, reference: string, lines: { productId: string; quantity: number }[]) => dispenseStock(tx, at(me, siteId), { reference, lines: lines.map(({ productId, quantity }) => ({ productId, quantity })) });
export const takeBack = (tx: Tx, me: Me, siteId: string, saleReference: string, reference: string, reason: 'Refunded before leaving the counter' | 'Delivery came back', lines?: { batchId: string; quantity: number }[]) => reverseDispensing(tx, at(me, siteId), saleReference, { reference, reason, lines });

/** Reads one earlier hand-over. The guide offers this as GET /dispensing/sales/:reference. */
export async function dispensed(tx: Tx, branchId: string, reference: string) { const d = await tx.dispensing.findUniqueOrThrow({ where: { branchId_reference: { branchId, reference } }, include: { lines: { orderBy: { batchId: 'asc' } } } }); return { id: d.id, lines: d.lines }; }

/** Units on the shelf now, for each product. A look, not a promise: the bridge checks again when the sale is made. */
export async function onShelf(siteId: string, productIds: string[], tx: Tx = prisma) {
  const rows = await tx.stockBalance.findMany({ where: { siteId, status: 'AVAILABLE', onHand: { gt: 0 }, batch: { productId: { in: productIds }, expiryDate: { gte: today() } } }, select: { onHand: true, reserved: true, batch: { select: { productId: true } } } });
  const result: Record<string, number> = Object.fromEntries(productIds.map(id => [id, 0]));
  for (const r of rows) result[r.batch.productId] += r.onHand - r.reserved;
  return result;
}
export async function checkShelf(tx: Tx, siteId: string, wants: Want[]) {
  const have = await onShelf(siteId, wants.map(w => w.productId), tx);
  for (const w of wants) if (have[w.productId] < w.quantity) throw new ConflictException(`Not enough ${w.name} in stock: ${have[w.productId]} available, ${w.quantity} needed.`);
}
/** Shares the batches that were handed over between the lines of a receipt, with what each cost us. */
export async function batchesFor(tx: Tx, given: Dispensed) {
  const costs = new Map((await tx.stockBatch.findMany({ where: { id: { in: given.lines.map(l => l.batchId) } }, select: { id: true, unitCost: true } })).map(b => [b.id, b.unitCost])), pool = given.lines.map(l => ({ ...l, left: l.quantity }));
  return (productId: string, quantity: number) => { const picks: { batchId: string; quantity: number; unitCost: Prisma.Decimal | null }[] = []; let need = quantity; for (const b of pool.filter(x => x.productId === productId)) { const take = Math.min(need, b.left); if (take) { b.left -= take; need -= take; picks.push({ batchId: b.batchId, quantity: take, unitCost: costs.get(b.batchId) ?? null }); } } return picks; };
}
/** Which batches of a receipt can still go back on the shelf. */
export function stillOut(given: { lines: { batchId: string; productId: string; quantity: number; reversed: number }[] }, productId: string, quantity: number) { const lines: { batchId: string; quantity: number }[] = []; let need = quantity; for (const l of given.lines.filter(x => x.productId === productId)) { const take = Math.min(need, l.quantity - l.reversed); if (take) { need -= take; lines.push({ batchId: l.batchId, quantity: take }); l.reversed += take; } } return lines; }
