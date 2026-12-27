import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Put, Query } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, notOwnWork } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, date, dateRange, decimal, Input, int, oneOf, optional, phone, str, today, todayText } from '../common/validate';
import { lockSite } from '../stock/ledger';
import { checkShelf, handOver, takeBack } from './counter-stock';
import { capLeft, lockPlan } from './medical-aids.controller';
import { Amount, Basket, PRESCRIPTION_ONLY, priceBasket, readAmount, readLines, reviewReasons, AidTerms, zero } from './basket';

const OPEN: OrderStatus[] = ['SAVED', 'QUEUED', 'AWAITING_PHARMACIST', 'APPROVED', 'DENIED', 'OUT_FOR_DELIVERY'], EDITABLE: OrderStatus[] = ['SAVED', 'QUEUED', 'AWAITING_PHARMACIST', 'APPROVED', 'DENIED'];
const view = {
  customer: { select: { id: true, name: true, phone: true, address: true, medicalAidName: true, memberNo: true, allergies: true } }, createdBy: { select: { id: true, name: true } }, reviewedBy: { select: { name: true } }, aidPlan: { select: { id: true, name: true, method: true } }, scriptIssue: { select: { script: { select: { id: true, number: true } } } }, prescription: { select: { number: true, prescriberName: true, prescriberRegNo: true, issuedOn: true } },
  lines: { include: { pack: { include: { product: { select: { id: true, name: true, brandName: true, strength: true, unit: true, supplyCategory: true } } } } } },
} satisfies Prisma.SaleOrderInclude;
type Order = Prisma.SaleOrderGetPayload<{ include: typeof view }>;

export const orderDiscount = (o: { discountType: Amount['type'] | null; discountValue: Prisma.Decimal | null }): Amount | null => o.discountType && o.discountValue ? { type: o.discountType, value: o.discountValue } : null;
/** The terms exactly as the pharmacist approved them, so a later change to the policy never alters an approved order. */
export const orderAid = (o: { aidPlanId: string | null; aidType: Amount['type'] | null; aidValue: Prisma.Decimal | null; aidMaxUsd: Prisma.Decimal | null; lines: { packId: string; aidCovered: boolean; aidFixed: Prisma.Decimal | null }[] }): AidTerms | null => !o.aidPlanId && !o.aidType ? null : {
  covered: new Set(o.lines.filter(l => l.aidCovered).map(l => l.packId)), amount: o.aidType && o.aidValue ? { type: o.aidType, value: o.aidValue } : null, fixed: new Map(o.lines.filter(l => l.aidFixed).map(l => [l.packId, l.aidFixed!])), max: o.aidMaxUsd,
};

export async function loadOrder(id: string, tx: Tx = prisma): Promise<Order> {
  const order = await tx.saleOrder.findUnique({ where: { id }, include: view });
  if (!order) throw new NotFoundException('Order not found.');
  return order;
}
const forStaff = (me: Me, o: Order): Order => can(me, 'prescription.manage', o.siteId) || !o.customer ? o : { ...o, customer: { ...o.customer, allergies: null } };
/** Locks the order and confirms that it is still the version this person was looking at. */
export async function lockOrder(tx: Tx, id: string, allowed: OrderStatus[], version?: number) {
  await tx.$queryRaw`SELECT "id" FROM "SaleOrder" WHERE "id" = ${id} FOR UPDATE`;
  const order = await loadOrder(id, tx);
  if (!allowed.includes(order.status) || (version !== undefined && order.version !== version)) throw new ConflictException('This order has just changed. Open it again to see the latest version.');
  return order;
}
const dropRelease = async (tx: Tx, prescriptionId: string | null) => { if (prescriptionId) await tx.prescription.updateMany({ where: { id: prescriptionId, status: 'READY' }, data: { status: 'CANCELLED' } }); };

export async function saveOrder(tx: Tx, me: Me, siteId: string, data: Input, existing?: Order) {
  const action = oneOf(data.action, ['SAVE', 'QUEUE', 'REVIEW'] as const, 'action'), customerId = optional(data.customerId, 'Customer'), lines = readLines(data.lines), discount = readAmount(data.discount, 'Discount'), aidRequested = data.aidRequested === true;
  const discountReason = discount ? str(data.discount.reason, 'Discount reason', 200) : null;
  if (customerId && !await tx.patient.findUnique({ where: { id: customerId } })) throw new NotFoundException('Customer not found.');
  const basket = await priceBasket(tx, siteId, lines, discount);
  if (action === 'REVIEW' && !customerId && (basket.dispensary.length || aidRequested)) throw new BadRequestException('Add the customer’s name first. Only over-the-counter and cosmetic items can be sold anonymously.');
  let { queueNo = null, queuedAt = null } = existing || {};
  if (action === 'QUEUE' && !(queuedAt && queuedAt >= dateRange(todayText(), null).gte!)) {
    queueNo = ((await tx.saleOrder.aggregate({ where: { siteId, queuedAt: { gte: dateRange(todayText(), null).gte } }, _max: { queueNo: true } }))._max.queueNo || 0) + 1; queuedAt = new Date();
  }
  // Any change undoes an earlier approval: the pharmacist approved exactly what they saw.
  if (existing) { await dropRelease(tx, existing.prescriptionId); await tx.saleOrderLine.deleteMany({ where: { orderId: existing.id } }); }
  const values = {
    status: ({ SAVE: 'SAVED', QUEUE: 'QUEUED', REVIEW: 'AWAITING_PHARMACIST' } as const)[action], customerId, note: optional(data.note, 'Note', 500), total: basket.total, discountType: discount?.type ?? null, discountValue: discount?.value ?? null, discountReason, aidRequested,
    aidPlanId: null, aidMaxUsd: null, aidName: null, aidMemberNo: null, aidAuthNo: null, aidType: null, aidValue: null, aidUsd: 0, reviewedById: null, reviewedAt: null, reviewNote: null, prescriptionId: null, queueNo, queuedAt,
    lines: { create: lines.map(l => ({ packId: l.packId, packs: l.packs, directions: optional(l.raw.directions, 'Directions', 300) || '' })) },
  };
  const order = existing ? await tx.saleOrder.update({ where: { id: existing.id }, data: { ...values, version: { increment: 1 } } }) : await tx.saleOrder.create({ data: { ...values, siteId, createdById: me.id } });
  await audit(tx, me, `ORDER_${values.status}`, 'ORDER', order.id, `${{ SAVE: 'Saved', QUEUE: 'Queued', REVIEW: 'Sent to the pharmacist:' }[action]} order ${order.number}${queueNo && action === 'QUEUE' ? ` as number ${queueNo}` : ''}`, { siteId });
  return order.id;
}

/** Works out what the medical aid covers, from its policy or, for an aid that is not set up yet, from what the pharmacist enters. */
async function readAid(tx: Tx, order: Order, input: Input, lines: { packId: string; raw: Input }[]) {
  const covered = new Set(lines.filter(l => l.raw.aidCovered === true).map(l => l.packId)), planId = optional(input.planId, 'Medical aid'), memberNo = str(input.memberNo, 'Member number', 60).toUpperCase(), authNo = optional(input.authNo, 'Authorisation number', 60);
  if (!covered.size) throw new BadRequestException('Choose which items the medical aid covers.');
  if (!planId) {
    const name = str(input.name, 'Medical aid', 120), known = await tx.medicalAidPlan.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, isActive: true } });
    if (known) throw new BadRequestException(`Choose ${known.name} from the list, so that its policy is used.`);
    return { planId, name, memberNo, authNo, terms: { covered, amount: readAmount(input, 'Medical aid share')!, fixed: new Map(), max: null } as AidTerms };
  }
  const plan = await lockPlan(tx, planId), fixed = new Map(plan.prices.filter(p => covered.has(p.packId)).map(p => [p.packId, p.amount]));
  if (!plan.isActive) throw new ConflictException(`${plan.name} is no longer accepted.`);
  if (plan.method === 'FIXED') for (const l of order.lines.map(x => x.pack)) if (covered.has(l.id) && !fixed.has(l.id)) throw new BadRequestException(`${plan.name} has no price for ${l.product.name}, ${l.name}. Untick it, or ask Accounts to add the price.`);
  if (plan.method === 'FIXED' && [...covered].some(id => !fixed.has(id))) throw new BadRequestException(`${plan.name} has no price for one of the ticked items.`);
  // The aid may know of spending elsewhere, so a pharmacist can lower what is left but never raise it.
  const ours = await capLeft(tx, plan, memberNo, order.id), told = input.left === undefined || input.left === null || input.left === '' ? null : decimal(input.left, 'Amount left on the policy'), max = ours && told ? Prisma.Decimal.min(ours, told) : ours ?? told;
  return { planId, name: plan.name, memberNo, authNo, terms: { covered, amount: plan.method === 'PERCENT' ? { type: 'PERCENT', value: plan.percent! } : null, fixed, max } as AidTerms };
}
/** One line in the directors' discount log. The database refuses to change or delete it later. */
async function logDiscount(tx: Tx, me: Me, order: Order, decision: 'APPROVED' | 'REMOVED' | 'DENIED', note: string | null, basket?: Basket) {
  const discount = orderDiscount(order); if (!discount) return;
  // A refusal must still go through if a price has lapsed since; the log then keeps what was asked for.
  const priced = basket ?? await priceBasket(tx, order.siteId, order.lines, discount).catch(() => null);
  await tx.discountLog.create({ data: { orderId: order.id, siteId: order.siteId, decision, ...discount, subtotal: priced?.subtotal ?? order.total, amountUsd: priced?.discount ?? (discount.type === 'AMOUNT' ? discount.value : zero), reason: order.discountReason || '', note, requestedById: order.createdById, decidedById: me.id } });
}

/** Approves an order as edited: releases its dispensary items, updates the customer's medicines and fixes the medical aid share. */
export async function approve(tx: Tx, me: Me, order: Order, data: Input) {
  const { siteId } = order, lines = readLines(data.lines), byPack = new Map(lines.map(l => [l.packId, l])), directions = (packId: string) => optional(byPack.get(packId)?.raw.directions, 'Directions', 300) || '';
  const discount = data.removeDiscount === true ? null : orderDiscount(order), aidInput = data.aid ? body(data.aid) : null, aid = aidInput ? await readAid(tx, order, aidInput, lines) : null;
  const basket: Basket = await priceBasket(tx, siteId, lines, discount, aid?.terms);
  if (discount) notOwnWork(me, order.createdById, 'discount');
  if ((basket.dispensary.length || aid) && !order.customerId) throw new BadRequestException('Add the customer before approving dispensary items or medical aid.');
  await lockSite(tx, siteId);
  const needed = new Map<string, { quantity: number; name: string; packIds: string[]; controlled: boolean }>();
  for (const l of basket.lines) { const n = needed.get(l.productId) || { quantity: 0, name: l.name, packIds: [], controlled: basket.dispensary.includes(l) }; n.quantity += l.quantity; n.packIds.push(l.packId); needed.set(l.productId, n); }
  await checkShelf(tx, siteId, [...needed].map(([productId, n]) => ({ productId, ...n }))); // refuses now, not at the till
  await dropRelease(tx, order.prescriptionId);
  let prescriptionId: string | null = null;
  const controlled = [...needed].filter(([, n]) => n.controlled);
  if (controlled.length) {
    const scripted = basket.dispensary.some(l => PRESCRIPTION_ONLY.includes(l.supplyCategory));
    const script = scripted ? { prescriberName: str(data.prescriberName, 'Prescriber', 200), prescriberRegNo: optional(data.prescriberRegNo, 'Prescriber number', 60), issuedOn: date(data.issuedOn, 'prescription date') } : { prescriberName: null, prescriberRegNo: null, issuedOn: null };
    if (script.issuedOn && script.issuedOn > today()) throw new BadRequestException('The prescription date cannot be in the future.');
    const items = controlled.map(([productId, n]) => { const text = n.packIds.map(directions).find(Boolean); if (!text) throw new BadRequestException(`Add directions for ${n.name}.`); return { productId, quantity: n.quantity, directions: text }; });
    prescriptionId = (await tx.prescription.create({ data: { kind: scripted ? 'PRESCRIPTION' : 'PHARMACIST_INITIATED', siteId, patientId: order.customerId!, ...script, releasedById: me.id, items: { create: items } } })).id;
    for (const { productId, quantity, directions: text } of items) {
      const record = { quantity, directions: text, isActive: true, confirmedById: me.id, ...(script.prescriberName ? { prescriberName: script.prescriberName } : {}) };
      await tx.customerMedicine.upsert({ where: { patientId_productId: { patientId: order.customerId!, productId } }, create: { patientId: order.customerId!, productId, addedById: me.id, ...record }, update: record });
    }
  }
  if (aid) await tx.patient.update({ where: { id: order.customerId! }, data: { medicalAidName: aid.name, memberNo: aid.memberNo } });
  await tx.saleOrderLine.deleteMany({ where: { orderId: order.id } });
  await tx.saleOrder.update({ where: { id: order.id }, data: {
    status: 'APPROVED', version: { increment: 1 }, total: basket.total, aidUsd: basket.aidUsd, aidRequested: !!aid, aidName: aid?.name ?? null, aidMemberNo: aid?.memberNo ?? null, aidAuthNo: aid?.authNo ?? null, aidPlanId: aid?.planId ?? null, aidMaxUsd: aid?.terms.max ?? null, aidType: aid?.terms.amount?.type ?? null, aidValue: aid?.terms.amount?.value ?? null,
    ...(discount ? {} : { discountType: null, discountValue: null, discountReason: null }), reviewedById: me.id, reviewedAt: new Date(), reviewNote: optional(data.note, 'Note', 500), prescriptionId, lines: { create: lines.map(l => ({ packId: l.packId, packs: l.packs, directions: directions(l.packId), aidCovered: !!aid?.terms.covered.has(l.packId), aidFixed: aid?.terms.fixed.get(l.packId) ?? null })) },
  } });
  await logDiscount(tx, me, order, discount ? 'APPROVED' : 'REMOVED', optional(data.note, 'Note', 500), discount ? basket : undefined);
  const before = order.lines.map(l => `${l.packs} × ${l.pack.product.name}, ${l.pack.name}`), after = basket.lines.map(l => `${l.packs} × ${l.description}`);
  await audit(tx, me, 'ORDER_APPROVED', 'ORDER', order.id, `Approved order ${order.number}`, { siteId, details: { before, after, medicalAid: aid ? { name: aid.name, pays: basket.aidUsd, enteredByHand: !aid.planId } : undefined, discount: discount ? { amountUsd: basket.discount, reason: order.discountReason } : undefined } });
}

@Controller()
export class OrdersController {
  /** Everything open at one pharmacy, and who can approve. The till and the pharmacist both refresh this every few seconds. */
  @Get('orders/board') async board(@CurrentUser() me: Me, @Query('siteId') site?: string) {
    const siteId = str(site, 'Pharmacy'); need(me, ['sale.create', 'prescription.manage'], siteId);
    const fromClinics = can(me, 'prescription.manage', siteId) ? await prisma.script.count({ where: { siteId, status: 'SENT' } }) : 0;
    const [orders, onDuty] = await Promise.all([
      prisma.saleOrder.findMany({ where: { siteId, status: { in: OPEN } }, include: view, orderBy: [{ queuedAt: 'asc' }, { updatedAt: 'asc' }], take: 100 }),
      prisma.user.findMany({ where: { onDutySiteId: siteId, isActive: true, sessions: { some: { expiresAt: { gt: new Date() }, lastSeenAt: { gt: new Date(Date.now() - 30 * 60_000) } } } }, select: { id: true, name: true } }),
    ]);
    return { orders: orders.map(o => forStaff(me, o)), onDuty, fromClinics };
  }
  @Post('duty') async duty(@CurrentUser() me: Me, @Body() input: unknown) {
    const siteId = optional(body(input).siteId, 'Pharmacy'); if (siteId) need(me, 'prescription.manage', siteId);
    await transaction(async tx => {
      if (siteId && (await tx.branch.findUnique({ where: { id: siteId } }))?.type !== 'PHARMACY') throw new BadRequestException('Go on duty at a pharmacy.');
      await tx.user.update({ where: { id: me.id }, data: { onDutySiteId: siteId } });
      if (siteId !== me.onDutySiteId) await audit(tx, me, siteId ? 'ON_DUTY' : 'OFF_DUTY', 'USER', me.id, siteId ? 'Went on duty' : 'Went off duty', { siteId: siteId || me.onDutySiteId });
    });
    return { ok: true };
  }

  @Post('orders') async create(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Pharmacy'); need(me, 'sale.create', siteId);
    return forStaff(me, await loadOrder(await transaction(async tx => { await lockSite(tx, siteId); return saveOrder(tx, me, siteId, data); })));
  }
  @Put('orders/:id') async update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input), { siteId } = await loadOrder(id); need(me, 'sale.create', siteId);
    await transaction(async tx => { await lockSite(tx, siteId); const order = await lockOrder(tx, id, EDITABLE, int(data.version, 'Version')); if (order.scriptIssue) throw new ConflictException('This order comes from a prescription, so only the dispensary can change it. Sell other items separately.'); await saveOrder(tx, me, siteId, data, order); });
    return forStaff(me, await loadOrder(id));
  }
  /** A pharmacist starts and approves an order themselves, for example from a paper prescription. */
  @Post('orders/dispense') async dispense(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Pharmacy'); need(me, 'prescription.manage', siteId);
    return loadOrder(await transaction(async tx => {
      await lockSite(tx, siteId);
      const id = await saveOrder(tx, me, siteId, { action: 'REVIEW', customerId: str(data.customerId, 'Customer'), lines: data.lines });
      await approve(tx, me, await loadOrder(id, tx), data);
      return id;
    }));
  }

  @Post('orders/:id/review') async review(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input), decision = oneOf(data.decision, ['APPROVE', 'DENY'] as const, 'decision'), { siteId } = await loadOrder(id); need(me, 'prescription.manage', siteId);
    await transaction(async tx => {
      const order = await lockOrder(tx, id, ['AWAITING_PHARMACIST'], int(data.version, 'Version'));
      if (decision === 'APPROVE') return approve(tx, me, order, data);
      const reviewNote = str(data.note, 'Reason', 500);
      await tx.saleOrder.update({ where: { id }, data: { status: 'DENIED', version: { increment: 1 }, reviewedById: me.id, reviewedAt: new Date(), reviewNote } });
      await logDiscount(tx, me, order, 'DENIED', reviewNote);
      await audit(tx, me, 'ORDER_DENIED', 'ORDER', id, `Denied order ${order.number}`, { siteId, details: { reason: reviewNote } });
    });
    return forStaff(me, await loadOrder(id));
  }

  @Post('orders/:id/cancel') async cancel(@CurrentUser() me: Me, @Param('id') id: string) {
    const { siteId } = await loadOrder(id); need(me, ['sale.create', 'prescription.manage'], siteId);
    await transaction(async tx => {
      const order = await lockOrder(tx, id, EDITABLE);
      await dropRelease(tx, order.prescriptionId);
      await tx.saleOrder.update({ where: { id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
      await audit(tx, me, 'ORDER_CANCELLED', 'ORDER', id, `Cancelled order ${order.number}`, { siteId });
    });
    return { ok: true };
  }

  // ── Cash on delivery: stock is held when it leaves, and the sale is made when the money comes back ──
  @Post('orders/:id/deliver') async deliver(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input), { siteId } = await loadOrder(id); need(me, 'sale.create', siteId);
    const deliveryAddress = str(data.address, 'Delivery address', 300), deliveryPhone = phone(str(data.phone, 'Phone', 40)), driver = str(data.driver, 'Driver', 120);
    await transaction(async tx => {
      await lockSite(tx, siteId);
      const order = await lockOrder(tx, id, ['SAVED', 'QUEUED', 'APPROVED'], int(data.version, 'Version'));
      if (!order.customerId) throw new BadRequestException('Add the customer before sending a delivery.');
      const basket = await priceBasket(tx, siteId, order.lines, orderDiscount(order), orderAid(order));
      if (order.status !== 'APPROVED' && reviewReasons(basket, order.aidRequested).length) throw new ConflictException('The pharmacist must approve this order before it leaves.');
      // The stock leaves the books with the driver. The version makes each trip its own reference.
      const dispensingRef = `D-${order.number}-${order.version}`; await handOver(tx, me, siteId, dispensingRef, basket.lines);
      await tx.saleOrder.update({ where: { id }, data: { status: 'OUT_FOR_DELIVERY', dispensingRef, version: { increment: 1 }, total: basket.total, aidUsd: basket.aidUsd, deliveryAddress, deliveryPhone, driver, sentAt: new Date() } });
      await audit(tx, me, 'ORDER_SENT_OUT', 'ORDER', id, `Sent order ${order.number} out for delivery with ${driver}`, { siteId });
    });
    return forStaff(me, await loadOrder(id));
  }
  @Post('orders/:id/undelivered') async undelivered(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const reason = str(body(input).reason, 'Reason', 300), { siteId } = await loadOrder(id); need(me, 'sale.create', siteId);
    await transaction(async tx => {
      await lockSite(tx, siteId);
      const order = await lockOrder(tx, id, ['OUT_FOR_DELIVERY']);
      if (order.dispensingRef) await takeBack(tx, me, siteId, order.dispensingRef, `${order.dispensingRef}-BACK`, 'Delivery came back');
      await tx.saleOrder.update({ where: { id }, data: { status: order.reviewedById ? 'APPROVED' : 'SAVED', dispensingRef: null, version: { increment: 1 }, note: `Not delivered: ${reason}` } });
      await audit(tx, me, 'DELIVERY_RETURNED', 'ORDER', id, `Order ${order.number} came back undelivered`, { siteId, details: { reason } });
    });
    return forStaff(me, await loadOrder(id));
  }
}
