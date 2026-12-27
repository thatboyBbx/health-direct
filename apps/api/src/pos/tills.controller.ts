import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, notOwnWork, siteFilter } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, decimal, list, oneOf, optional, str, unique } from '../common/validate';

export const CURRENCIES = ['USD', 'ZWG'] as const;
const zero = new Prisma.Decimal(0);
const shiftView = { till: { include: { site: { select: { id: true, code: true, name: true, address: true, phone: true } } } }, cashier: { select: { id: true, name: true } }, approvedBy: { select: { name: true } }, cashCounts: { orderBy: { currency: 'asc' as const } } } satisfies Prisma.TillShiftInclude;

/** Cash that should be in the drawer: float + cash taken - change given + cash paid into accounts - cash refunds. */
async function expectedCash(tx: Tx, shiftId: string) {
  const [counts, payments, accounts, refunds] = [
    await tx.tillShiftCount.findMany({ where: { shiftId } }),
    await tx.payment.groupBy({ by: ['currency'], where: { method: 'CASH', sale: { shiftId } }, _sum: { amount: true } }),
    await tx.accountEntry.groupBy({ by: ['currency'], where: { type: 'PAYMENT', method: 'CASH', shiftId }, _sum: { tendered: true } }),
    await tx.refund.groupBy({ by: ['currency'], where: { method: 'CASH', status: 'APPROVED', shiftId }, _sum: { amount: true } }),
  ];
  return Object.fromEntries(CURRENCIES.map(c => [c, (counts.find(x => x.currency === c)?.openingFloat ?? zero).add(payments.find(x => x.currency === c)?._sum.amount ?? 0).add(accounts.find(x => x.currency === c)?._sum.tendered ?? 0).sub(refunds.find(x => x.currency === c)?._sum.amount ?? 0)])) as Record<typeof CURRENCIES[number], Prisma.Decimal>;
}
function readCash(value: unknown, field: string) {
  const rows = list(value, 'currencies', 1, CURRENCIES.length).map(r => ({ currency: oneOf(r.currency, CURRENCIES, 'currency'), amount: decimal(r[field], 'Cash amount') }));
  unique(rows.map(r => r.currency), 'Enter each currency once.');
  return CURRENCIES.map(currency => ({ currency, amount: rows.find(r => r.currency === currency)?.amount ?? zero }));
}

@Controller()
export class TillsController {
  @Get('tills') tills(@CurrentUser() me: Me, @Query('siteId') siteId?: string) {
    return prisma.till.findMany({ where: { siteId: siteFilter(me, siteId, 'sale.create', 'sale.view', 'till.manage') }, include: { site: { select: { code: true, name: true } }, shifts: { where: { closedAt: null }, select: { cashier: { select: { name: true } }, openedAt: true } } }, orderBy: [{ siteId: 'asc' }, { code: 'asc' }] });
  }
  @Post('tills') async createTill(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'till.manage');
    const data = body(input), siteId = str(data.siteId, 'Pharmacy'), name = str(data.name, 'Till name', 60), code = str(data.code, 'Till code', 4).toUpperCase();
    if (!/^[A-Z0-9]{1,4}$/.test(code)) throw new BadRequestException('Till code must be 1–4 letters or numbers.');
    return transaction(async tx => {
      const site = await tx.branch.findUnique({ where: { id: siteId } });
      if (site?.type !== 'PHARMACY' || !site.isActive) throw new BadRequestException('Tills belong to an active pharmacy.');
      if (await tx.till.findUnique({ where: { siteId_code: { siteId, code } } })) throw new ConflictException('This pharmacy already has a till with that code.');
      const till = await tx.till.create({ data: { siteId, name, code } });
      await audit(tx, me, 'TILL_CREATED', 'TILL', till.id, `Created ${name} (${site.code}-${code})`, { siteId });
      return till;
    });
  }
  @Patch('tills/:id') async updateTill(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'till.manage');
    const name = str(body(input).name, 'Till name', 60), isActive = body(input).isActive !== false;
    await transaction(async tx => {
      if (!isActive && await tx.tillShift.count({ where: { tillId: id, closedAt: null } })) throw new ConflictException('Close the open shift on this till first.');
      const till = await tx.till.update({ where: { id }, data: { name, isActive } });
      await audit(tx, me, 'TILL_UPDATED', 'TILL', id, `Updated ${name}${isActive ? '' : ' (inactive)'}`, { siteId: till.siteId });
    });
    return { ok: true };
  }

  @Get('shifts/current') async current(@CurrentUser() me: Me) {
    need(me, 'sale.create');
    return { shift: await prisma.tillShift.findFirst({ where: { cashierId: me.id, closedAt: null }, include: shiftView }) };
  }
  @Get('shifts') async shifts(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const all = can(me, 'shift.approve') || can(me, 'sale.view');
    const siteId = siteFilter(me, query.siteId, ...(all ? ['shift.approve', 'sale.view'] as const : ['sale.create'] as const));
    const shifts = await prisma.tillShift.findMany({ where: { till: { siteId }, ...(all ? {} : { cashierId: me.id }), ...(query.waiting === 'true' ? { closedAt: { not: null }, approvedAt: null } : {}) }, include: { ...shiftView, _count: { select: { sales: true } } }, orderBy: { openedAt: 'desc' }, take: 100 });
    const totals = await prisma.sale.groupBy({ by: ['shiftId'], where: { shiftId: { in: shifts.map(s => s.id) } }, _sum: { total: true } });
    return shifts.map(s => ({ ...s, salesTotal: totals.find(t => t.shiftId === s.id)?._sum.total ?? '0' }));
  }
  @Post('shifts') async open(@CurrentUser() me: Me, @Body() input: unknown) {
    const tillId = str(body(input).tillId, 'Till'), floats = readCash(body(input).floats, 'amount');
    return transaction(async tx => {
      const till = await tx.till.findUnique({ where: { id: tillId }, include: { site: true } });
      if (!till?.isActive || !till.site.isActive) throw new NotFoundException('Till not found.');
      need(me, 'sale.create', till.siteId);
      const open = await tx.tillShift.findFirst({ where: { closedAt: null, OR: [{ tillId }, { cashierId: me.id }] }, include: { cashier: true, till: true } });
      if (open) throw new ConflictException(open.cashierId === me.id ? `You already have an open shift on ${open.till.name}. Close it first.` : `${open.cashier.name} already has this till open.`);
      const shift = await tx.tillShift.create({ data: { tillId, cashierId: me.id, cashCounts: { create: floats.map(f => ({ currency: f.currency, openingFloat: f.amount })) } }, include: shiftView });
      await audit(tx, me, 'SHIFT_OPENED', 'SHIFT', shift.id, `Opened ${till.name} at ${till.site.code}`, { siteId: till.siteId, details: { floats } });
      return shift;
    });
  }
  /** The cashier counts before seeing what was expected. */
  @Post('shifts/:id/close') async close(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const counts = readCash(body(input).counts, 'amount'), closeNote = optional(body(input).note, 'Note', 500);
    return transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "TillShift" WHERE "id" = ${id} FOR UPDATE`;
      const shift = await tx.tillShift.findUnique({ where: { id }, include: shiftView });
      if (!shift || (shift.cashierId !== me.id && !can(me, 'shift.approve', shift.till.siteId))) throw new NotFoundException('Shift not found.');
      if (shift.closedAt) throw new ConflictException('This shift is already closed.');
      if (await tx.refund.count({ where: { shiftId: id, status: 'PENDING' } })) throw new ConflictException('A refund on this shift is waiting for a pharmacist. Have it decided before closing.');
      const expected = await expectedCash(tx, id), short = counts.some(c => !c.amount.eq(expected[c.currency]));
      if (short && !closeNote) throw new BadRequestException('The count does not match the till. Recount, or add a note and close.');
      for (const c of counts) await tx.tillShiftCount.upsert({ where: { shiftId_currency: { shiftId: id, currency: c.currency } }, create: { shiftId: id, currency: c.currency, openingFloat: 0, expected: expected[c.currency], counted: c.amount }, update: { expected: expected[c.currency], counted: c.amount } });
      const closed = await tx.tillShift.update({ where: { id }, data: { closedAt: new Date(), closeNote }, include: shiftView });
      await audit(tx, me, 'SHIFT_CLOSED', 'SHIFT', id, `Closed ${shift.till.name} at ${shift.till.site.code}`, { siteId: shift.till.siteId, details: { counts: counts.map(c => ({ currency: c.currency, expected: expected[c.currency], counted: c.amount })), note: closeNote } });
      return closed;
    });
  }
  @Post('shifts/:id/approve') async approve(@CurrentUser() me: Me, @Param('id') id: string) {
    await transaction(async tx => {
      const shift = await tx.tillShift.findUnique({ where: { id }, include: shiftView });
      if (!shift) throw new NotFoundException('Shift not found.');
      need(me, 'shift.approve', shift.till.siteId); notOwnWork(me, shift.cashierId, 'cash-up');
      const { count } = await tx.tillShift.updateMany({ where: { id, closedAt: { not: null }, approvedAt: null }, data: { approvedById: me.id, approvedAt: new Date() } });
      if (!count) throw new ConflictException('This shift is still open or already approved.');
      await audit(tx, me, 'SHIFT_APPROVED', 'SHIFT', id, `Approved ${shift.cashier.name}’s cash-up on ${shift.till.name} at ${shift.till.site.code}`, { siteId: shift.till.siteId });
    });
    return { ok: true };
  }
}
