import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { currentPrices } from '../catalogue/pricing';
import { audit, can, CurrentUser, Me, need } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, date, Input, int, list, optional, phone, str, today, unique } from '../common/validate';
import { lockSite } from '../stock/ledger';
import { onShelf } from './counter-stock';
import { approve, loadOrder, saveOrder } from './orders.controller';
import { daysEarly, FullScript, scriptState, scriptView, settleScript } from './scripts';

type Item = { productId: string; quantity: number; directions: string };
function readItems(value: unknown): Item[] {
  const items = list(value, 'medicines', 1, 30).map(i => ({ productId: str(i.productId, 'Medicine'), quantity: int(i.quantity, 'Quantity', 1, 100_000), directions: str(i.directions, 'Directions', 300) }));
  unique(items.map(i => i.productId), 'Each medicine can be on a prescription once.');
  return items;
}
function readRepeats(data: Input) { const repeats = data.repeats ? int(data.repeats, 'Repeats', 0, 24) : 0; return { repeats, repeatDays: repeats ? int(data.repeatDays, 'Days between repeats', 1, 366) : null }; }
async function checkProducts(tx: Tx, items: Item[]) {
  if (await tx.product.count({ where: { id: { in: items.map(i => i.productId) }, isActive: true } }) !== items.length) throw new BadRequestException('One of these medicines is no longer sold.');
}
async function loadScript(id: string, tx: Tx = prisma) { const s = await tx.script.findUnique({ where: { id }, include: scriptView }); if (!s) throw new NotFoundException('Prescription not found.'); return s; }
async function lockScript(tx: Tx, id: string) { await tx.$queryRaw`SELECT "id" FROM "Script" WHERE "id" = ${id} FOR UPDATE`; return loadScript(id, tx); }

/** Makes up a number of tablets from the largest packs that have a price. */
async function toPacks(tx: Tx, siteId: string, give: { productId: string; quantity: number }[]) {
  const packs = await tx.productPack.findMany({ where: { productId: { in: give.map(g => g.productId) }, isActive: true }, orderBy: { unitsPerPack: 'desc' }, include: { product: { select: { name: true, strength: true } } } }), prices = await currentPrices(packs.map(p => p.id), siteId, tx);
  return give.flatMap(g => {
    const own = packs.filter(p => p.productId === g.productId), result: { packId: string; productId: string; packs: number }[] = []; let left = g.quantity;
    for (const p of own.filter(x => prices.has(x.id))) { const count = Math.floor(left / p.unitsPerPack); if (count) { result.push({ packId: p.id, productId: g.productId, packs: count }); left -= count * p.unitsPerPack; } }
    if (left) throw new ConflictException(own[0] ? `${own[0].product.name} ${own[0].product.strength} cannot be made up to ${g.quantity}. Ask Accounts to price its single pack.` : 'One of these medicines has no pack.');
    return result;
  });
}
/** Several live-refreshed screens ask for the same open prescriptions, so the arithmetic stays in one place. */
const openScripts = async (siteId: string, where: Prisma.ScriptWhereInput = {}) => (await prisma.script.findMany({ where: { siteId, status: { in: ['SENT', 'ACTIVE'] }, ...where }, include: scriptView, orderBy: { createdAt: 'asc' }, take: 1000 })).map(scriptState);
const DUE_SOON = 7 * 86_400_000, isDue = (s: { nextDue: Date | null }) => !!s.nextDue && s.nextDue.getTime() <= today().getTime() + DUE_SOON;

@Controller()
export class DispensaryController {
  // ── Doctors ──
  @Get('prescribers') prescribers(@CurrentUser() me: Me, @Query('q') q = '') {
    need(me, ['prescription.manage', 'prescription.write']); const has = { contains: q.trim().slice(0, 80), mode: 'insensitive' as const };
    return prisma.prescriber.findMany({ where: { isActive: true, OR: [{ name: has }, { regNo: has }, { practice: has }] }, orderBy: { name: 'asc' }, take: 12 });
  }
  @Post('prescribers') async addPrescriber(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'prescription.manage'); const data = body(input), values = { name: str(data.name, 'Doctor’s name', 200), regNo: optional(data.regNo, 'Registration number', 60), practice: optional(data.practice, 'Practice', 200), phone: phone(data.phone) };
    if (values.regNo && await prisma.prescriber.findFirst({ where: { regNo: { equals: values.regNo, mode: 'insensitive' } } })) throw new ConflictException('A doctor with this registration number is already on the list.');
    return transaction(async tx => { const saved = await tx.prescriber.create({ data: values }); await audit(tx, me, 'PRESCRIBER_ADDED', 'PRESCRIBER', saved.id, `Added prescriber ${saved.name}`); return saved; });
  }

  // ── What needs doing at this pharmacy ──
  @Get('dispensary/summary') async summary(@CurrentUser() me: Me, @Query('siteId') site?: string) {
    const siteId = str(site, 'Pharmacy'); need(me, 'prescription.manage', siteId);
    const scripts = await openScripts(siteId), now = today();
    const [levels, expired] = await Promise.all([prisma.stockLevel.findMany({ where: { siteId, product: { isActive: true } } }), prisma.stockBalance.findMany({ where: { siteId, onHand: { gt: 0 }, batch: { expiryDate: { lt: now } } }, select: { batch: { select: { productId: true } } } })]);
    const have = await onShelf(siteId, levels.map(l => l.productId));
    return { fromClinics: scripts.filter(s => s.status === 'SENT').length, repeatsDue: scripts.filter(isDue).length, owed: scripts.filter(s => s.owes).length, reorder: levels.filter(l => have[l.productId] <= l.reorderPoint).length, expired: new Set(expired.map(e => e.batch.productId)).size };
  }
  @Get('scripts') async scripts(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Pharmacy'); need(me, 'prescription.manage', siteId);
    if (query.patientId) return (await prisma.script.findMany({ where: { patientId: query.patientId, status: { not: 'SENT' } }, include: scriptView, orderBy: { createdAt: 'desc' }, take: 30 })).map(scriptState);
    if (query.show === 'clinics') return openScripts(siteId, { status: 'SENT' });
    const scripts = await openScripts(siteId, { status: 'ACTIVE' });
    if (query.show === 'repeats') return scripts.filter(isDue).sort((a, b) => a.nextDue!.getTime() - b.nextDue!.getTime());
    const owed = scripts.filter(s => s.owes), shelf = await onShelf(siteId, [...new Set(owed.flatMap(s => s.items.map(i => i.productId)))]);
    return owed.map(s => ({ ...s, items: s.items.map(i => ({ ...i, onShelf: shelf[i.productId] })) }));
  }
  @Get('scripts/sent') async sent(@CurrentUser() me: Me, @Query('siteId') site?: string) {
    const fromSiteId = str(site, 'Clinic'); need(me, 'prescription.write', fromSiteId);
    return (await prisma.script.findMany({ where: { fromSiteId }, include: scriptView, orderBy: { createdAt: 'desc' }, take: 60 })).map(scriptState);
  }

  // ── Our clinics and dental send a prescription to a pharmacy ──
  @Post('scripts/send') async send(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), fromSiteId = str(data.fromSiteId, 'Clinic'), siteId = str(data.siteId, 'Pharmacy'), patientId = str(data.patientId, 'Patient'), items = readItems(data.items), repeats = readRepeats(data), regNo = optional(data.regNo, 'Registration number', 60), note = optional(data.note, 'Note', 500);
    need(me, 'prescription.write', fromSiteId);
    return transaction(async tx => {
      const [from, to, patient] = [await tx.branch.findUnique({ where: { id: fromSiteId } }), await tx.branch.findUnique({ where: { id: siteId } }), await tx.patient.findUnique({ where: { id: patientId } })];
      if (!from || !to?.isActive || to.type !== 'PHARMACY') throw new BadRequestException('Choose one of our pharmacies.'); if (!patient) throw new NotFoundException('Patient not found.');
      await checkProducts(tx, items);
      const prescriber = await tx.prescriber.upsert({ where: { userId: me.id }, create: { userId: me.id, name: me.name, regNo, practice: from.name }, update: { name: me.name, practice: from.name, ...(regNo ? { regNo } : {}) } });
      const script = await tx.script.create({ data: { status: 'SENT', siteId, fromSiteId, patientId, prescriberId: prescriber.id, issuedOn: today(), ...repeats, note, createdById: me.id, items: { create: items } } });
      await audit(tx, me, 'SCRIPT_SENT', 'SCRIPT', script.id, `Sent prescription ${script.number} from ${from.code} to ${to.code}`, { siteId });
      return loadScript(script.id, tx);
    });
  }
  /** Declined by a pharmacist, withdrawn by the clinic, or stopped later so that no more repeats are given. */
  @Post('scripts/:id/stop') async stop(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const reason = str(body(input).reason, 'Reason', 300);
    await transaction(async tx => {
      const s = scriptState(await lockScript(tx, id)), pharmacist = can(me, 'prescription.manage', s.siteId);
      if (!pharmacist && !(s.status === 'SENT' && s.fromSiteId && can(me, 'prescription.write', s.fromSiteId))) need(me, 'prescription.manage', s.siteId);
      if (!['SENT', 'ACTIVE'].includes(s.status)) throw new ConflictException('This prescription is already closed.');
      if (s.unpaid) throw new ConflictException('An order from this prescription is waiting at the till. Cancel or finish it first.');
      const status = s.status === 'ACTIVE' || !pharmacist ? 'CANCELLED' as const : 'DECLINED' as const;
      await tx.script.update({ where: { id }, data: { status, decidedById: me.id, decisionNote: reason } });
      await audit(tx, me, `SCRIPT_${status}`, 'SCRIPT', id, `${status === 'DECLINED' ? 'Declined' : 'Stopped'} prescription ${s.number}`, { siteId: s.siteId, details: { reason } });
    });
    return scriptState(await loadScript(id));
  }
  /** The patient no longer wants, or got elsewhere, what is still owed. */
  @Post('scripts/:id/clear-owing') async clearOwing(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input), reason = str(data.reason, 'Reason', 300), requestKey = str(data.requestKey, 'Request key', 80);
    await transaction(async tx => {
      const s = scriptState(await lockScript(tx, id)); need(me, 'prescription.manage', s.siteId);
      if (await tx.scriptIssue.findUnique({ where: { requestKey } })) return;
      const owed = s.items.filter(i => i.owed > 0); if (!s.owes) throw new ConflictException('Nothing is owed on this prescription.');
      await tx.scriptIssue.create({ data: { scriptId: id, kind: 'WRITTEN_OFF', requestKey, note: reason, issuedById: me.id, items: { create: owed.map(i => ({ productId: i.productId, quantity: i.owed })) } } });
      await settleScript(tx, id);
      await audit(tx, me, 'OWING_CLEARED', 'SCRIPT', id, `Cleared what was owed on prescription ${s.number}`, { siteId: s.siteId, details: { reason, items: owed.map(i => `${i.owed} ${i.product.unit} ${i.product.name}`) } });
    });
    return scriptState(await loadScript(id));
  }

  /**
   * Hands medicine to the till, ready to pay. Starts from a new paper prescription, one from a clinic, a repeat, or what is still owed.
   * `items` is the prescription as written; `give` is what leaves today. The difference is owed.
   */
  @Post('scripts/dispense') async dispense(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Pharmacy'), scriptId = optional(data.scriptId, 'Prescription'), requestKey = str(data.requestKey, 'Request key', 80), owing = data.owing === true; need(me, 'prescription.manage', siteId);
    const orderId = await transaction(async tx => {
      await lockSite(tx, siteId);
      const sentBefore = await tx.scriptIssue.findUnique({ where: { requestKey } }); if (sentBefore) return sentBefore.orderId!;
      let script: FullScript;
      if (scriptId) {
        script = await lockScript(tx, scriptId);
        if (script.siteId !== siteId) throw new ConflictException('This prescription belongs to another pharmacy.');
        if (!['SENT', 'ACTIVE'].includes(script.status)) throw new ConflictException('This prescription is closed.');
        // A pharmacist may correct a clinic's prescription once, when accepting it.
        if (script.status === 'SENT') {
          const items = readItems(data.items), repeats = readRepeats(data), before = script.items.map(i => `${i.quantity} × ${i.product.name} ${i.product.strength}, ${i.directions}`);
          await checkProducts(tx, items); await tx.scriptItem.deleteMany({ where: { scriptId } });
          await tx.script.update({ where: { id: scriptId }, data: { status: 'ACTIVE', ...repeats, decidedById: me.id, items: { create: items } } });
          script = await loadScript(scriptId, tx);
          await audit(tx, me, 'SCRIPT_ACCEPTED', 'SCRIPT', scriptId, `Accepted prescription ${script.number} from ${script.fromSite?.code}`, { siteId, details: { before, after: script.items.map(i => `${i.quantity} × ${i.product.name} ${i.product.strength}, ${i.directions}`) } });
        }
      } else {
        const items = readItems(data.items), issuedOn = date(data.issuedOn, 'prescription date'), prescriberId = str(data.prescriberId, 'Doctor'); await checkProducts(tx, items);
        if (issuedOn > today()) throw new BadRequestException('The prescription date cannot be in the future.');
        if (!await tx.prescriber.findUnique({ where: { id: prescriberId } })) throw new NotFoundException('Doctor not found.');
        const made = await tx.script.create({ data: { status: 'ACTIVE', siteId, patientId: str(data.patientId, 'Patient'), prescriberId, issuedOn, ...readRepeats(data), note: optional(data.note, 'Note', 500), createdById: me.id, items: { create: items } } });
        script = await loadScript(made.id, tx);
      }
      const state = scriptState(script), give = list(data.give, 'medicines to give', 1, 30).map(g => ({ productId: str(g.productId, 'Medicine'), quantity: int(g.quantity, 'Quantity', 1, 100_000), aidCovered: g.aidCovered === true })); unique(give.map(g => g.productId), 'Give each medicine once.');
      if (owing ? !state.owes : !state.suppliesLeft) throw new ConflictException(owing ? 'Nothing is owed on this prescription.' : 'No repeats are left on this prescription.');
      for (const g of give) { const item = state.items.find(i => i.productId === g.productId), most = item ? owing ? item.owed : item.quantity : 0; if (g.quantity > most) throw new BadRequestException(item ? `Only ${most} ${item.product.unit} of ${item.product.name} can be given now.` : 'That medicine is not on this prescription.'); }
      const early = owing ? 0 : daysEarly(state), earlyReason = early ? str(data.earlyReason, `This repeat is due in ${early} ${early === 1 ? 'day' : 'days'}. Reason for giving it early`, 300) : null;

      const packs = await toPacks(tx, siteId, give), text = (productId: string) => state.items.find(i => i.productId === productId)!.directions, lines = packs.map(p => ({ packId: p.packId, packs: p.packs, directions: text(p.productId), aidCovered: give.find(g => g.productId === p.productId)!.aidCovered }));
      const orderId = await saveOrder(tx, me, siteId, { action: 'REVIEW', customerId: script.patientId, lines, note: optional(data.payNote, 'Payment note', 200) });
      await approve(tx, me, await loadOrder(orderId, tx), { lines, aid: data.aid, prescriberName: script.prescriber.name, prescriberRegNo: script.prescriber.regNo, issuedOn: script.issuedOn.toISOString().slice(0, 10) });
      await tx.scriptIssue.create({ data: { scriptId: script.id, kind: owing ? 'OWING' : 'SUPPLY', orderId, requestKey, note: earlyReason, issuedById: me.id, items: { create: give.map(({ productId, quantity }) => ({ productId, quantity })) } } });
      await audit(tx, me, 'SCRIPT_DISPENSED', 'SCRIPT', script.id, `Dispensed prescription ${script.number}${owing ? ', owed items' : state.supplied ? `, repeat ${state.supplied} of ${script.repeats}` : ''}`, { siteId, details: early ? { daysEarly: early, reason: earlyReason } : undefined });
      return orderId;
    });
    return loadOrder(orderId);
  }

  /** One label for each medicine on an approved order. */
  @Get('orders/:id/labels') async labels(@CurrentUser() me: Me, @Param('id') id: string) {
    const order = await loadOrder(id); need(me, 'prescription.manage', order.siteId);
    if (!order.reviewedBy || !['APPROVED', 'OUT_FOR_DELIVERY', 'COMPLETED'].includes(order.status)) throw new ConflictException('Labels can be printed once a pharmacist has approved the order.');
    const site = await prisma.branch.findUniqueOrThrow({ where: { id: order.siteId }, select: { name: true, address: true, phone: true } }), merged = new Map<string, { product: (typeof order.lines)[number]['pack']['product']; quantity: number; directions: string }>();
    for (const l of order.lines.filter(x => x.directions)) { const m = merged.get(l.pack.product.id); merged.set(l.pack.product.id, { product: l.pack.product, directions: l.directions, quantity: l.packs * l.pack.unitsPerPack + (m?.quantity || 0) }); }
    await audit(prisma, me, 'LABELS_PRINTED', 'ORDER', id, `Opened labels for order ${order.number}`, { siteId: order.siteId });
    return { site, number: order.scriptIssue?.script.number ?? order.number, date: order.reviewedAt, pharmacist: order.reviewedBy.name, patient: order.customer?.name || '', labels: [...merged.values()] };
  }
  @Get('dispensary/recent') async recent(@CurrentUser() me: Me, @Query('siteId') site?: string) {
    const siteId = str(site, 'Pharmacy'); need(me, 'prescription.manage', siteId);
    return prisma.saleOrder.findMany({ where: { siteId, reviewedById: { not: null }, status: { in: ['APPROVED', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED'] }, lines: { some: { directions: { not: '' } } } }, orderBy: { reviewedAt: 'desc' }, take: 40, select: { id: true, number: true, status: true, reviewedAt: true, total: true, customer: { select: { name: true } }, reviewedBy: { select: { name: true } }, scriptIssue: { select: { kind: true, script: { select: { number: true } } } }, lines: { select: { packId: true, packs: true, directions: true, pack: { select: { name: true, product: { select: { name: true, brandName: true, strength: true } } } } } } } });
  }

  // ── Dangerous drugs register: read straight from the stock ledger, so the two can never disagree ──
  @Get('register') async register(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    const siteId = str(query.siteId, 'Pharmacy'); need(me, ['prescription.manage', 'stock.approve'], siteId);
    const products = await prisma.product.findMany({ where: { supplyCategory: 'DANGEROUS_DRUG' }, select: { id: true, name: true, brandName: true, strength: true, unit: true }, orderBy: { name: 'asc' } });
    if (!query.productId) return { products, entries: [], checks: [] };
    const productId = products.find(p => p.id === query.productId)?.id; if (!productId) throw new NotFoundException('This is not a dangerous drug.');
    const entries = await prisma.$queryRaw`
      SELECT * FROM (
        SELECT m."id", m."createdAt", m."type"::text AS "type", m."quantity", (SUM(m."quantity") OVER (ORDER BY m."createdAt", m."id"))::int AS "balance", b."batchNumber", COALESCE(d."reference", m."note") AS "reference", COALESCE(ph."name", u."name") AS "actor",
          COALESCE(c."name", oc."name") AS "patient", COALESCE(p."prescriberName", op."prescriberName") AS "prescriber"
        FROM "StockMovement" m JOIN "StockBatch" b ON b."id" = m."batchId" LEFT JOIN "User" u ON u."id" = m."actorId"
          LEFT JOIN "Dispensing" d ON m."referenceType" = 'DISPENSING' AND d."id" = m."referenceId" LEFT JOIN "Sale" s ON s."dispensingId" = d."id" OR (m."referenceType" = 'SALE' AND s."id" = m."referenceId") LEFT JOIN "Patient" c ON c."id" = s."customerId" LEFT JOIN "Prescription" p ON p."id" = s."prescriptionId"
          LEFT JOIN "SaleOrder" o ON s."id" IS NULL AND o."siteId" = m."siteId" AND o."dispensingRef" = d."reference" LEFT JOIN "Patient" oc ON oc."id" = o."customerId" LEFT JOIN "Prescription" op ON op."id" = o."prescriptionId"
          LEFT JOIN "User" ph ON m."type" = 'SALE' AND ph."id" = COALESCE(p."releasedById", op."releasedById")
        WHERE m."siteId" = ${siteId} AND b."productId" = ${productId}
      ) x WHERE x."type" NOT IN ('QUARANTINE_OUT', 'QUARANTINE_IN') ORDER BY x."createdAt" DESC, x."id" DESC LIMIT 500`;
    return { products, entries, checks: await prisma.registerCheck.findMany({ where: { siteId, productId }, include: { checkedBy: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 50 }) };
  }
  @Post('register/checks') async check(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input), siteId = str(data.siteId, 'Pharmacy'), productId = str(data.productId, 'Medicine'), counted = int(data.counted, 'Count', 0, 1_000_000), note = optional(data.note, 'Note', 300), witness = optional(data.witness, 'Witness', 120); need(me, 'prescription.manage', siteId);
    return transaction(async tx => {
      await lockSite(tx, siteId);
      const product = await tx.product.findUnique({ where: { id: productId } }); if (product?.supplyCategory !== 'DANGEROUS_DRUG') throw new NotFoundException('This is not a dangerous drug.');
      const expected = (await tx.stockBalance.aggregate({ where: { siteId, batch: { productId } }, _sum: { onHand: true } }))._sum.onHand || 0;
      if (counted !== expected && !note) throw new BadRequestException(`The register says ${expected}. Count again, or add a note to record the difference.`);
      const saved = await tx.registerCheck.create({ data: { siteId, productId, expected, counted, note, witness, checkedById: me.id } });
      await audit(tx, me, 'REGISTER_CHECKED', 'PRODUCT', productId, `Counted ${product.name} ${product.strength}: ${counted}, register ${expected}`, { siteId, details: { note, witness } });
      return saved;
    });
  }
}
