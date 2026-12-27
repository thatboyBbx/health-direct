import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { audit, can, CurrentUser, Me, need } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, date, decimal, int, oneOf, optional, phone, str, today } from '../common/validate';
import { currentRates } from '../catalogue/pricing';
import { cents, zero } from './basket';

const product = { select: { id: true, name: true, brandName: true, strength: true, unit: true, supplyCategory: true, isActive: true } } as const;
const servesCustomers = ['sale.create', 'prescription.manage'] as const;

const clinicians = ['prescription.manage', 'prescription.write'] as const, isClinician = (me: Me) => clinicians.some(p => can(me, p));
/** Reads only the fields that were sent, so the till's shorter form never blanks what the dispensary knows. */
function readCustomer(input: unknown, me: Me) {
  const data = body(input), firstName = str(data.firstName, 'First name', 100), surname = str(data.surname, 'Surname', 100), sent = (key: string) => data[key] !== undefined, text = (key: string, label: string, most: number) => sent(key) ? { [key]: optional(data[key], label, most) } : {};
  const dateOfBirth = data.dateOfBirth ? date(data.dateOfBirth, 'date of birth') : null; if (dateOfBirth && dateOfBirth > today()) throw new BadRequestException('The date of birth cannot be in the future.');
  // `address` is always the full line used for deliveries and labels.
  const parts = ['street', 'area', 'city'].some(sent) ? { street: optional(data.street, 'Street', 150), area: optional(data.area, 'Area', 100), city: optional(data.city, 'City', 100) } : sent('address') ? { street: optional(data.address, 'Address', 300), area: null, city: null } : null;
  return {
    firstName, surname, name: `${firstName} ${surname}`, phone: phone(data.phone), medicalAidName: optional(data.medicalAidName, 'Medical aid', 120), memberNo: optional(data.memberNo, 'Member number', 60), ...text('title', 'Title', 20), ...text('suffix', 'Suffix', 10), ...(sent('dateOfBirth') ? { dateOfBirth } : {}), ...(sent('smsConsent') ? { smsConsent: data.smsConsent === true } : {}),
    ...(parts ? { ...parts, address: [parts.street, parts.area, parts.city].filter(Boolean).join(', ') || null } : {}), ...(isClinician(me) ? text('allergies', 'Allergies', 500) : {}), ...(can(me, 'prescription.manage') ? text('notes', 'Notes', 1000) : {}),
  };
}
/** Allergies are for clinicians and notes for pharmacists, whoever else may open the record. */
const visible = <T extends { allergies: string | null; notes: string | null }>(me: Me, c: T): T => ({ ...c, allergies: isClinician(me) ? c.allergies : null, notes: can(me, 'prescription.manage') ? c.notes : null });
export async function accountState(tx: Tx, patientId: string) {
  const account = await tx.customerAccount.findUnique({ where: { patientId } });
  if (!account) return null;
  const balance = (await tx.accountEntry.aggregate({ where: { accountId: account.id }, _sum: { amount: true } }))._sum.amount ?? zero;
  return { id: account.id, number: account.number, isActive: account.isActive, creditLimit: account.creditLimit, balance, available: Prisma.Decimal.max(account.creditLimit.sub(balance), 0) };
}
/** Locks the account, so that two tills cannot both use the last of a customer's credit. */
export async function lockAccount(tx: Tx, patientId: string | null) {
  if (patientId) await tx.$queryRaw`SELECT "id" FROM "CustomerAccount" WHERE "patientId" = ${patientId} FOR UPDATE`;
  return patientId ? accountState(tx, patientId) : null;
}

@Controller()
export class CustomersController {
  /** Surname first, then first name, phone or member number. */
  @Get('customers') async search(@CurrentUser() me: Me, @Query('q') q = '') {
    need(me, [...servesCustomers, 'account.manage', 'prescription.write']);
    const term = q.trim().slice(0, 80); if (term.length < 2) return [];
    const has = (value: string) => ({ contains: value, mode: 'insensitive' as const }), terms = term.split(/\s+/);
    const found = await prisma.patient.findMany({ where: { AND: terms.map(t => ({ OR: [{ surname: has(t) }, { firstName: has(t) }, { phone: has(t) }, { memberNo: has(t) }] })) }, select: { id: true, name: true, surname: true, firstName: true, phone: true, medicalAidName: true, memberNo: true, title: true, suffix: true, dateOfBirth: true, address: true, account: { select: { number: true, isActive: true } } }, orderBy: [{ surname: 'asc' }, { firstName: 'asc' }], take: 40 });
    const starts = (c: { surname: string }) => c.surname.toLowerCase().startsWith(terms[0].toLowerCase()) ? 0 : 1;
    return found.sort((a, b) => starts(a) - starts(b)).slice(0, 12);
  }

  @Post('customers') async create(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, [...servesCustomers, 'prescription.write']);
    const data = readCustomer(input, me), mainId = optional(body(input).mainMemberId, 'Main member');
    return transaction(async tx => {
      const main = mainId ? await tx.patient.findUnique({ where: { id: mainId } }) : null; if (mainId && !main) throw new NotFoundException('Main member not found.');
      const customer = await tx.patient.create({ data: { ...data, mainMemberId: main ? main.mainMemberId ?? main.id : null } }); await audit(tx, me, 'CUSTOMER_CREATED', 'CUSTOMER', customer.id, `Added customer ${customer.name}`); return visible(me, customer);
    });
  }
  @Patch('customers/:id') async update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, [...servesCustomers, 'prescription.write']);
    const data = readCustomer(input, me);
    return transaction(async tx => { const customer = await tx.patient.update({ where: { id }, data }); await audit(tx, me, 'CUSTOMER_UPDATED', 'CUSTOMER', id, `Updated customer ${customer.name}`); return visible(me, customer); });
  }

  /** Everyone on the same family record, main member first. */
  @Get('customers/:id/family') async family(@CurrentUser() me: Me, @Param('id') id: string) {
    need(me, [...clinicians]);
    const one = await prisma.patient.findUnique({ where: { id } }); if (!one) throw new NotFoundException('Customer not found.');
    const mainId = one.mainMemberId ?? one.id, people = await prisma.patient.findMany({ where: { OR: [{ id: mainId }, { mainMemberId: mainId }] }, orderBy: [{ suffix: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, firstName: true, surname: true, title: true, suffix: true, dateOfBirth: true, mainMemberId: true } });
    return people.sort((a, b) => Number(!!a.mainMemberId) - Number(!!b.mainMemberId));
  }
  /** Makes this person the main member; everyone else in the family then hangs off them. */
  @Post('customers/:id/promote') async promote(@CurrentUser() me: Me, @Param('id') id: string) {
    need(me, 'prescription.manage');
    await transaction(async tx => {
      const one = await tx.patient.findUnique({ where: { id } }); if (!one) throw new NotFoundException('Customer not found.'); if (!one.mainMemberId) throw new ConflictException(`${one.name} is already the main member.`);
      const old = one.mainMemberId; await tx.patient.update({ where: { id }, data: { mainMemberId: null } }); await tx.patient.updateMany({ where: { OR: [{ id: old }, { mainMemberId: old }] }, data: { mainMemberId: id } });
      await audit(tx, me, 'FAMILY_MAIN_CHANGED', 'CUSTOMER', id, `Made ${one.name} the main member`);
    });
    return { ok: true };
  }

  /** The customer card: medicines on record, past purchases and account. Opening it is recorded, because it shows health information. */
  @Get('customers/:id') async record(@CurrentUser() me: Me, @Param('id') id: string) {
    need(me, [...servesCustomers, 'account.manage', 'prescription.write']);
    const found = await prisma.patient.findUnique({ where: { id } });
    if (!found) throw new NotFoundException('Customer not found.');
    const customer = visible(me, found);
    const account = await accountState(prisma, id);
    if (!can(me, 'sale.create') && !isClinician(me)) return { id, name: customer.name, firstName: customer.firstName, surname: customer.surname, phone: customer.phone, address: customer.address, account, medicines: [], purchases: [] };
    const [medicines, sales, opened] = await Promise.all([
      prisma.customerMedicine.findMany({ where: { patientId: id }, include: { product, confirmedBy: { select: { name: true } } }, orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }] }),
      prisma.sale.findMany({ where: { customerId: id }, orderBy: { soldAt: 'desc' }, take: 20, select: { id: true, receiptNo: true, soldAt: true, total: true, shift: { select: { till: { select: { site: { select: { code: true, name: true } } } } } }, lines: { select: { productId: true, quantity: true, description: true, product: { select: { name: true, brandName: true, strength: true, unit: true } } } } } }),
      prisma.auditEvent.findFirst({ where: { action: 'CUSTOMER_OPENED', targetId: id, actorId: me.id, createdAt: { gt: new Date(Date.now() - 3600_000) } }, select: { id: true } }),
    ]);
    if (!opened) await audit(prisma, me, 'CUSTOMER_OPENED', 'CUSTOMER', id, `Opened the record of ${customer.name}`);
    const lastIssued = (productId: string) => sales.find(s => s.lines.some(l => l.productId === productId))?.soldAt ?? null;
    return { ...customer, account, medicines: medicines.map(m => ({ ...m, lastIssued: lastIssued(m.productId) })), purchases: !can(me, 'sale.create') && !can(me, 'prescription.manage') ? [] : sales.map(({ shift, ...s }) => ({ ...s, site: shift.till.site })) };
  }

  /** The till may note a medicine the customer reports. Only a pharmacist's entry counts as confirmed. */
  @Post('customers/:id/medicines') async addMedicine(@CurrentUser() me: Me, @Param('id') patientId: string, @Body() input: unknown) {
    need(me, [...servesCustomers]);
    const data = body(input), productId = str(data.productId, 'Medicine'), confirmed = can(me, 'prescription.manage');
    const details = { quantity: int(data.quantity, 'Usual quantity', 1, 10_000), directions: optional(data.directions, 'Directions', 300) || '', isActive: true };
    return transaction(async tx => {
      const [customer, item, existing] = [await tx.patient.findUnique({ where: { id: patientId } }), await tx.product.findUnique({ where: { id: productId } }), await tx.customerMedicine.findUnique({ where: { patientId_productId: { patientId, productId } } })];
      if (!customer || !item?.isActive) throw new NotFoundException('Customer or medicine not found.');
      if (existing?.isActive) throw new ConflictException('This medicine is already on the record.');
      const confirmedById = confirmed ? me.id : null;
      const medicine = await tx.customerMedicine.upsert({ where: { patientId_productId: { patientId, productId } }, create: { patientId, productId, ...details, addedById: me.id, confirmedById }, update: { ...details, addedById: me.id, confirmedById } });
      await audit(tx, me, 'MEDICINE_RECORDED', 'CUSTOMER', patientId, `Added ${item.name} ${item.strength} to the record of ${customer.name}${confirmed ? '' : ', to be confirmed by a pharmacist'}`);
      return medicine;
    });
  }
  @Patch('customers/:id/medicines/:medicineId') async updateMedicine(@CurrentUser() me: Me, @Param('id') patientId: string, @Param('medicineId') id: string, @Body() input: unknown) {
    need(me, 'prescription.manage');
    const data = body(input), change = { quantity: int(data.quantity, 'Usual quantity', 1, 10_000), directions: optional(data.directions, 'Directions', 300) || '', isActive: data.isActive !== false, confirmedById: me.id };
    await transaction(async tx => {
      const medicine = await tx.customerMedicine.findFirst({ where: { id, patientId }, include: { product: true, patient: true } });
      if (!medicine) throw new NotFoundException('Medicine not found.');
      await tx.customerMedicine.update({ where: { id }, data: change });
      await audit(tx, me, 'MEDICINE_UPDATED', 'CUSTOMER', patientId, `${change.isActive ? 'Confirmed' : 'Stopped'} ${medicine.product.name} ${medicine.product.strength} for ${medicine.patient.name}`);
    });
    return { ok: true };
  }

  // ── Shop accounts: Accounts opens them, the till charges them and takes payments ──
  @Get('accounts') async accounts(@CurrentUser() me: Me) {
    need(me, ['account.manage', 'price.approve']);
    const accounts = await prisma.customerAccount.findMany({ include: { patient: { select: { id: true, name: true, surname: true, phone: true } } }, orderBy: { patient: { surname: 'asc' } } });
    const sums = await prisma.accountEntry.groupBy({ by: ['accountId'], _sum: { amount: true }, _max: { createdAt: true } });
    return accounts.map(a => { const s = sums.find(x => x.accountId === a.id); return { ...a, balance: s?._sum.amount ?? '0', lastEntry: s?._max.createdAt ?? null }; });
  }
  @Get('customers/:id/account') async statement(@CurrentUser() me: Me, @Param('id') patientId: string) {
    need(me, ['account.manage', 'price.approve', 'sale.create']);
    const account = await accountState(prisma, patientId);
    if (!account) throw new NotFoundException('This customer has no shop account.');
    return { ...account, entries: await prisma.accountEntry.findMany({ where: { accountId: account.id }, include: { sale: { select: { receiptNo: true } }, actor: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 100 }) };
  }
  @Put('customers/:id/account') async setAccount(@CurrentUser() me: Me, @Param('id') patientId: string, @Body() input: unknown) {
    need(me, 'account.manage');
    const creditLimit = decimal(body(input).creditLimit, 'Credit limit'), isActive = body(input).isActive !== false;
    return transaction(async tx => {
      const customer = await tx.patient.findUnique({ where: { id: patientId } });
      if (!customer) throw new NotFoundException('Customer not found.');
      const account = await tx.customerAccount.upsert({ where: { patientId }, create: { patientId, creditLimit, isActive, openedById: me.id }, update: { creditLimit, isActive } });
      await audit(tx, me, 'ACCOUNT_SET', 'CUSTOMER', patientId, `Set the shop account of ${customer.name}: limit USD ${creditLimit.toFixed(2)}${isActive ? '' : ', closed to new sales'}`);
      return account;
    });
  }
  @Post('customers/:id/account/payments') async pay(@CurrentUser() me: Me, @Param('id') patientId: string, @Body() input: unknown) {
    const data = body(input), method = oneOf(data.method, ['CASH', 'MOBILE_MONEY', 'CARD'] as const, 'payment method'), currency = oneOf(data.currency, ['USD', 'ZWG'] as const, 'currency'), tendered = decimal(data.amount, 'Amount', 2, '0.01'), reference = method === 'CASH' ? null : str(data.reference, 'Payment reference', 80);
    return transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "TillShift" WHERE "cashierId" = ${me.id} AND "closedAt" IS NULL FOR UPDATE`;
      const shift = await tx.tillShift.findFirst({ where: { cashierId: me.id, closedAt: null }, include: { till: true } });
      if (!shift) throw new ConflictException('Open a till shift before taking a payment.');
      need(me, 'sale.create', shift.till.siteId);
      const account = await lockAccount(tx, patientId), customer = await tx.patient.findUnique({ where: { id: patientId } });
      if (!account || !customer) throw new NotFoundException('This customer has no shop account.');
      const perUsd = currency === 'USD' ? new Prisma.Decimal(1) : (await currentRates(tx)).find(r => r.currency === currency)?.perUsd;
      if (!perUsd) throw new ConflictException(`No ${currency} exchange rate has been set.`);
      const usd = cents(tendered.div(perUsd));
      if (usd.lte(0) || usd.gt(account.balance)) throw new BadRequestException(`The customer owes USD ${account.balance.toFixed(2)}. Take that much or less.`);
      const entry = await tx.accountEntry.create({ data: { accountId: account.id, type: 'PAYMENT', amount: usd.neg(), shiftId: shift.id, method, currency, tendered, reference, actorId: me.id } });
      await audit(tx, me, 'ACCOUNT_PAYMENT', 'CUSTOMER', patientId, `Took USD ${usd.toFixed(2)} from ${customer.name} towards their account`, { siteId: shift.till.siteId });
      return { id: entry.id, balance: account.balance.sub(usd) };
    });
  }
}
