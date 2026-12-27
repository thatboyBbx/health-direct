import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Prisma, RequestStatus } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, sitesWith } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, int, list, oneOf, optional, str, today, unique } from '../common/validate';
import { lockSite, moveStock, pickBatches, reserve } from './ledger';

const site = { select: { id: true, code: true, name: true, address: true, type: true } } as const, person = { select: { name: true } } as const;
const product = { select: { id: true, name: true, brandName: true, strength: true, unit: true } } as const;
const view = {
  branch: site, supplyingSite: site, createdBy: person,
  items: { orderBy: { id: 'asc' as const }, include: { product, reservations: { include: { batch: { select: { batchNumber: true, expiryDate: true } } } } } },
  dispatch: { include: { dispatchedBy: person, receivedBy: person, allocations: { orderBy: { id: 'asc' as const }, include: { discrepancy: true, batch: { select: { batchNumber: true, expiryDate: true, product } } } } } },
} satisfies Prisma.StockRequestInclude;
type Request = Prisma.StockRequestGetPayload<{ include: typeof view }>;

async function load(id: string, tx: Tx = prisma): Promise<Request> {
  const request = await tx.stockRequest.findUnique({ where: { id }, include: view });
  if (!request) throw new NotFoundException('Order not found.');
  return request;
}
async function change(tx: Tx, id: string, from: RequestStatus[], to: RequestStatus, data: Prisma.StockRequestUncheckedUpdateManyInput = {}) {
  const { count } = await tx.stockRequest.updateMany({ where: { id, status: { in: from } }, data: { ...data, status: to } });
  if (!count) throw new ConflictException('This order has already changed. Refresh to see its current status.');
}
async function releaseReservations(tx: Tx, request: Request) {
  for (const item of request.items) for (const r of item.reservations) await reserve(tx, request.supplyingSiteId, r.batchId, -r.quantity);
  await tx.stockReservation.deleteMany({ where: { item: { requestId: request.id } } });
}

@Controller('requests')
export class RequestsController {
  @Get() async list(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const allowed = sitesWith(me, 'stock.request', 'stock.supply', 'stock.view'), siteId = query.siteId || (allowed ? { in: allowed } : undefined);
    if (query.siteId) need(me, ['stock.request', 'stock.supply', 'stock.view'], query.siteId);
    return prisma.stockRequest.findMany({ where: { ...(siteId ? { OR: [{ branchId: siteId }, { supplyingSiteId: siteId }] } : {}), ...(query.open === 'true' ? { status: { in: ['REQUESTED', 'APPROVED', 'DISPATCHED'] } } : {}) }, include: view, orderBy: { createdAt: 'desc' }, take: 150 });
  }

  @Post() async create(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), branchId = str(data.branchId, 'Receiving site'), supplyingSiteId = str(data.supplyingSiteId, 'Supplying site'), notes = optional(data.notes, 'Notes'); need(me, 'stock.request', branchId);
    const items = list(data.items, 'items', 1, 100).map(i => ({ productId: str(i.productId, 'Product'), quantity: int(i.quantity, 'Quantity') }));
    unique(items.map(i => i.productId), 'Add each product once.');
    if (branchId === supplyingSiteId) throw new BadRequestException('Choose a different site to supply the stock.');
    return transaction(async tx => {
      const supplier = await tx.branch.findUnique({ where: { id: supplyingSiteId } });
      if (!supplier?.isActive || !['WAREHOUSE', 'PHARMACY'].includes(supplier.type)) throw new BadRequestException('Stock can come from the warehouse or another pharmacy.');
      const products = new Map((await tx.product.findMany({ where: { id: { in: items.map(i => i.productId) }, isActive: true } })).map(p => [p.id, p]));
      if (products.size !== items.length) throw new BadRequestException('A selected product is no longer available.');
      const created = await tx.stockRequest.create({ data: { branchId, supplyingSiteId, createdById: me.id, notes, items: { create: items.map(i => ({ ...i, name: `${products.get(i.productId)!.name} ${products.get(i.productId)!.strength}`.trim() })) } }, include: view });
      await audit(tx, me, 'REQUEST_CREATED', 'REQUEST', created.id, `${created.branch.code} requested ${items.length} item${items.length === 1 ? '' : 's'} from ${supplier.code}`, { siteId: branchId, details: { items: created.items.map(i => ({ product: i.name, quantity: i.quantity })), notes } });
      return created;
    });
  }

  /** The supplying site says what it can send. Those units are reserved from that moment. */
  @Post(':id/confirm') async confirm(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const request = await load(id), data = body(input), quoteNotes = optional(data.notes, 'Notes'); need(me, 'stock.supply', request.supplyingSiteId);
    const entries = list(data.items, 'items', 1, 100).map(i => ({ id: str(i.id, 'Item'), productId: optional(i.productId, 'Product'), quantity: int(i.quantity, 'Quantity', 0) }));
    unique(entries.map(e => e.id), 'Confirm each item once.');
    if (entries.length !== request.items.length || request.items.some(i => !entries.some(e => e.id === i.id))) throw new BadRequestException('Confirm every requested item. Use 0 for an item you cannot supply.');
    if (!entries.some(e => e.quantity)) throw new BadRequestException('Supply at least one item, or reject the request.');
    await transaction(async tx => {
      await lockSite(tx, request.supplyingSiteId);
      await change(tx, id, ['REQUESTED'], 'APPROVED', { quoteNotes });
      for (const entry of entries) {
        const item = request.items.find(i => i.id === entry.id)!, productId = item.productId || entry.productId;
        if (entry.quantity && !productId) throw new BadRequestException(`Choose the product that matches “${item.name}”.`);
        await tx.requestItem.update({ where: { id: item.id }, data: { quotedQuantity: entry.quantity, productId } });
        if (entry.quantity) for (const pick of await pickBatches(tx, request.supplyingSiteId, productId!, entry.quantity, item.name)) {
          await reserve(tx, request.supplyingSiteId, pick.batchId, pick.quantity);
          await tx.stockReservation.create({ data: { itemId: item.id, batchId: pick.batchId, quantity: pick.quantity } });
        }
      }
      await audit(tx, me, 'REQUEST_CONFIRMED', 'REQUEST', id, `Confirmed and reserved stock for ${request.branch.code}`, { siteId: request.supplyingSiteId, details: { items: entries.map(e => ({ product: request.items.find(i => i.id === e.id)!.name, quantity: e.quantity })), notes: quoteNotes } });
    });
    return load(id);
  }

  @Post(':id/reject') async reject(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const request = await load(id), reason = str(body(input).reason, 'Reason', 500); need(me, 'stock.supply', request.supplyingSiteId);
    await transaction(async tx => { await change(tx, id, ['REQUESTED'], 'REJECTED', { quoteNotes: reason }); await audit(tx, me, 'REQUEST_REJECTED', 'REQUEST', id, `Rejected the request from ${request.branch.code}`, { siteId: request.supplyingSiteId, details: { reason } }); });
    return load(id);
  }

  /** Either side may cancel until the stock leaves. */
  @Post(':id/cancel') async cancel(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const request = await load(id), reason = str(body(input).reason, 'Reason', 500);
    const asRequester = can(me, 'stock.request', request.branchId); if (!asRequester) need(me, 'stock.supply', request.supplyingSiteId);
    await transaction(async tx => {
      await lockSite(tx, request.supplyingSiteId);
      await change(tx, id, ['REQUESTED', 'APPROVED'], 'CANCELLED');
      await releaseReservations(tx, await load(id, tx));
      await audit(tx, me, 'REQUEST_CANCELLED', 'REQUEST', id, `Cancelled the order from ${request.supplyingSite.code} to ${request.branch.code}`, { siteId: asRequester ? request.branchId : request.supplyingSiteId, details: { reason } });
    });
    return load(id);
  }

  @Post(':id/dispatch') async dispatch(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const request = await load(id), data = body(input); need(me, 'stock.supply', request.supplyingSiteId);
    if (request.status !== 'APPROVED') throw new ConflictException('Only confirmed orders can be dispatched.');
    const chosen = data.allocations === undefined ? request.items.flatMap(i => i.reservations.map(r => ({ itemId: i.id, batchId: r.batchId, quantity: r.quantity })))
      : list(data.allocations, 'batches', 1, 500).map(a => ({ itemId: str(a.itemId, 'Item'), batchId: str(a.batchId, 'Batch'), quantity: int(a.quantity, 'Quantity') }));
    unique(chosen.map(a => `${a.itemId}|${a.batchId}`), 'Each batch can be chosen once per item.');
    if (chosen.some(a => !request.items.some(i => i.id === a.itemId))) throw new BadRequestException('Invalid order item.');
    for (const item of request.items) if (chosen.filter(a => a.itemId === item.id).reduce((sum, a) => sum + a.quantity, 0) !== (item.quotedQuantity || 0)) throw new BadRequestException(`The batches for ${item.name} must add up to ${item.quotedQuantity || 0}.`);
    await transaction(async tx => {
      await lockSite(tx, request.supplyingSiteId);
      await change(tx, id, ['APPROVED'], 'DISPATCHED');
      await releaseReservations(tx, await load(id, tx));
      const dispatch = await tx.dispatch.create({ data: { requestId: id, dispatchedById: me.id } }), sent = [];
      for (const a of chosen) {
        const batch = await tx.stockBatch.findUnique({ where: { id: a.batchId } }), item = request.items.find(i => i.id === a.itemId)!;
        if (!batch || batch.productId !== item.productId) throw new BadRequestException(`Choose batches of ${item.name}.`);
        if (batch.expiryDate < today()) throw new ConflictException(`Batch ${batch.batchNumber} has expired. Choose another batch.`);
        await moveStock(tx, { type: 'TRANSFER_OUT', siteId: request.supplyingSiteId, batchId: a.batchId, quantity: -a.quantity, referenceType: 'DISPATCH', referenceId: dispatch.id, actorId: me.id, note: `To ${request.branch.code}` });
        await tx.dispatchAllocation.create({ data: { dispatchId: dispatch.id, ...a } });
        sent.push({ product: item.name, batch: batch.batchNumber, quantity: a.quantity });
      }
      await audit(tx, me, 'ORDER_DISPATCHED', 'REQUEST', id, `Dispatched stock from ${request.supplyingSite.code} to ${request.branch.code}`, { siteId: request.supplyingSiteId, details: { sent } });
    });
    return load(id);
  }

  @Post(':id/receive') async receive(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const request = await load(id), data = body(input), note = optional(data.note, 'Receipt note'); need(me, ['stock.request', 'stock.receive'], request.branchId);
    if (request.status !== 'DISPATCHED' || !request.dispatch) throw new ConflictException('This order is not waiting to be received.');
    const { allocations, id: dispatchId } = request.dispatch, entries = list(data.allocations, 'batches', 1, 500).map(a => ({ id: str(a.id, 'Batch line'), received: int(a.receivedQuantity, 'Quantity received', 0) }));
    unique(entries.map(e => e.id), 'Enter each batch once.');
    if (entries.length !== allocations.length || allocations.some(a => !entries.some(e => e.id === a.id))) throw new BadRequestException('Enter the quantity received for every batch.');
    const lines = allocations.map(a => ({ ...a, received: entries.find(e => e.id === a.id)!.received }));
    if (lines.some(l => l.received > l.quantity)) throw new BadRequestException('You cannot receive more than was sent. Ask the sender to check their dispatch.');
    if (lines.some(l => l.received < l.quantity) && !note) throw new BadRequestException('Add a note explaining the shortage.');
    await transaction(async tx => {
      await lockSite(tx, request.branchId);
      await change(tx, id, ['DISPATCHED'], 'RECEIVED');
      for (const l of lines) {
        await tx.dispatchAllocation.update({ where: { id: l.id }, data: { receivedQuantity: l.received } });
        await moveStock(tx, { type: 'TRANSFER_IN', siteId: request.branchId, batchId: l.batchId, status: l.batch.expiryDate < today() ? 'QUARANTINED' : l.stockStatus, quantity: l.received, referenceType: 'DISPATCH', referenceId: dispatchId, actorId: me.id, note: `From ${request.supplyingSite.code}` });
        if (l.received < l.quantity) await tx.stockDiscrepancy.create({ data: { allocationId: l.id, quantity: l.quantity - l.received, note } });
      }
      await tx.dispatch.update({ where: { id: dispatchId }, data: { receivedById: me.id, receivedAt: new Date(), receiptNote: note } });
      await audit(tx, me, 'ORDER_RECEIVED', 'REQUEST', id, `Received stock at ${request.branch.code} from ${request.supplyingSite.code}`, { siteId: request.branchId, details: { received: lines.map(l => ({ product: `${l.batch.product.name} ${l.batch.product.strength}`.trim(), batch: l.batch.batchNumber, sent: l.quantity, received: l.received })), note } });
    });
    return load(id);
  }

  /** Sends stock back to the warehouse. It leaves at once and the warehouse confirms what arrives. */
  @Post('returns') async returnStock(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), fromId = str(data.fromSiteId, 'Site'), notes = str(data.notes, 'Reason', 500); need(me, 'stock.adjust', fromId);
    const lines = list(data.lines, 'batches', 1, 100).map(l => ({ batchId: str(l.batchId, 'Batch'), stockStatus: oneOf(l.stockStatus, ['AVAILABLE', 'QUARANTINED'] as const, 'stock status'), quantity: int(l.quantity, 'Quantity') }));
    unique(lines.map(l => l.batchId), 'Return each batch once.');
    const id = await transaction(async tx => {
      const [from, warehouse] = [await tx.branch.findUnique({ where: { id: fromId } }), await tx.branch.findFirst({ where: { type: 'WAREHOUSE', isActive: true, ...(data.toSiteId ? { id: str(data.toSiteId, 'Warehouse') } : {}) } })];
      if (from?.type !== 'PHARMACY' || !warehouse) throw new BadRequestException('Returns go from a pharmacy to a warehouse.');
      await lockSite(tx, fromId);
      const request = await tx.stockRequest.create({ data: { kind: 'RETURN', branchId: warehouse.id, supplyingSiteId: fromId, createdById: me.id, status: 'DISPATCHED', notes } });
      const dispatch = await tx.dispatch.create({ data: { requestId: request.id, dispatchedById: me.id } });
      for (const line of lines) {
        const batch = await tx.stockBatch.findUnique({ where: { id: line.batchId }, include: { product: true } });
        if (!batch) throw new NotFoundException('Batch not found.');
        const item = await tx.requestItem.create({ data: { requestId: request.id, productId: batch.productId, name: `${batch.product.name} ${batch.product.strength}`.trim(), quantity: line.quantity, quotedQuantity: line.quantity } });
        await moveStock(tx, { type: 'TRANSFER_OUT', siteId: fromId, batchId: line.batchId, status: line.stockStatus, quantity: -line.quantity, referenceType: 'DISPATCH', referenceId: dispatch.id, actorId: me.id, note: `Return to ${warehouse.code}` });
        await tx.dispatchAllocation.create({ data: { dispatchId: dispatch.id, itemId: item.id, ...line } });
      }
      await audit(tx, me, 'STOCK_RETURNED', 'REQUEST', request.id, `Returned ${lines.length} batch${lines.length === 1 ? '' : 'es'} from ${from.code} to ${warehouse.code}`, { siteId: fromId, details: { notes } });
      return request.id;
    });
    return load(id);
  }
}
