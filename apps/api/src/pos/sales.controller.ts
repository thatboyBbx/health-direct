import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { PaymentMethod, Prisma } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, notOwnWork, siteFilter } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, dateRange, decimal, int, list, oneOf, optional, page as readPage, str, today, unique } from '../common/validate';
import { currentRates } from '../catalogue/pricing';
import { lockSite } from '../stock/ledger';
import { batchesFor, dispensed, handOver, stillOut, takeBack } from './counter-stock';
import { settleScript } from './scripts';
import { initialFiscalState } from './fiscal';
import { cents, Money, priceBasket, readAmount, readLines, reviewReasons, sum, zero } from './basket';
import { lockAccount } from './customers.controller';
import { lockOrder, orderAid, orderDiscount } from './orders.controller';
import { CURRENCIES } from './tills.controller';

const saleView = {
  shift: { include: { till: { include: { site: { select: { id: true, code: true, name: true, address: true, phone: true } } } } } }, cashier: { select: { id: true, name: true } }, customer: { select: { id: true, name: true } }, prescription: { select: { number: true } }, order: { select: { number: true, deliveryAddress: true, driver: true } },
  lines: { orderBy: { id: 'asc' as const }, include: { taxCategory: { select: { name: true } }, refundLines: { include: { refund: { select: { status: true } } } } } }, payments: { orderBy: { id: 'asc' as const } },
  refunds: { orderBy: { createdAt: 'asc' as const }, include: { raisedBy: { select: { id: true, name: true } }, decidedBy: { select: { name: true } }, lines: true } },
} satisfies Prisma.SaleInclude;

/** What the customer pays. The medical aid's share is added by the system from what the pharmacist confirmed. */
function readPayments(value: unknown, rates: Map<string, Money>) {
  return list(value, 'payments', 0, 10).map(p => {
    const method = oneOf(p.method, ['CASH', 'MOBILE_MONEY', 'CARD', 'ACCOUNT'] as const, 'payment method'), currency = oneOf(p.currency, CURRENCIES, 'currency'), amount = decimal(p.amount, 'Payment', 2, '0.01'), perUsd = rates.get(currency);
    if (!perUsd) throw new ConflictException(`No ${currency} exchange rate has been set. Ask Accounts to set today’s rate.`);
    if (method === 'ACCOUNT' && currency !== 'USD') throw new BadRequestException('Shop accounts are kept in USD.');
    return { method: method as PaymentMethod, currency: currency as string, amount, perUsd, amountUsd: cents(amount.div(perUsd)), reference: method === 'CARD' || method === 'MOBILE_MONEY' ? str(p.reference, 'Payment reference', 80) : null, medicalAidName: null as string | null, memberNo: null as string | null };
  });
}

@Controller()
export class SalesController {
  @Post('sales') async sell(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), idempotencyKey = str(data.idempotencyKey, 'Sale key', 80), orderId = optional(data.orderId, 'Order'), quotedTotal = decimal(data.total, 'Total');
    const earlier = await prisma.sale.findUnique({ where: { idempotencyKey } });
    if (earlier) { if (earlier.cashierId !== me.id) throw new ConflictException('This sale key is already used.'); return this.receipt(earlier.id); }

    const saleId = await transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "TillShift" WHERE "cashierId" = ${me.id} AND "closedAt" IS NULL FOR UPDATE`;
      const shift = await tx.tillShift.findFirst({ where: { cashierId: me.id, closedAt: null }, include: { till: { include: { site: true } } } });
      if (!shift) throw new ConflictException('Open a till shift before selling.');
      // A second tap waits for the lock above, then finds the first sale here.
      const repeated = await tx.sale.findUnique({ where: { idempotencyKey } });
      if (repeated) return repeated.id;
      const { till } = shift, siteId = till.siteId; need(me, 'sale.create', siteId);
      await lockSite(tx, siteId);

      // A saved order is sold exactly as it stands. A quick sale brings its own lines.
      const order = orderId ? await lockOrder(tx, orderId, ['SAVED', 'QUEUED', 'APPROVED', 'OUT_FOR_DELIVERY']) : null;
      if (order && order.siteId !== siteId) throw new ConflictException('This order belongs to another pharmacy.');
      const customerId = order ? order.customerId : optional(data.customerId, 'Customer'), quickDiscount = order ? null : readAmount(data.discount, 'Discount');
      if (customerId && !order && !await tx.patient.findUnique({ where: { id: customerId } })) throw new NotFoundException('Customer not found.');
      const basket = await priceBasket(tx, siteId, order ? order.lines : readLines(data.lines), order ? orderDiscount(order) : quickDiscount, order && orderAid(order)), { total, aidUsd } = basket;
      if (!order?.reviewedById) {
        const [reason] = reviewReasons(basket, !!order?.aidRequested);
        if (reason) throw new ConflictException(`Send this order to the pharmacist first. ${reason}.`);
      }
      if (!total.eq(quotedTotal)) throw new ConflictException(`Prices have changed. The total is now USD ${total.toFixed(2)}.`);

      const due = total.sub(aidUsd), rates = new Map<string, Money>([['USD', new Prisma.Decimal(1)], ...(await currentRates(tx)).map(r => [r.currency, r.perUsd] as [string, Money])]);
      const payments = readPayments(data.payments, rates), paid = sum(payments.map(p => p.amountUsd)), cash = payments.filter(p => p.method === 'CASH'), notCash = sum(payments.filter(p => p.method !== 'CASH').map(p => p.amountUsd)), onAccount = sum(payments.filter(p => p.method === 'ACCOUNT').map(p => p.amountUsd));
      if (paid.lt(due)) throw new BadRequestException(`USD ${due.sub(paid).toFixed(2)} is still to be paid.`);
      if (notCash.gt(due)) throw new BadRequestException('Card, mobile money and account cannot be more than the amount due.');
      const account = onAccount.gt(0) ? await lockAccount(tx, customerId) : null;
      if (onAccount.gt(0)) {
        if (!account) throw new BadRequestException('This customer has no shop account.');
        if (!account.isActive) throw new ConflictException('This account is closed to new sales.');
        if (onAccount.gt(account.available)) throw new ConflictException(`Only USD ${account.available.toFixed(2)} of credit is left on this account.`);
      }
      const changeUsd = paid.sub(due);
      const changeCurrency = oneOf(data.changeCurrency ?? (cash.some(p => p.currency === 'USD') || !cash.length ? 'USD' : 'ZWG'), CURRENCIES, 'change currency'), changeRate = rates.get(changeCurrency);
      if (!changeRate) throw new ConflictException(`No ${changeCurrency} exchange rate has been set.`);
      const change = changeUsd.gt(0) ? [{ method: 'CASH' as const, currency: changeCurrency, amount: cents(changeUsd.mul(changeRate)).neg(), perUsd: changeRate, amountUsd: changeUsd.neg(), reference: 'Change' }] : [];
      const aid = aidUsd.gt(0) ? [{ method: 'MEDICAL_AID' as const, currency: 'USD', amount: aidUsd, amountUsd: aidUsd, medicalAidName: order!.aidName, memberNo: order!.aidMemberNo, reference: order!.aidAuthNo }] : [];

      if (order?.prescriptionId) {
        const { count } = await tx.prescription.updateMany({ where: { id: order.prescriptionId, status: 'READY' }, data: { status: 'COMPLETED' } });
        if (!count) throw new ConflictException('The pharmacist’s release is no longer valid. Send the order again.');
        await tx.$executeRaw`UPDATE "PrescriptionItem" SET "dispensed" = "quantity" WHERE "prescriptionId" = ${order.prescriptionId}`;
      }
      const { lastReceiptNo } = await tx.till.update({ where: { id: till.id }, data: { lastReceiptNo: { increment: 1 } } });
      const receiptNo = `${till.site.code}-${till.code}-${String(lastReceiptNo).padStart(6, '0')}`;
      // A delivery left the shelf earlier, under its own reference. Asking again with that reference returns the same batches and deducts nothing.
      const given = await handOver(tx, me, siteId, order?.status === 'OUT_FOR_DELIVERY' && order.dispensingRef ? order.dispensingRef : receiptNo, basket.lines), batches = await batchesFor(tx, given);
      const sale = await tx.sale.create({ data: { receiptNo, dispensingId: given.id, idempotencyKey, shiftId: shift.id, cashierId: me.id, customerId, prescriptionId: order?.prescriptionId, subtotal: basket.subtotal, discount: basket.discount, discountReason: basket.discount.gt(0) ? order ? order.discountReason : str(body(data.discount).reason, 'Discount reason', 200) : null, total, tax: basket.tax, ...initialFiscalState, payments: { create: [...aid, ...payments, ...change] } } });
      if (account) await tx.accountEntry.create({ data: { accountId: account.id, type: 'SALE', amount: onAccount, saleId: sale.id, actorId: me.id } });

      for (const { name, supplyCategory, ...line } of basket.lines) await tx.saleLine.create({ data: { ...line, saleId: sale.id, batches: { create: batches(line.productId, line.quantity) } } });
      if (order) await tx.saleOrder.update({ where: { id: order.id }, data: { status: 'COMPLETED', saleId: sale.id, version: { increment: 1 } } });
      if (order?.scriptIssue) await settleScript(tx, order.scriptIssue.script.id);
      await audit(tx, me, 'SALE_MADE', 'SALE', sale.id, `Sold USD ${total.toFixed(2)} on receipt ${sale.receiptNo}`, { siteId });
      return sale.id;
    });
    return this.receipt(saleId);
  }

  private async receipt(id: string) {
    const sale = await prisma.sale.findUnique({ where: { id }, include: saleView });
    if (!sale) throw new NotFoundException('Sale not found.');
    return { ...sale, lines: sale.lines.map(({ refundLines, ...l }) => ({ ...l, refundedPacks: refundLines.filter(r => r.refund.status !== 'REJECTED').reduce((n, r) => n + r.packs, 0) })) };
  }

  @Get('sales') async sales(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const all = can(me, 'sale.view'), siteId = siteFilter(me, query.siteId, all ? 'sale.view' : 'sale.create'), page = readPage(query.page), pageSize = 30, soldAt = dateRange(query.from, query.to);
    const where: Prisma.SaleWhereInput = { shift: { till: { siteId } }, ...(all ? {} : { cashierId: me.id }), ...(Object.keys(soldAt).length ? { soldAt } : {}), ...(query.q ? { receiptNo: { contains: query.q.trim().slice(0, 40), mode: 'insensitive' } } : {}) };
    const [sales, total] = await prisma.$transaction([prisma.sale.findMany({ where, include: { cashier: { select: { name: true } }, payments: { select: { method: true } }, refunds: { select: { status: true, amountUsd: true } }, _count: { select: { lines: true } } }, orderBy: { soldAt: 'desc' }, take: pageSize, skip: (page - 1) * pageSize }), prisma.sale.count({ where })]);
    return { sales, total, page, pageSize };
  }
  /** Finds one receipt at this pharmacy by its exact number, for a return or a reprint. */
  @Get('sales/find') async find(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Pharmacy'), receiptNo = str(query.receiptNo, 'Receipt number', 40).toUpperCase(); need(me, ['sale.create', 'sale.view'], siteId);
    const sale = await prisma.sale.findFirst({ where: { receiptNo, shift: { till: { siteId } } }, select: { id: true } });
    if (!sale) throw new NotFoundException('No receipt with that number at this pharmacy.');
    return this.receipt(sale.id);
  }
  @Post('sales/:id/reprint') async reprint(@CurrentUser() me: Me, @Param('id') id: string) {
    const sale = await this.sale(me, id);
    await audit(prisma, me, 'RECEIPT_REPRINTED', 'SALE', id, `Reprinted receipt ${sale.receiptNo}`, { siteId: sale.shift.till.site.id });
    return { ok: true };
  }
  @Get('sales/:id') async sale(@CurrentUser() me: Me, @Param('id') id: string) {
    const sale = await this.receipt(id);
    if (sale.cashierId !== me.id) need(me, ['sale.create', 'sale.view', 'refund.approve'], sale.shift.till.site.id);
    return sale;
  }

  // ── Refunds: the till raises, a pharmacist approves, then stock and cash move ──
  @Get('refunds') refunds(@CurrentUser() me: Me, @Query('status') status?: string) {
    return prisma.refund.findMany({ where: { ...(status ? { status: oneOf(status, ['PENDING', 'APPROVED', 'REJECTED'] as const, 'status') } : {}), shift: { till: { siteId: siteFilter(me, undefined, 'refund.approve', 'sale.view') } } }, include: { sale: { select: { id: true, receiptNo: true } }, raisedBy: { select: { id: true, name: true } }, decidedBy: { select: { name: true } }, shift: { select: { till: { select: { name: true, site: { select: { code: true } } } } } }, lines: { include: { saleLine: { select: { description: true } } } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
  @Post('sales/:id/refunds') async raiseRefund(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input), reason = str(data.reason, 'Reason', 300), method = oneOf(data.method, ['CASH', 'MOBILE_MONEY', 'CARD'] as const, 'refund method'), currency = oneOf(data.currency, CURRENCIES, 'currency');
    const wanted = list(data.lines, 'items', 1, 100).map(l => ({ saleLineId: str(l.saleLineId, 'Item'), packs: int(l.packs, 'Quantity', 1, 10_000), resellable: l.resellable === true }));
    unique(wanted.map(w => w.saleLineId), 'Add each item once.');
    return transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "TillShift" WHERE "cashierId" = ${me.id} AND "closedAt" IS NULL FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Sale" WHERE "id" = ${id} FOR UPDATE`;
      const sale = await tx.sale.findUnique({ where: { id }, include: { ...saleView, lines: { include: { refundLines: { include: { refund: true } } } } } });
      const shift = await tx.tillShift.findFirst({ where: { cashierId: me.id, closedAt: null }, include: { till: true } });
      if (!shift) throw new ConflictException('Open a till shift before raising a refund.');
      if (!sale || sale.shift.till.site.id !== shift.till.siteId) throw new NotFoundException('This receipt was not sold at this pharmacy.');
      need(me, 'sale.create', shift.till.siteId);
      const parts = wanted.map(w => {
        const line = sale.lines.find(l => l.id === w.saleLineId); if (!line) throw new BadRequestException('Item not found on this receipt.');
        const before = line.refundLines.filter(r => r.refund.status !== 'REJECTED').reduce((n, r) => n + r.packs, 0);
        if (before + w.packs > line.packs) throw new ConflictException(`Only ${line.packs - before} of ${line.description} can still be refunded.`);
        // Refund what was paid after any discount; the last pack takes the odd cent.
        const between = (whole: Money) => cents(whole.mul(before + w.packs).div(line.packs)).sub(cents(whole.mul(before).div(line.packs)));
        return { amount: between(line.lineTotal), aid: between(line.aidUsd) };
      });
      const amountUsd = sum(parts.map(p => p.amount)), aidUsd = sum(parts.map(p => p.aid));
      if (amountUsd.lte(0)) throw new BadRequestException('Nothing was paid for these items.');
      // Medical aid and account shares go back where they came from; only the rest is handed to the customer.
      const earlier = sale.refunds.filter(r => r.status !== 'REJECTED'), paidBy = (by: PaymentMethod) => sum(sale.payments.filter(p => p.method === by).map(p => p.amountUsd)), ownShare = sale.total.sub(paidBy('MEDICAL_AID')), rest = amountUsd.sub(aidUsd);
      const accountUsd = ownShare.gt(0) ? Prisma.Decimal.min(cents(paidBy('ACCOUNT').mul(sum(earlier.map(r => r.amountUsd.sub(r.aidUsd))).add(rest)).div(ownShare)).sub(sum(earlier.map(r => r.accountUsd))), rest) : zero, toCustomer = rest.sub(accountUsd);
      if (toCustomer.gt(0) && !sale.payments.some(p => p.method === method)) throw new BadRequestException('Refund by a method the customer paid with.');
      const perUsd = currency === 'USD' ? new Prisma.Decimal(1) : sale.payments.find(p => p.currency === currency)?.perUsd ?? (await currentRates(tx)).find(r => r.currency === currency)?.perUsd;
      if (!perUsd) throw new ConflictException(`No ${currency} exchange rate has been set.`);
      const refund = await tx.refund.create({ data: { saleId: id, shiftId: shift.id, raisedById: me.id, reason, method, currency, amountUsd, aidUsd, accountUsd, amount: cents(toCustomer.mul(perUsd)), lines: { create: wanted } } });
      await audit(tx, me, 'REFUND_RAISED', 'REFUND', refund.id, `Raised a refund of USD ${amountUsd.toFixed(2)} on receipt ${sale.receiptNo}`, { siteId: shift.till.siteId, details: { reason } });
      return refund;
    });
  }
  @Post('refunds/:id/decision') async decideRefund(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const decision = oneOf(body(input).decision, ['APPROVED', 'REJECTED'] as const, 'decision');
    await transaction(async tx => {
      const where = await tx.refund.findUnique({ where: { id }, select: { shiftId: true, shift: { select: { till: { select: { siteId: true } } } } } });
      if (!where) throw new NotFoundException('Refund not found.');
      const { siteId } = where.shift.till; need(me, 'refund.approve', siteId);
      await tx.$queryRaw`SELECT "id" FROM "TillShift" WHERE "id" = ${where.shiftId} FOR UPDATE`;
      await lockSite(tx, siteId);
      // Read after locking, so that two refunds on one receipt cannot return the same units.
      const refund = await tx.refund.findUniqueOrThrow({ where: { id }, include: { sale: { include: { dispensing: { select: { reference: true, branchId: true } } } }, lines: { include: { saleLine: true } } } });
      if (decision === 'APPROVED') notOwnWork(me, refund.raisedById, 'refund');
      const { count } = await tx.refund.updateMany({ where: { id, status: 'PENDING', shift: { closedAt: null } }, data: { status: decision, decidedById: me.id, decidedAt: new Date() } });
      if (!count) throw new ConflictException('This refund has already been decided.');
      if (decision === 'APPROVED' && refund.accountUsd.gt(0)) {
        const account = await lockAccount(tx, refund.sale.customerId);
        if (account) await tx.accountEntry.create({ data: { accountId: account.id, type: 'REFUND', amount: refund.accountUsd.neg(), saleId: refund.saleId, refundId: id, actorId: me.id } });
      }
      // Only units that never left the counter go back on sale. Medicine a patient brings back is refunded, and the stock stays as it is.
      const back = refund.lines.filter(l => l.resellable), { dispensing } = refund.sale;
      if (decision === 'APPROVED' && back.length && dispensing) {
        const given = await dispensed(tx, dispensing.branchId, dispensing.reference), lines = back.flatMap(({ saleLine, packs }) => stillOut(given, saleLine.productId, saleLine.quantity / saleLine.packs * packs)), byBatch = new Map<string, number>();
        for (const l of lines) byBatch.set(l.batchId, l.quantity + (byBatch.get(l.batchId) || 0));
        if (byBatch.size) await takeBack(tx, me, siteId, dispensing.reference, `R-${id}`, 'Refunded before leaving the counter', [...byBatch].map(([batchId, quantity]) => ({ batchId, quantity })));
      }
      await audit(tx, me, 'REFUND_DECIDED', 'REFUND', id, `${decision === 'APPROVED' ? 'Approved' : 'Rejected'} a refund of USD ${refund.amountUsd.toFixed(2)} on receipt ${refund.sale.receiptNo}`, { siteId });
    });
    return { ok: true };
  }
}
