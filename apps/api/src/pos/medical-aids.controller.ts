import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { AidCapPeriod, AidMethod, Prisma } from '@prisma/client';
import { audit, CurrentUser, Me, need } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, dateRange, decimal, list, oneOf, optional, str, todayText, unique } from '../common/validate';
import { Money, zero } from './basket';

const view = { prices: { include: { pack: { select: { id: true, name: true, unitsPerPack: true, product: { select: { id: true, name: true, brandName: true, strength: true } } } } }, orderBy: { packId: 'asc' as const } } } satisfies Prisma.MedicalAidPlanInclude;
type Plan = Prisma.MedicalAidPlanGetPayload<{ include: typeof view }>;

/** Locks the policy, so that two pharmacies cannot both use the last of one member's cap. */
export async function lockPlan(tx: Tx, id: string): Promise<Plan> {
  await tx.$queryRaw`SELECT "id" FROM "MedicalAidPlan" WHERE "id" = ${id} FOR UPDATE`;
  const plan = await tx.medicalAidPlan.findUnique({ where: { id }, include: view });
  if (!plan) throw new NotFoundException('Medical aid not found.');
  return plan;
}
/** What this member can still claim here. Approved orders count at once, and approved refunds give the amount back. null means no cap. */
export async function capLeft(tx: Tx, plan: { id: string; capUsd: Money | null; capPeriod: AidCapPeriod | null }, memberNo: string, exceptOrderId?: string): Promise<Money | null> {
  if (!plan.capUsd) return null;
  if (plan.capPeriod === 'SALE') return plan.capUsd;
  const from = dateRange(plan.capPeriod === 'MONTH' ? `${todayText().slice(0, 8)}01` : `${todayText().slice(0, 5)}01-01`, null).gte;
  const orders = await tx.saleOrder.findMany({ where: { aidPlanId: plan.id, aidMemberNo: memberNo, status: { in: ['APPROVED', 'OUT_FOR_DELIVERY', 'COMPLETED'] }, reviewedAt: { gte: from }, ...(exceptOrderId ? { id: { not: exceptOrderId } } : {}) }, select: { aidUsd: true, sale: { select: { refunds: { where: { status: 'APPROVED' }, select: { aidUsd: true } } } } } });
  const used = orders.reduce((n, o) => n.add(o.aidUsd).sub((o.sale?.refunds || []).reduce((r, x) => r.add(x.aidUsd), zero)), zero);
  return Prisma.Decimal.max(plan.capUsd.sub(used), 0);
}

function readPlan(input: unknown) {
  const data = body(input), method = oneOf(data.method, Object.values(AidMethod), 'way of paying'), percent = method === 'PERCENT' ? decimal(data.percent, 'Percentage', 2, '0.01') : null;
  if (percent?.gt(100)) throw new BadRequestException('The percentage cannot be more than 100.');
  const capPeriod = data.capPeriod ? oneOf(data.capPeriod, Object.values(AidCapPeriod), 'cap period') : null, capUsd = capPeriod ? decimal(data.capUsd, 'Spending cap', 2, '0.01') : null;
  const prices = method === 'FIXED' ? list(data.prices, 'prices', 0, 5000).map(p => ({ packId: str(p.packId, 'Medicine'), amount: decimal(p.amount, 'Amount', 2, '0.01') })) : [];
  unique(prices.map(p => p.packId), 'Each pack can have only one price.');
  return { plan: { name: str(data.name, 'Name', 120), method, percent, capUsd, capPeriod, isActive: data.isActive !== false }, prices };
}

@Controller('medical-aids')
export class MedicalAidsController {
  @Get() plans(@CurrentUser() me: Me) { need(me, ['aid.manage', 'prescription.manage', 'sale.create']); return prisma.medicalAidPlan.findMany({ include: view, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] }); }

  /** What one member has left under the cap, for the pharmacist's preview. The approval checks it again. */
  @Get(':id/left') async left(@CurrentUser() me: Me, @Param('id') id: string, @Query() query: Record<string, string>) {
    need(me, 'prescription.manage');
    const plan = await prisma.medicalAidPlan.findUnique({ where: { id } }); if (!plan) throw new NotFoundException('Medical aid not found.');
    return { left: await capLeft(prisma, plan, str(query.memberNo, 'Member number', 60).toUpperCase(), optional(query.orderId, 'Order') || undefined) };
  }
  @Post() create(@CurrentUser() me: Me, @Body() input: unknown) { return this.save(me, null, input); }
  @Put(':id') update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) { return this.save(me, id, input); }

  private async save(me: Me, id: string | null, input: unknown) {
    need(me, 'aid.manage');
    const { plan, prices } = readPlan(input);
    return transaction(async tx => {
      const before = id ? await lockPlan(tx, id) : null;
      if (await tx.medicalAidPlan.findFirst({ where: { name: { equals: plan.name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) } })) throw new ConflictException('A medical aid with this name already exists.');
      if (prices.length && await tx.productPack.count({ where: { id: { in: prices.map(p => p.packId) } } }) !== prices.length) throw new NotFoundException('One of the packs was not found.');
      if (id) await tx.medicalAidPrice.deleteMany({ where: { planId: id } });
      const saved = id ? await tx.medicalAidPlan.update({ where: { id }, data: { ...plan, prices: { create: prices } }, include: view }) : await tx.medicalAidPlan.create({ data: { ...plan, prices: { create: prices } }, include: view });
      const brief = (p: Plan) => ({ name: p.name, method: p.method, percent: p.percent, capUsd: p.capUsd, capPeriod: p.capPeriod, isActive: p.isActive, prices: Object.fromEntries(p.prices.map(x => [`${x.pack.product.name} ${x.pack.product.strength}, ${x.pack.name}`, x.amount])) });
      await audit(tx, me, id ? 'MEDICAL_AID_UPDATED' : 'MEDICAL_AID_CREATED', 'MEDICAL_AID', saved.id, `${id ? 'Updated' : 'Added'} medical aid ${saved.name}`, { details: { ...(before ? { before: brief(before) } : {}), after: brief(saved) } });
      return saved;
    });
  }
}
