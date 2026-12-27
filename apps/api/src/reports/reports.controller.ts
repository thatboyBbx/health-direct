import { Controller, Get, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { can, CurrentUser, Me, need, Permission, sitesWith } from '../common/access';
import { prisma } from '../common/prisma';
import { dateRange, page as readPage, str, today, todayText } from '../common/validate';

const only = (sites: string[] | null, column: Prisma.Sql) => sites ? Prisma.sql`AND ${column} IN (${Prisma.join(sites)})` : Prisma.empty;

@Controller()
export class ReportsController {
  /** What needs attention, limited to what this person can act on. */
  @Get('overview') async overview(@CurrentUser() me: Me) {
    const waiting: { key: string; label: string; count: number }[] = [];
    const where = (permission: Permission) => { const sites = sitesWith(me, permission); return sites ? { in: sites } : undefined; };
    const add = async (permission: Permission, key: string, label: string, count: (siteId: { in: string[] } | undefined) => Promise<number>) => { if (can(me, permission)) waiting.push({ key, label, count: await count(where(permission)) }); };
    await add('stock.supply', 'requests', 'Requests to confirm', siteId => prisma.stockRequest.count({ where: { supplyingSiteId: siteId, status: 'REQUESTED' } }));
    await add('stock.supply', 'requests', 'Orders to dispatch', siteId => prisma.stockRequest.count({ where: { supplyingSiteId: siteId, status: 'APPROVED' } }));
    for (const p of ['stock.request', 'stock.receive'] as const) await add(p, 'requests', 'Deliveries to confirm', siteId => prisma.stockRequest.count({ where: { branchId: siteId, status: 'DISPATCHED' } }));
    await add('stock.approve', 'approvals', 'Stock adjustments to approve', siteId => prisma.stockAdjustment.count({ where: { siteId, status: 'PENDING', raisedById: { not: me.id } } }));
    await add('stock.approve', 'approvals', 'Shortages to resolve', () => prisma.stockDiscrepancy.count({ where: { outcome: 'OPEN' } }));
    await add('price.approve', 'approvals', 'Prices to approve', () => prisma.productPrice.count({ where: { status: 'PENDING' } }));
    await add('refund.approve', 'approvals', 'Refunds to approve', siteId => prisma.refund.count({ where: { status: 'PENDING', raisedById: { not: me.id }, shift: { till: { siteId } } } }));
    await add('shift.approve', 'approvals', 'Cash-ups to approve', siteId => prisma.tillShift.count({ where: { closedAt: { not: null }, approvedAt: null, cashierId: { not: me.id }, till: { siteId } } }));
    await add('prescription.manage', 'prescriptions', 'Till orders to approve', siteId => prisma.saleOrder.count({ where: { siteId, status: 'AWAITING_PHARMACIST' } }));
    await add('prescription.manage', 'prescriptions', 'Prescriptions from clinics', siteId => prisma.script.count({ where: { siteId, status: 'SENT' } }));
    await add('product.classify', 'products', 'Products to classify', () => prisma.product.count({ where: { isActive: true, OR: [{ supplyCategory: 'UNCLASSIFIED' }, { taxCategoryId: null }] } }));

    let sites: object[] = [];
    if (can(me, 'report.view')) {
      const allowed = sitesWith(me, 'report.view'), now = today(), soon = new Date(now.getTime() + 90 * 86_400_000), day = dateRange(todayText(), todayText());
      sites = await prisma.$queryRaw<object[]>`
        SELECT b."id", b."code", b."name", b."address", b."type"::text AS "type",
          (SELECT COALESCE(SUM(s."total"), 0) FROM "Sale" s JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId" WHERE t."siteId" = b."id" AND s."soldAt" >= ${day.gte} AND s."soldAt" < ${day.lt})::text AS "salesToday",
          (SELECT COALESCE(ROUND(SUM(x."onHand" * k."unitCost"), 2), 0) FROM "StockBalance" x JOIN "StockBatch" k ON k."id" = x."batchId" WHERE x."siteId" = b."id")::text AS "stockValue",
          (SELECT COUNT(*) FROM "StockBalance" x JOIN "StockBatch" k ON k."id" = x."batchId" WHERE x."siteId" = b."id" AND x."onHand" > 0 AND x."status" = 'AVAILABLE' AND k."expiryDate" <= ${soon})::int AS "expiring",
          (SELECT COALESCE(SUM(x."onHand"), 0) FROM "StockBalance" x WHERE x."siteId" = b."id" AND x."status" = 'QUARANTINED')::int AS "quarantined",
          (SELECT COUNT(*) FROM "StockLevel" l WHERE l."siteId" = b."id" AND l."reorderPoint" >= (SELECT COALESCE(SUM(x."onHand" - x."reserved"), 0) FROM "StockBalance" x JOIN "StockBatch" k ON k."id" = x."batchId" WHERE x."siteId" = b."id" AND k."productId" = l."productId" AND x."status" = 'AVAILABLE' AND k."expiryDate" >= ${now}))::int AS "lowStock"
        FROM "Branch" b WHERE b."isActive" AND b."type" IN ('WAREHOUSE', 'PHARMACY') ${only(allowed, Prisma.sql`b."id"`)} ORDER BY b."type", b."name", b."address"`;
    }
    return { waiting, sites };
  }

  /** Sales, refunds, tax and margin by pharmacy, and money taken by method. */
  @Get('reports/sales') async sales(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const allowed = sitesWith(me, 'sale.view'), range = dateRange(str(query.from, 'Start date'), str(query.to, 'End date')), scope = only(allowed, Prisma.sql`t."siteId"`), showCost = can(me, 'cost.view');
    const sites = await prisma.$queryRaw<{ siteId: string; code: string; name: string; address: string; sales: number; total: string; tax: string; refunds: string; cost: string }[]>`
      SELECT b."id" AS "siteId", b."code", b."name", b."address", COUNT(*)::int AS "sales", SUM(s."total")::text AS "total", SUM(s."tax")::text AS "tax",
        (SELECT COALESCE(SUM(r."amountUsd"), 0) FROM "Refund" r JOIN "TillShift" h2 ON h2."id" = r."shiftId" JOIN "Till" t2 ON t2."id" = h2."tillId" WHERE r."status" = 'APPROVED' AND t2."siteId" = b."id" AND r."decidedAt" >= ${range.gte} AND r."decidedAt" < ${range.lt})::text AS "refunds",
        (SELECT COALESCE(ROUND(SUM(k."quantity" * k."unitCost"), 2), 0) FROM "SaleLineBatch" k JOIN "SaleLine" l ON l."id" = k."saleLineId" JOIN "Sale" s2 ON s2."id" = l."saleId" JOIN "TillShift" h3 ON h3."id" = s2."shiftId" JOIN "Till" t3 ON t3."id" = h3."tillId" WHERE t3."siteId" = b."id" AND s2."soldAt" >= ${range.gte} AND s2."soldAt" < ${range.lt})::text AS "cost"
      FROM "Sale" s JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId" JOIN "Branch" b ON b."id" = t."siteId"
      WHERE s."soldAt" >= ${range.gte} AND s."soldAt" < ${range.lt} ${scope} GROUP BY b."id" ORDER BY SUM(s."total") DESC`;
    const methods = await prisma.$queryRaw`
      SELECT p."method"::text AS "method", p."currency", SUM(p."amount")::text AS "amount", SUM(p."amountUsd")::text AS "amountUsd" FROM "Payment" p JOIN "Sale" s ON s."id" = p."saleId" JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId"
      WHERE s."soldAt" >= ${range.gte} AND s."soldAt" < ${range.lt} ${scope} GROUP BY 1, 2 ORDER BY SUM(p."amountUsd") DESC`;
    const products = await prisma.$queryRaw`
      SELECT p."name", p."strength", p."unit", SUM(l."quantity")::int AS "quantity", SUM(l."lineTotal")::text AS "total" FROM "SaleLine" l JOIN "Product" p ON p."id" = l."productId" JOIN "Sale" s ON s."id" = l."saleId" JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId"
      WHERE s."soldAt" >= ${range.gte} AND s."soldAt" < ${range.lt} ${scope} GROUP BY p."id" ORDER BY SUM(l."lineTotal") DESC LIMIT 15`;
    const accountPayments = await prisma.$queryRaw`
      SELECT e."method"::text AS "method", e."currency", SUM(e."tendered")::text AS "amount", SUM(-e."amount")::text AS "amountUsd" FROM "AccountEntry" e JOIN "TillShift" h ON h."id" = e."shiftId" JOIN "Till" t ON t."id" = h."tillId"
      WHERE e."type" = 'PAYMENT' AND e."createdAt" >= ${range.gte} AND e."createdAt" < ${range.lt} ${scope} GROUP BY 1, 2`;
    return { accountPayments, sites: sites.map(({ cost, ...s }) => ({ ...s, ...(showCost ? { cost } : {}) })), methods, products };
  }

  /** Every discount a pharmacist decided on, for the directors. "Given" counts only discounts that reached a receipt. */
  @Get('reports/discounts') async discounts(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const allowed = sitesWith(me, 'discount.view'), createdAt = dateRange(str(query.from, 'Start date'), str(query.to, 'End date'));
    const found = await prisma.discountLog.findMany({ where: { createdAt, ...(allowed ? { siteId: { in: allowed } } : {}) }, orderBy: { createdAt: 'desc' }, take: 1000, include: { site: { select: { id: true, code: true, name: true, address: true } }, requestedBy: { select: { id: true, name: true } }, decidedBy: { select: { id: true, name: true } }, order: { select: { number: true, status: true, customer: { select: { name: true } }, sale: { select: { receiptNo: true, discount: true } }, discountLog: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } } } } } });
    // An order can be changed and approved again, so only its last decision can belong to the receipt.
    const entries = found.map(({ order: { discountLog, sale, ...order }, ...e }) => ({ ...e, order, receiptNo: e.decision === 'APPROVED' && sale && discountLog[0].id === e.id ? sale.receiptNo : null }));
    return { entries, more: found.length === 1000 };
  }

  @Get('audit') async audit(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    need(me, 'audit.view');
    const allowed = sitesWith(me, 'audit.view'), page = readPage(query.page), pageSize = 25, q = query.q ? str(query.q, 'Search', 100) : '', createdAt = dateRange(query.from, query.to), like = { contains: q, mode: 'insensitive' as const };
    const where: Prisma.AuditEventWhereInput = {
      ...(allowed ? { siteId: { in: allowed } } : {}), ...(query.siteId ? { siteId: allowed && !allowed.includes(query.siteId) ? '' : query.siteId } : {}), ...(query.action ? { action: str(query.action, 'Action', 60) } : {}), ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(Object.keys(createdAt).length ? { createdAt } : {}), ...(q ? { OR: [{ description: like }, { targetId: like }, { actorName: like }, { actorEmail: like }] } : {}),
    };
    const [events, total, actions] = await prisma.$transaction([prisma.auditEvent.findMany({ where, take: pageSize, skip: (page - 1) * pageSize, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], include: { actor: { select: { name: true, email: true } }, site: { select: { code: true } } } }), prisma.auditEvent.count({ where }), prisma.auditEvent.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } })]);
    return { events, total, page, pageSize, actions: actions.map(a => a.action) };
  }
}
