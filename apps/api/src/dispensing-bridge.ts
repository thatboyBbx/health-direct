/**
 * STAND-IN for the stock system's dispensing bridge. It follows DISPENSING-GUIDE.md: same file name, function names, answers and error codes.
 * When the real bridge arrives, replace this file (see CONNECTING.md). Nothing in the till or the dispensary changes stock in any other way.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Tx } from './common/prisma';
import { today } from './common/validate';
import { lockSite, moveStock } from './stock/ledger';

/** The signed-in employee and the branch they are selling at. */
export type BridgeUser = { id: string; branchId: string };
export type BridgeLine = { productId: string; quantity: number; batchId?: string };
const REFERENCE = /^[A-Za-z0-9_-]{1,64}$/;
const conflict = (code: string, message: string, extra: object = {}) => new ConflictException({ statusCode: 409, code, message, ...extra });
const checked = (reference: string) => { if (!REFERENCE.test(reference)) throw new BadRequestException('References are 1 to 64 letters, numbers, hyphens or underscores.'); return reference; };
const whole = (quantity: number) => { if (!Number.isInteger(quantity) || quantity < 1) throw new BadRequestException('Quantities are whole numbers from 1.'); };

const view = { lines: { include: { product: true, batch: true }, orderBy: { batchId: 'asc' as const } }, reversals: { orderBy: { recordedAt: 'asc' as const } } } satisfies Prisma.DispensingInclude;
const shape = ({ lines, reversals, ...d }: Prisma.DispensingGetPayload<{ include: typeof view }>) => ({
  id: d.id, reference: d.reference, branchId: d.branchId, recordedBy: d.recordedById, recordedAt: d.recordedAt,
  lines: lines.map(l => ({ productId: l.productId, name: l.product.name, strength: l.product.strength, unit: l.product.unit, batchId: l.batchId, batchNumber: l.batch.batchNumber, expiryDate: l.batch.expiryDate.toISOString().slice(0, 10), bin: null as string | null, quantity: l.quantity, reversed: l.reversed })),
  reversals: reversals.map(r => ({ reference: r.reference, reason: r.reason, lines: r.lines as { batchId: string; quantity: number }[], recordedAt: r.recordedAt })),
});
const load = async (tx: Tx, branchId: string, reference: string) => { const d = await tx.dispensing.findUnique({ where: { branchId_reference: { branchId, reference } }, include: view }); return d && shape(d); };
export type Dispensed = NonNullable<Awaited<ReturnType<typeof load>>>;

/** Deducts every line, or none. The same reference with the same lines is only ever deducted once. */
export async function dispenseStock(tx: Tx, user: BridgeUser, input: { reference: string; lines: BridgeLine[] }): Promise<Dispensed & { replayed: boolean }> {
  const reference = checked(input.reference), { branchId } = user, wanted = new Map<string, BridgeLine>();
  if (!input.lines.length) throw new BadRequestException('Add at least one line.');
  for (const l of input.lines) { whole(l.quantity); const key = `${l.productId}|${l.batchId || ''}`; wanted.set(key, { ...l, quantity: l.quantity + (wanted.get(key)?.quantity || 0) }); }
  await lockSite(tx, branchId);
  const earlier = await load(tx, branchId, reference), total = (lines: BridgeLine[], id: string) => lines.filter(l => l.productId === id).reduce((n, l) => n + l.quantity, 0);
  if (earlier) {
    const same = [...input.lines, ...earlier.lines].every(l => total(input.lines, l.productId) === total(earlier.lines, l.productId));
    if (!same) throw conflict('REFERENCE_USED', 'This reference already belongs to another sale.');
    return { ...earlier, replayed: true };
  }
  const taken = new Map<string, { productId: string; quantity: number }>();
  // Chosen batches first, so that the automatic ones do not use them up.
  for (const l of [...wanted.values()].sort((a, b) => Number(!!b.batchId) - Number(!!a.batchId))) {
    const product = await tx.product.findUnique({ where: { id: l.productId } }); if (!product) throw new NotFoundException('Product not found.');
    const balances = await tx.stockBalance.findMany({ where: { siteId: branchId, status: 'AVAILABLE', onHand: { gt: 0 }, ...(l.batchId ? { batchId: l.batchId } : {}), batch: { productId: l.productId, expiryDate: { gte: today() } } }, orderBy: [{ batch: { expiryDate: 'asc' } }, { batchId: 'asc' }] });
    let left = l.quantity;
    for (const b of balances) { const already = taken.get(b.batchId)?.quantity || 0, take = Math.min(left, b.onHand - b.reserved - already); if (take > 0) { taken.set(b.batchId, { productId: l.productId, quantity: already + take }); left -= take; } }
    if (left) throw conflict('INSUFFICIENT_STOCK', `Not enough ${product.name} ${product.strength}`.trim() + ` in stock: ${l.quantity - left} available, ${l.quantity} needed.`, { productId: l.productId, available: l.quantity - left });
  }
  const { id } = await tx.dispensing.create({ data: { reference, branchId, recordedById: user.id, lines: { create: [...taken].map(([batchId, t]) => ({ batchId, ...t })) } } });
  for (const [batchId, t] of taken) await moveStock(tx, { type: 'SALE', siteId: branchId, batchId, quantity: -t.quantity, referenceType: 'DISPENSING', referenceId: id, actorId: user.id, note: reference });
  return { ...(await load(tx, branchId, reference))!, replayed: false };
}

/** Puts units that never left the counter back on sale. Without lines, everything that remains goes back. */
export async function reverseDispensing(tx: Tx, user: BridgeUser, saleReference: string, input: { reference: string; reason: string; lines?: { batchId: string; quantity: number }[] }): Promise<Dispensed & { replayed: boolean }> {
  const reference = checked(input.reference), { branchId } = user; if (!input.reason.trim()) throw new BadRequestException('Give a reason.');
  await lockSite(tx, branchId);
  const sale = await load(tx, branchId, saleReference); if (!sale) throw new NotFoundException('This sale was not found at this branch.');
  const used = await tx.dispensingReversal.findUnique({ where: { branchId_reference: { branchId, reference } } });
  if (used) { if (used.dispensingId !== sale.id) throw conflict('REFERENCE_USED', 'This reference already belongs to another reversal.'); return { ...sale, replayed: true }; }
  const open = sale.lines.map(l => ({ batchId: l.batchId, quantity: l.quantity - l.reversed })).filter(l => l.quantity > 0);
  if (!open.length) throw conflict('ALREADY_REVERSED', 'Nothing is left to reverse on this sale.');
  const lines = input.lines ?? open; lines.forEach(l => whole(l.quantity));
  for (const { batchId } of lines) { const asked = lines.filter(l => l.batchId === batchId).reduce((n, l) => n + l.quantity, 0), remaining = open.find(l => l.batchId === batchId)?.quantity || 0; if (asked > remaining) throw conflict('REVERSAL_TOO_LARGE', `Only ${remaining} of this batch can still be reversed.`, { batchId, remaining }); }
  await tx.dispensingReversal.create({ data: { dispensingId: sale.id, branchId, reference, reason: input.reason, lines, recordedById: user.id } });
  for (const l of lines) {
    await tx.dispensingLine.update({ where: { dispensingId_batchId: { dispensingId: sale.id, batchId: l.batchId } }, data: { reversed: { increment: l.quantity } } });
    const { batch } = await tx.dispensingLine.findUniqueOrThrow({ where: { dispensingId_batchId: { dispensingId: sale.id, batchId: l.batchId } }, include: { batch: true } });
    await moveStock(tx, { type: 'SALE_REFUND', siteId: branchId, batchId: l.batchId, status: batch.expiryDate >= today() ? 'AVAILABLE' : 'QUARANTINED', quantity: l.quantity, referenceType: 'DISPENSING', referenceId: sale.id, actorId: user.id, note: reference });
  }
  return { ...(await load(tx, branchId, saleReference))!, replayed: false };
}
