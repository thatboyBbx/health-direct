import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, Me, need } from '../common/access';
import { prisma } from '../common/prisma';
import { oneOf, str } from '../common/validate';

/** The record of what pharmacists have released. New releases are made by approving an order (see orders.controller.ts). */
@Controller('prescriptions')
export class PrescriptionsController {
  @Get() list(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Pharmacy'); need(me, 'prescription.manage', siteId);
    return prisma.prescription.findMany({ where: { siteId, ...(query.status ? { status: oneOf(query.status, ['READY', 'COMPLETED', 'CANCELLED'] as const, 'status') } : {}) }, include: { patient: { select: { id: true, name: true, phone: true } }, releasedBy: { select: { name: true } }, order: { select: { number: true } }, items: { include: { product: { select: { id: true, name: true, brandName: true, strength: true, unit: true } } } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  }
}
