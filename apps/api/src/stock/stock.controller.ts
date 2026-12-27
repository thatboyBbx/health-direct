import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Post, Put, Query } from '@nestjs/common';
import { AdjustmentKind, MovementType, Prisma } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, notOwnWork, siteFilter } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, date, decimal, int, list, oneOf, optional, page as readPage, str, today, unique } from '../common/validate';
import { ledgerDifferences, lockSite, moveStock, quarantineExpired } from './ledger';

const productName = (p: { name: string; strength: string }) => `${p.name} ${p.strength}`.trim();
const batchView = { select: { batchNumber: true, expiryDate: true, product: { select: { id: true, name: true, brandName: true, strength: true, unit: true } } } } as const;

async function findOrCreateBatch(tx: Tx, productId: string, batchNumber: string, expiryDate: Date) {
  const batchKey = batchNumber.toLocaleLowerCase('en-US');
  const batch = await tx.stockBatch.upsert({ where: { productId_batchKey: { productId, batchKey } }, create: { productId, batchNumber, batchKey, expiryDate }, update: {} });
  if (batch.expiryDate.getTime() !== expiryDate.getTime()) throw new ConflictException(`Batch ${batch.batchNumber} already exists with a different expiry date. Check the label.`);
  return batch;
}
const movementFor: Record<AdjustmentKind, MovementType> = { WRITE_OFF: 'WRITE_OFF', CORRECTION: 'ADJUSTMENT', RELEASE: 'QUARANTINE_OUT', COUNT: 'ADJUSTMENT', OPENING: 'OPENING_BALANCE' };

@Controller('stock')
export class StockController implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  async onModuleInit() {
    await quarantineExpired();
    this.timer = setInterval(() => quarantineExpired().catch(error => console.error('Expiry check failed', error)), 3600_000);
  }
  onModuleDestroy() { clearInterval(this.timer); }

  @Get() async stock(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Site'); need(me, 'stock.view', siteId);
    const showCost = can(me, 'cost.view', siteId), words = (query.q || '').slice(0, 120).toLowerCase().split(/\s+/).filter(Boolean);
    const [balances, levels] = await Promise.all([
      prisma.stockBalance.findMany({ where: { siteId, onHand: { gt: 0 }, batch: { product: { AND: words.map(word => ({ searchText: { contains: word } })) } } }, include: { batch: { include: { product: true } } }, orderBy: [{ batch: { expiryDate: 'asc' } }] }),
      prisma.stockLevel.findMany({ where: { siteId, product: { isActive: true, AND: words.map(word => ({ searchText: { contains: word } })) } }, include: { product: true } }),
    ]);
    type Row = { id: string; name: string; brandName: string | null; strength: string; unit: string; dosageForm: string; reorderPoint: number | null; available: number; reserved: number; quarantined: number; batches: object[] };
    const rows = new Map<string, Row>(), now = today().getTime();
    const row = (p: { id: string; name: string; brandName: string | null; strength: string; unit: string; dosageForm: string }) => { if (!rows.has(p.id)) rows.set(p.id, { id: p.id, name: p.name, brandName: p.brandName, strength: p.strength, unit: p.unit, dosageForm: p.dosageForm, reorderPoint: null, available: 0, reserved: 0, quarantined: 0, batches: [] }); return rows.get(p.id)!; };
    for (const level of levels) row(level.product).reorderPoint = level.reorderPoint;
    for (const { batch, ...b } of balances) {
      const r = row(batch.product);
      if (b.status === 'QUARANTINED') r.quarantined += b.onHand; else { r.reserved += b.reserved; if (batch.expiryDate.getTime() >= now) r.available += b.onHand - b.reserved; }
      r.batches.push({ batchId: batch.id, batchNumber: batch.batchNumber, expiryDate: batch.expiryDate, status: b.status, onHand: b.onHand, reserved: b.reserved, daysLeft: Math.round((batch.expiryDate.getTime() - now) / 86_400_000), ...(showCost ? { unitCost: batch.unitCost } : {}) });
    }
    return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.strength.localeCompare(b.strength));
  }

  @Post('receive') async receive(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Site'); need(me, 'stock.receive', siteId);
    const productId = str(data.productId, 'Product'), batchNumber = str(data.batchNumber, 'Batch number', 100), expiryDate = date(data.expiryDate, 'expiry date'), quantity = int(data.quantity, 'Quantity'), unitCost = decimal(data.unitCost, 'Cost per unit', 4);
    const supplierName = str(data.supplierName, 'Supplier', 200), deliveryNoteNo = optional(data.deliveryNoteNo, 'Delivery note', 100);
    return transaction(async tx => {
      await lockSite(tx, siteId);
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product?.isActive) throw new NotFoundException('Product not found.');
      const batch = await findOrCreateBatch(tx, productId, batchNumber, expiryDate);
      // The same batch bought twice at different prices is carried at the average of what is left and what arrived.
      const held = (await tx.stockBalance.aggregate({ where: { batchId: batch.id }, _sum: { onHand: true } }))._sum.onHand || 0;
      const average = batch.unitCost && held ? batch.unitCost.mul(held).add(unitCost.mul(quantity)).div(held + quantity).toDecimalPlaces(4) : unitCost;
      await tx.stockBatch.update({ where: { id: batch.id }, data: { unitCost: average } });
      const receipt = await tx.stockReceipt.create({ data: { siteId, batchId: batch.id, quantity, unitCost, supplierName, deliveryNoteNo, receivedById: me.id } });
      const expired = expiryDate < today();
      await moveStock(tx, { type: 'SUPPLIER_RECEIPT', siteId, batchId: batch.id, status: expired ? 'QUARANTINED' : 'AVAILABLE', quantity, referenceType: 'STOCK_RECEIPT', referenceId: receipt.id, actorId: me.id });
      await audit(tx, me, 'STOCK_RECEIVED', 'BATCH', batch.id, `Received ${quantity} ${product.unit} of ${productName(product)}, batch ${batch.batchNumber}${expired ? ' (expired, sent to quarantine)' : ''}`, { siteId, details: { quantity, unitCost, supplierName, deliveryNoteNo, expiry: data.expiryDate } });
      return { ...receipt, quarantined: expired };
    });
  }

  @Put('levels') async setLevel(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Site'), productId = str(data.productId, 'Product'); need(me, 'stock.adjust', siteId);
    const reorderPoint = data.reorderPoint === null ? null : int(data.reorderPoint, 'Reorder level', 0);
    await transaction(async tx => {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) throw new NotFoundException('Product not found.');
      if (reorderPoint === null) await tx.stockLevel.deleteMany({ where: { siteId, productId } });
      else await tx.stockLevel.upsert({ where: { siteId_productId: { siteId, productId } }, create: { siteId, productId, reorderPoint }, update: { reorderPoint } });
      await audit(tx, me, 'REORDER_LEVEL_SET', 'PRODUCT', productId, `Set reorder level for ${productName(product)} to ${reorderPoint ?? 'none'}`, { siteId });
    });
    return { ok: true };
  }

  /** Takes doubtful stock off the shelf at once. Writing it off still needs approval. */
  @Post('quarantine') async quarantine(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Site'), batchId = str(data.batchId, 'Batch'), quantity = int(data.quantity, 'Quantity'), reason = str(data.reason, 'Reason', 500); need(me, 'stock.adjust', siteId);
    await transaction(async tx => {
      await lockSite(tx, siteId);
      const batch = await tx.stockBatch.findUnique({ where: { id: batchId }, include: { product: true } });
      if (!batch) throw new NotFoundException('Batch not found.');
      const line = { siteId, batchId, referenceType: 'QUARANTINE', referenceId: batchId, actorId: me.id, note: reason };
      await moveStock(tx, { ...line, type: 'QUARANTINE_OUT', quantity: -quantity });
      await moveStock(tx, { ...line, type: 'QUARANTINE_IN', status: 'QUARANTINED', quantity });
      await audit(tx, me, 'STOCK_QUARANTINED', 'BATCH', batchId, `Quarantined ${quantity} ${batch.product.unit} of ${productName(batch.product)}, batch ${batch.batchNumber}`, { siteId, details: { reason } });
    });
    return { ok: true };
  }

  // ── Adjustments: one person raises, another approves ──
  @Get('adjustments') adjustments(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    return prisma.stockAdjustment.findMany({ where: { siteId: siteFilter(me, query.siteId, 'stock.adjust', 'stock.approve'), ...(query.status ? { status: oneOf(query.status, ['PENDING', 'APPROVED', 'REJECTED'] as const, 'status') } : {}) }, include: { batch: batchView, site: { select: { code: true, name: true } }, raisedBy: { select: { id: true, name: true } }, decidedBy: { select: { name: true } }, countLine: { select: { countId: true, expected: true, counted: true } } }, orderBy: { createdAt: 'desc' }, take: 500 });
  }
  @Post('adjustments') async raise(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Site'), batchId = str(data.batchId, 'Batch'); need(me, 'stock.adjust', siteId);
    const kind = oneOf(data.kind, ['WRITE_OFF', 'CORRECTION', 'RELEASE'] as const, 'adjustment'), reason = str(data.reason, 'Reason', 500);
    const stockStatus = kind === 'RELEASE' ? 'QUARANTINED' : oneOf(data.stockStatus, ['AVAILABLE', 'QUARANTINED'] as const, 'stock status');
    const amount = int(data.quantity, 'Quantity', kind === 'CORRECTION' ? -1_000_000 : 1), quantity = kind === 'CORRECTION' ? amount : -amount;
    if (!quantity) throw new BadRequestException('Quantity cannot be zero.');
    return transaction(async tx => {
      const batch = await tx.stockBatch.findUnique({ where: { id: batchId }, include: { product: true } });
      if (!batch) throw new NotFoundException('Batch not found.');
      if (kind === 'RELEASE' && batch.expiryDate < today()) throw new ConflictException('Expired stock cannot go back on sale.');
      const adjustment = await tx.stockAdjustment.create({ data: { siteId, batchId, kind, stockStatus, quantity, reason, raisedById: me.id } });
      await audit(tx, me, 'ADJUSTMENT_RAISED', 'ADJUSTMENT', adjustment.id, `Raised ${kind.toLowerCase().replace('_', '-')} of ${quantity} ${batch.product.unit} of ${productName(batch.product)}, batch ${batch.batchNumber}`, { siteId, details: { reason } });
      return adjustment;
    });
  }
  @Post('adjustments/decide') async decide(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), decision = oneOf(data.decision, ['APPROVED', 'REJECTED'] as const, 'decision'), ids = list((Array.isArray(data.ids) ? data.ids : []).map((id: unknown) => ({ id })), 'adjustments', 1, 500).map(x => str(x.id, 'Adjustment'));
    unique(ids, 'Choose each adjustment once.');
    await transaction(async tx => {
      const chosen = await tx.stockAdjustment.findMany({ where: { id: { in: ids } }, include: { batch: { include: { product: true } } }, orderBy: { id: 'asc' } });
      if (chosen.length !== ids.length) throw new NotFoundException('Adjustment not found.');
      for (const siteId of [...new Set(chosen.map(a => a.siteId))].sort()) { need(me, 'stock.approve', siteId); await lockSite(tx, siteId); }
      for (const a of chosen) {
        if (decision === 'APPROVED') notOwnWork(me, a.raisedById, 'stock adjustment');
        const { count } = await tx.stockAdjustment.updateMany({ where: { id: a.id, status: 'PENDING' }, data: { status: decision, decidedById: me.id, decidedAt: new Date() } });
        if (!count) throw new ConflictException('One of these adjustments has already been decided.');
        if (decision === 'APPROVED') {
          const line = { siteId: a.siteId, batchId: a.batchId, referenceType: 'ADJUSTMENT', referenceId: a.id, actorId: me.id, note: a.reason };
          const nowExpired = a.quantity > 0 && a.batch.expiryDate < today();
          if (a.kind === 'RELEASE' && a.batch.expiryDate < today()) throw new ConflictException('Expired stock cannot go back on sale.');
          await moveStock(tx, { ...line, type: movementFor[a.kind], status: nowExpired ? 'QUARANTINED' : a.stockStatus, quantity: a.quantity });
          if (a.kind === 'RELEASE') await moveStock(tx, { ...line, type: 'QUARANTINE_IN', status: 'AVAILABLE', quantity: -a.quantity });
        }
        await audit(tx, me, 'ADJUSTMENT_DECIDED', 'ADJUSTMENT', a.id, `${decision === 'APPROVED' ? 'Approved' : 'Rejected'} ${a.kind.toLowerCase().replace('_', '-')} of ${a.quantity} ${a.batch.product.unit} of ${productName(a.batch.product)}, batch ${a.batch.batchNumber}`, { siteId: a.siteId });
      }
    });
    return { ok: true };
  }

  // ── Counts: the difference between shelf and system becomes adjustments to approve ──
  @Get('counts') counts(@CurrentUser() me: Me, @Query('siteId') siteId?: string) {
    return prisma.stockCount.findMany({ where: { siteId: siteFilter(me, siteId, 'stock.adjust', 'stock.approve') }, include: { site: { select: { code: true, name: true } }, countedBy: { select: { id: true, name: true } }, lines: { include: { batch: batchView, adjustment: { select: { id: true, status: true, quantity: true } } } } }, orderBy: { createdAt: 'desc' }, take: 50 });
  }
  @Post('counts') async count(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Site'); need(me, 'stock.adjust', siteId);
    const wanted = list(data.lines, 'counted batches', 1, 500).map(l => ({ batchId: optional(l.batchId, 'Batch'), productId: optional(l.productId, 'Product'), batchNumber: optional(l.batchNumber, 'Batch number', 100), expiryDate: l.expiryDate ? date(l.expiryDate, 'expiry date') : null, counted: int(l.counted, 'Counted quantity', 0) }));
    return transaction(async tx => {
      await lockSite(tx, siteId);
      const site = await tx.branch.findUnique({ where: { id: siteId } });
      if (!site || !['WAREHOUSE', 'PHARMACY'].includes(site.type)) throw new BadRequestException('Only the warehouse and pharmacies hold stock.');
      if (await tx.stockAdjustment.count({ where: { siteId, status: 'PENDING', kind: { in: ['COUNT', 'OPENING'] } } })) throw new ConflictException('An earlier count is still waiting for approval. Have it decided before counting again.');
      const isOpening = !await tx.stockMovement.count({ where: { siteId } });
      const count = await tx.stockCount.create({ data: { siteId, countedById: me.id, isOpening } });
      const seen = new Set<string>(); let differences = 0;
      for (const line of wanted) {
        let batchId = line.batchId;
        if (!batchId) {
          if (!line.productId || !line.batchNumber || !line.expiryDate) throw new BadRequestException('A batch that is not in the system needs a product, batch number and expiry date.');
          batchId = (await findOrCreateBatch(tx, line.productId, line.batchNumber, line.expiryDate)).id;
        }
        if (seen.has(batchId)) throw new BadRequestException('Count each batch once.'); seen.add(batchId);
        const balance = await tx.stockBalance.findUnique({ where: { siteId_batchId_status: { siteId, batchId, status: 'AVAILABLE' } } });
        const expected = balance?.onHand || 0, difference = line.counted - expected;
        let adjustmentId: string | undefined;
        if (difference) {
          adjustmentId = (await tx.stockAdjustment.create({ data: { siteId, batchId, kind: isOpening ? 'OPENING' : 'COUNT', quantity: difference, reason: isOpening ? 'Opening stock count' : `Stock count: system ${expected}, shelf ${line.counted}`, raisedById: me.id } })).id;
          differences++;
        }
        await tx.stockCountLine.create({ data: { countId: count.id, batchId, expected, counted: line.counted, adjustmentId } });
      }
      await audit(tx, me, 'STOCK_COUNTED', 'COUNT', count.id, `Counted ${wanted.length} batches at ${site.code}: ${differences} to approve`, { siteId });
      return { id: count.id, isOpening, lines: wanted.length, differences };
    });
  }

  // ── Ledger and discrepancies ──
  @Get('movements') async movements(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const page = readPage(query.page), pageSize = 40, where: Prisma.StockMovementWhereInput = { siteId: siteFilter(me, query.siteId, 'stock.view'), ...(query.productId ? { batch: { productId: query.productId } } : {}), ...(query.batchId ? { batchId: query.batchId } : {}) };
    const [movements, total] = await prisma.$transaction([prisma.stockMovement.findMany({ where, include: { batch: batchView, site: { select: { code: true } }, actor: { select: { name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: pageSize, skip: (page - 1) * pageSize }), prisma.stockMovement.count({ where })]);
    return { movements, total, page, pageSize };
  }
  @Get('ledger-check') async check(@CurrentUser() me: Me) { need(me, ['user.manage', 'stock.approve']); const differences = await ledgerDifferences(); return { ok: !differences.length, differences }; }

  @Get('discrepancies') discrepancies(@CurrentUser() me: Me) {
    const siteId = siteFilter(me, undefined, 'stock.request', 'stock.supply', 'stock.approve');
    return prisma.stockDiscrepancy.findMany({ where: siteId ? { allocation: { dispatch: { request: { OR: [{ branchId: siteId }, { supplyingSiteId: siteId }] } } } } : {}, include: { resolvedBy: { select: { name: true } }, allocation: { select: { quantity: true, receivedQuantity: true, batch: batchView, dispatch: { select: { receiptNote: true, dispatchedAt: true, dispatchedBy: { select: { name: true } }, receivedBy: { select: { name: true } }, request: { select: { id: true, branch: { select: { code: true, name: true } }, supplyingSite: { select: { code: true, name: true } } } } } } } } }, orderBy: { createdAt: 'desc' }, take: 200 });
  }
  @Post('discrepancies/:id/resolve') async resolve(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'stock.approve');
    const outcome = oneOf(body(input).outcome, ['FOUND_AT_SENDER', 'ARRIVED_LATE', 'LOST', 'DAMAGED'] as const, 'outcome'), note = str(body(input).note, 'Note', 500);
    await transaction(async tx => {
      const d = await tx.stockDiscrepancy.findUnique({ where: { id }, include: { allocation: { include: { batch: { include: { product: true } }, dispatch: { include: { request: true } } } } } });
      if (!d) throw new NotFoundException('Discrepancy not found.');
      const { batch, dispatch: { request } } = d.allocation, siteId = outcome === 'FOUND_AT_SENDER' ? request.supplyingSiteId : request.branchId;
      need(me, 'stock.approve', siteId);
      await lockSite(tx, siteId);
      const { count } = await tx.stockDiscrepancy.updateMany({ where: { id, outcome: 'OPEN' }, data: { outcome, note, resolvedById: me.id, resolvedAt: new Date() } });
      if (!count) throw new ConflictException('This discrepancy has already been resolved.');
      if (outcome === 'FOUND_AT_SENDER' || outcome === 'ARRIVED_LATE') await moveStock(tx, { type: 'DISCREPANCY_FOUND', siteId, batchId: batch.id, status: batch.expiryDate < today() ? 'QUARANTINED' : d.allocation.stockStatus, quantity: d.quantity, referenceType: 'DISCREPANCY', referenceId: id, actorId: me.id, note });
      await audit(tx, me, 'DISCREPANCY_RESOLVED', 'DISCREPANCY', id, `Resolved ${d.quantity} ${batch.product.unit} of ${productName(batch.product)} as ${outcome.toLowerCase().replaceAll('_', ' ')}`, { siteId, details: { note } });
    });
    return { ok: true };
  }
}
