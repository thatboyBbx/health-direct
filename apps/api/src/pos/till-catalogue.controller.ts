import { Controller, Get, Query } from '@nestjs/common';
import { Prisma, SupplyCategory } from '@prisma/client';
import { describeProducts, productView } from '../catalogue/catalogue.controller';
import { CurrentUser, Me, need } from '../common/access';
import { prisma } from '../common/prisma';
import { dateRange, oneOf, page as readPage, str, today, todayText } from '../common/validate';
import { DISPENSARY, OVER_THE_COUNTER } from './basket';

const GROUPS: Record<string, SupplyCategory[]> = { ALL: [...OVER_THE_COUNTER, 'NOT_A_MEDICINE', ...DISPENSARY], OTC: OVER_THE_COUNTER, COSMETICS: ['NOT_A_MEDICINE'], DISPENSARY };

@Controller('till')
export class TillCatalogueController {
  /**
   * Product cards, most wanted first. Each sale at this pharmacy in the last 30 days counts, and a sale
   * loses half its weight every three days, so what is selling now overtakes the everyday items.
   */
  @Get('products') async products(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Pharmacy'); need(me, ['sale.create', 'prescription.manage'], siteId);
    const group = oneOf(query.group || 'ALL', Object.keys(GROUPS), 'group'), page = readPage(query.page), pageSize = 24, words = (query.q || '').slice(0, 120).toLowerCase().split(/\s+/).filter(Boolean);
    const matching = await prisma.product.findMany({ where: { isActive: true, supplyCategory: { in: GROUPS[group] }, AND: words.map(word => ({ searchText: { contains: word } })) }, select: { id: true, name: true, strength: true, isCommon: true } });
    const demand = new Map((await prisma.$queryRaw<{ id: string; score: number; week: number }[]>`
      SELECT l."productId" AS "id", SUM(POWER(0.5, EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP AT TIME ZONE 'UTC' - s."soldAt")) / 259200))::float AS "score", (COUNT(DISTINCT s."id") FILTER (WHERE s."soldAt" > CURRENT_TIMESTAMP AT TIME ZONE 'UTC' - INTERVAL '7 days'))::int AS "week"
      FROM "SaleLine" l JOIN "Sale" s ON s."id" = l."saleId" JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId"
      WHERE t."siteId" = ${siteId} AND s."soldAt" > CURRENT_TIMESTAMP AT TIME ZONE 'UTC' - INTERVAL '30 days' GROUP BY l."productId"`).map(d => [d.id, d]));
    const stock = new Map((await prisma.$queryRaw<{ id: string; free: number }[]>`SELECT k."productId" AS "id", SUM(x."onHand" - x."reserved")::int AS "free" FROM "StockBalance" x JOIN "StockBatch" k ON k."id" = x."batchId" WHERE x."siteId" = ${siteId} AND x."status" = 'AVAILABLE' AND k."expiryDate" >= ${today()} GROUP BY 1`).map(s => [s.id, s.free]));
    const levels = new Map((await prisma.stockLevel.findMany({ where: { siteId } })).map(l => [l.productId, l.reorderPoint])), isLow = (id: string) => levels.has(id) && (stock.get(id) || 0) <= levels.get(id)!;
    const listed = matching.filter(p => query.low !== 'true' || isLow(p.id)).sort((a, b) =>
      Number(!!stock.get(b.id)) - Number(!!stock.get(a.id)) || (demand.get(b.id)?.score || 0) - (demand.get(a.id)?.score || 0) || Number(b.isCommon) - Number(a.isCommon) || a.name.localeCompare(b.name) || a.strength.localeCompare(b.strength));
    const ids = listed.slice((page - 1) * pageSize, page * pageSize).map(p => p.id), rows = await prisma.product.findMany({ where: { id: { in: ids } }, include: productView });
    const products = (await describeProducts(me, ids.map(id => rows.find(r => r.id === id)!), siteId)).map(p => ({ ...p, soldThisWeek: demand.get(p.id)?.week || 0, isLow: isLow(p.id) }));
    return { products, total: listed.length, page, pageSize, summary: { products: matching.length, units: matching.reduce((n, p) => n + (stock.get(p.id) || 0), 0), low: matching.filter(p => isLow(p.id)).length } };
  }

  @Get('today') async totals(@CurrentUser() me: Me, @Query('siteId') site?: string) {
    const siteId = str(site, 'Pharmacy'); need(me, 'sale.create', siteId);
    const { _sum, _count } = await prisma.sale.aggregate({ where: { shift: { till: { siteId } }, soldAt: dateRange(todayText(), todayText()) }, _sum: { total: true }, _count: true });
    return { total: _sum.total ?? '0', sales: _count };
  }
}
