import { ConflictException } from '@nestjs/common';
import { MovementType, Prisma, StockStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prisma, transaction, Tx } from '../common/prisma';
import { today } from '../common/validate';

type Movement = { type: MovementType; siteId: string; batchId: string; status?: StockStatus; quantity: number; referenceType: string; referenceId: string; actorId: string | null; note?: string | null };

/** One stock change at a time per site, so two people can never take the same units. Call this first. */
export const lockSite = (tx: Tx, siteId: string) => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'stock:' + siteId}, 0))::text`;

/** The only way a balance changes. Writes the ledger line in the same transaction. */
export async function moveStock(tx: Tx, m: Movement) {
  if (!m.quantity) return;
  const status = m.status ?? 'AVAILABLE';
  const rows = m.quantity > 0
    ? await tx.$queryRaw<{ onHand: number }[]>`INSERT INTO "StockBalance" ("id","siteId","batchId","status","onHand") VALUES (${randomUUID()}, ${m.siteId}, ${m.batchId}, ${status}::"StockStatus", ${m.quantity}) ON CONFLICT ("siteId","batchId","status") DO UPDATE SET "onHand" = "StockBalance"."onHand" + EXCLUDED."onHand" RETURNING "onHand"`
    : await tx.$queryRaw<{ onHand: number }[]>`UPDATE "StockBalance" SET "onHand" = "onHand" + ${m.quantity} WHERE "siteId" = ${m.siteId} AND "batchId" = ${m.batchId} AND "status" = ${status}::"StockStatus" AND "onHand" - "reserved" >= ${-m.quantity} RETURNING "onHand"`;
  if (!rows[0]) throw new ConflictException('There is not enough stock for this. Refresh and check the quantities.');
  await tx.stockMovement.create({ data: { type: m.type, siteId: m.siteId, batchId: m.batchId, status, quantity: m.quantity, balanceAfter: rows[0].onHand, referenceType: m.referenceType, referenceId: m.referenceId, actorId: m.actorId, note: m.note ?? null } });
}

export type Pick = { batchId: string; quantity: number; unitCost: Prisma.Decimal | null };
/** Chooses unexpired, unreserved batches, earliest expiry first. */
export async function pickBatches(tx: Tx, siteId: string, productId: string, quantity: number, productName: string): Promise<Pick[]> {
  const balances = await tx.stockBalance.findMany({ where: { siteId, status: 'AVAILABLE', onHand: { gt: 0 }, batch: { productId, expiryDate: { gte: today() } } }, include: { batch: true }, orderBy: [{ batch: { expiryDate: 'asc' } }, { batchId: 'asc' }] });
  const picks: Pick[] = []; let left = quantity;
  for (const b of balances) {
    const take = Math.min(left, b.onHand - b.reserved);
    if (take > 0) { picks.push({ batchId: b.batchId, quantity: take, unitCost: b.batch.unitCost }); left -= take; }
    if (!left) return picks;
  }
  throw new ConflictException(`Not enough ${productName} in stock: ${quantity - left} available, ${quantity} needed.`);
}
export async function reserve(tx: Tx, siteId: string, batchId: string, quantity: number) {
  const count = await tx.$executeRaw`UPDATE "StockBalance" SET "reserved" = "reserved" + ${quantity} WHERE "siteId" = ${siteId} AND "batchId" = ${batchId} AND "status" = 'AVAILABLE' AND "onHand" - "reserved" >= ${quantity} AND "reserved" + ${quantity} >= 0`;
  if (!count) throw new ConflictException('Reserved stock has changed. Refresh and try again.');
}

/** Moves expired units out of sellable stock. Runs at start-up and every hour. */
export async function quarantineExpired() {
  const expired = await prisma.stockBalance.findMany({ where: { status: 'AVAILABLE', onHand: { gt: 0 }, batch: { expiryDate: { lt: today() } } }, select: { id: true, siteId: true } });
  for (const { id, siteId } of expired) await transaction(async tx => {
    await lockSite(tx, siteId);
    const balance = await tx.stockBalance.findUnique({ where: { id } }), free = balance ? balance.onHand - balance.reserved : 0;
    if (!balance || free <= 0) return;
    const line = { siteId, batchId: balance.batchId, referenceType: 'EXPIRY', referenceId: balance.batchId, actorId: null, note: 'Expired' };
    await moveStock(tx, { ...line, type: 'QUARANTINE_OUT', quantity: -free });
    await moveStock(tx, { ...line, type: 'QUARANTINE_IN', status: 'QUARANTINED', quantity: free });
  });
  return expired.length;
}

/** Rebuilds every balance from the ledger and lists any that differ. An empty list means the books agree. */
export const ledgerDifferences = () => prisma.$queryRaw<{ siteId: string; batchId: string; status: string; onHand: number; ledger: number }[]>`
  SELECT COALESCE(b."siteId", m."siteId") AS "siteId", COALESCE(b."batchId", m."batchId") AS "batchId", COALESCE(b."status", m."status")::text AS "status", COALESCE(b."onHand", 0)::int AS "onHand", COALESCE(m.total, 0)::int AS "ledger"
  FROM "StockBalance" b FULL JOIN (SELECT "siteId", "batchId", "status", SUM("quantity") AS total FROM "StockMovement" GROUP BY 1, 2, 3) m ON m."siteId" = b."siteId" AND m."batchId" = b."batchId" AND m."status" = b."status"
  WHERE COALESCE(b."onHand", 0) <> COALESCE(m.total, 0)`;
