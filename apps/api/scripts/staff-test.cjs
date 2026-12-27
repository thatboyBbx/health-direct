// Builds and serves the staff test site: fictitious sites, stock and one account for each role.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const apiDir = path.resolve(__dirname, '..'), privateDir = path.resolve(apiDir, '../../.staff-test');
process.chdir(apiDir);
if (!process.env.DATABASE_URL) process.loadEnvFile('.env');
const database = new URL(process.env.DATABASE_URL);
database.searchParams.set('schema', 'health_direct_staff_test');
process.env.DATABASE_URL = database.href;
process.env.HEALTH_DIRECT_STAFF_TEST = '1';
process.env.PORT = process.env.STAFF_PORT || '3117';

const accounts = [['super', 'Super User tester', 'super_user'], ['director', 'Director tester', 'director'], ['pharmacist', 'Pharmacist tester', 'pharmacist', 'chinhoyi'], ['till', 'Till tester', 'till_operator', 'chinhoyi'], ['pharmacist2', 'Second pharmacist tester', 'pharmacist', 'gumbe'],
  ['clinic', 'Clinic tester', 'clinic_staff', 'highfield-clinic'], ['dental', 'Dental tester', 'dental_staff', 'dental'], ['lab', 'Lab tester', 'lab_staff', 'lab'], ['warehouse', 'Warehouse tester', 'warehouse_operator', 'main-warehouse'], ['accounts', 'Accounts tester', 'accounts']];
// name, form, unit, category, supply category, tax, [ingredient, strength, unit][], packs [name, units, price][], warehouse units, pharmacy units, cost
const catalogue = [
  ['Paracetamol', 'TABLET', 'tablet', 'Medicines', 'HOUSEHOLD_REMEDY', 'exempt', [['paracetamol', '500', 'mg']], [['Single', 1, '0.10'], ['Strip of 10', 10, '0.80'], ['Box of 100', 100, '6.50']], 5000, 600, '0.03'],
  ['Paracetamol and codeine', 'TABLET', 'tablet', 'Medicines', 'PHARMACIST_INITIATED', 'exempt', [['paracetamol', '500', 'mg'], ['codeine phosphate', '8', 'mg']], [['Single', 1, '0.25'], ['Strip of 10', 10, '2.20']], 1200, 200, '0.09'],
  ['Amoxicillin', 'CAPSULE', 'capsule', 'Medicines', 'PRESCRIPTION', 'exempt', [['amoxicillin', '500', 'mg']], [['Single', 1, '0.20'], ['Course of 21', 21, '3.90']], 2100, 210, '0.07'],
  ['Cough syrup', 'SYRUP', 'bottle', 'Medicines', 'PHARMACY_MEDICINE', 'exempt', [['guaifenesin', '100', 'mg']], [['Single', 1, '4.20']], 90, 24, '1.90'],
  ['Hand cream', 'CREAM', 'tube', 'Personal care', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '3.50']], 140, 30, '1.40'],
  ['Examination gloves', 'CONSUMABLE', 'pair', 'Medical supplies', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '0.20'], ['Box of 50', 50, '8.00']], 2500, 400, '0.06'],
  ['Dental anaesthetic cartridge', 'INJECTION', 'cartridge', 'Dental supplies', 'PRESCRIPTION', 'exempt', [['lidocaine', '20', 'mg']], [['Single', 1, '1.80']], 200, 40, '0.80'],
  ['Glucose test strips', 'REAGENT', 'strip', 'Lab supplies', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '0.60'], ['Tub of 50', 50, '24.00']], 1000, 100, '0.22'],
];

// Later additions, kept separate so that an existing test site can receive them too.
const more = [
  ['Ibuprofen', 'TABLET', 'tablet', 'Medicines', 'HOUSEHOLD_REMEDY', 'exempt', [['ibuprofen', '200', 'mg']], [['Strip of 10', 10, '1.20'], ['Box of 100', 100, '9.80'], ['Single', 1, '0.15']], 3000, 300, '0.05'],
  ['Cetirizine', 'TABLET', 'tablet', 'Medicines', 'PHARMACY_MEDICINE', 'exempt', [['cetirizine', '10', 'mg']], [['Strip of 10', 10, '1.80'], ['Single', 1, '0.20']], 1000, 200, '0.06'],
  ['Antacid', 'TABLET', 'tablet', 'Medicines', 'HOUSEHOLD_REMEDY', 'exempt', [['calcium carbonate', '500', 'mg']], [['Strip of 12', 12, '1.50'], ['Single', 1, '0.15']], 1200, 240, '0.04'],
  ['Saline nasal spray', 'SOLUTION', 'bottle', 'Medicines', 'PHARMACY_MEDICINE', 'exempt', [], [['Single', 1, '4.50']], 80, 20, '1.90'],
  ['Vitamin C', 'TABLET', 'tablet', 'Supplements', 'HOUSEHOLD_REMEDY', 'standard', [['ascorbic acid', '1000', 'mg']], [['Tube of 20', 20, '3.80'], ['Single', 1, '0.25']], 2000, 400, '0.08'],
  ['Oral rehydration salts', 'POWDER', 'sachet', 'Medicines', 'HOUSEHOLD_REMEDY', 'exempt', [], [['Single', 1, '0.50'], ['Box of 20', 20, '9.00']], 1000, 200, '0.18'],
  ['Petroleum jelly', 'OINTMENT', 'jar', 'Personal care', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '2.20']], 200, 40, '0.90'],
  ['Sunscreen SPF 50', 'CREAM', 'tube', 'Personal care', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '9.50']], 100, 16, '4.60'],
  ['Toothpaste', 'GEL', 'tube', 'Personal care', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '1.90']], 300, 50, '0.80'],
  ['Digital thermometer', 'DEVICE', 'piece', 'Devices', 'NOT_A_MEDICINE', 'standard', [], [['Single', 1, '7.90']], 60, 10, '3.40'],
  ['Amlodipine', 'TABLET', 'tablet', 'Medicines', 'PRESCRIPTION', 'exempt', [['amlodipine', '5', 'mg']], [['Month of 30', 30, '4.80'], ['Single', 1, '0.18']], 3000, 600, '0.05'],
  ['Metformin', 'TABLET', 'tablet', 'Medicines', 'PRESCRIPTION', 'exempt', [['metformin', '500', 'mg']], [['Month of 60', 60, '6.60'], ['Single', 1, '0.12']], 6000, 1200, '0.04'],
];
const about = { Paracetamol: ['Pain relief', 'For mild to moderate pain and fever.'], Ibuprofen: ['Anti-inflammatory', 'For pain, swelling and fever.'], Cetirizine: ['Antihistamine', 'For hay fever and other allergies.'], Antacid: ['Indigestion', 'For heartburn and indigestion.'], 'Saline nasal spray': ['Decongestant', 'Clears a blocked nose. Contains no medicine.'], 'Vitamin C': ['Supplement', 'Effervescent vitamin C.'], 'Oral rehydration salts': ['Rehydration', 'Replaces water and salts lost through diarrhoea.'], 'Cough syrup': ['Cough and cold', 'For chesty coughs.'], 'Hand cream': ['Skin care', 'For dry hands.'], 'Petroleum jelly': ['Skin care', 'Protects dry skin and lips.'], 'Sunscreen SPF 50': ['Skin care', 'High protection from the sun.'], Toothpaste: ['Oral care', 'Fluoride toothpaste.'], 'Digital thermometer': ['Device', 'Reads body temperature in under a minute.'], Amoxicillin: ['Antibiotic', 'Penicillin antibiotic.'], Amlodipine: ['Blood pressure', 'Long-term treatment for high blood pressure.'], Metformin: ['Diabetes', 'Long-term treatment for type 2 diabetes.'] };

async function addProducts(tx, list, start, people) {
  const { moveStock } = require('../dist/stock/ledger.js');
  let n = start;
  for (const [name, dosageForm, unit, category, supplyCategory, taxCategoryId, ingredients, packs, atWarehouse, atPharmacy, unitCost] of list) {
    n++;
    const strength = ingredients.map(i => `${i[1]} ${i[2]}`).join(' + '), key = [name, '', strength, dosageForm, unit].join('|').toLowerCase().replace(/\s/g, '');
    const product = await tx.product.create({ data: { name, dosageForm, unit, category, supplyCategory, taxCategoryId, strength, identityKey: key, searchText: [name, strength, strength.replace(/\s/g, ''), dosageForm, unit, category, ...ingredients.map(i => i[0])].join(' ').toLowerCase(), packs: { create: packs.map(([packName, unitsPerPack]) => ({ name: packName, unitsPerPack })) } }, include: { packs: true } });
    for (const [ingredient, strengthValue, strengthUnit] of ingredients) await tx.productIngredient.create({ data: { product: { connect: { id: product.id } }, strengthValue, strengthUnit, ingredient: { connectOrCreate: { where: { name: ingredient }, create: { name: ingredient } } } } });
    for (const [packName, , amount] of packs) await tx.productPrice.create({ data: { packId: product.packs.find(p => p.name === packName).id, amount, status: 'APPROVED', effectiveFrom: new Date(), requestedById: people.accounts.id, decidedById: people.director.id, decidedAt: new Date() } });
    for (const [suffix, months] of [['A', 2], ['B', 20]]) { // batch A expires soon, so the 90-day warnings have something to show
      const expiryDate = new Date(new Date().toISOString().slice(0, 10)); expiryDate.setUTCMonth(expiryDate.getUTCMonth() + months);
      const batchNumber = `TEST-${String(n).padStart(3, '0')}${suffix}`, batch = await tx.stockBatch.create({ data: { productId: product.id, batchNumber, batchKey: batchNumber.toLowerCase(), expiryDate, unitCost } });
      for (const [siteId, units] of [['main-warehouse', atWarehouse], ['chinhoyi', atPharmacy], ['gumbe', atPharmacy]]) await moveStock(tx, { type: 'OPENING_BALANCE', siteId, batchId: batch.id, quantity: units / 2, referenceType: 'TEST_DATA', referenceId: batch.id, actorId: null, note: 'Sample stock' });
    }
    await tx.stockLevel.create({ data: { siteId: 'chinhoyi', productId: product.id, reorderPoint: Math.round(atPharmacy / 5) } });
  }
}
/** Customers, more products and a week of sample sales, so that the till has something to rank. Runs once. */
async function addSamples(tx) {
  if (await tx.product.findFirst({ where: { name: 'Ibuprofen' } })) return;
  const { dispenseStock } = require('../dist/dispensing-bridge.js'), person = key => tx.user.findUnique({ where: { email: `${key}@staff-test.example` } });
  const people = { accounts: await person('accounts'), director: await person('director'), till: await person('till'), pharmacist: await person('pharmacist') };
  if (Object.values(people).some(p => !p)) return;
  await addProducts(tx, more, catalogue.length, people);
  for (const [name, [productType, description]] of Object.entries(about)) await tx.product.updateMany({ where: { name }, data: { productType, description } });
  await tx.product.updateMany({ where: { name: { in: ['Paracetamol', 'Ibuprofen', 'Cetirizine', 'Antacid', 'Cough syrup', 'Oral rehydration salts'] } }, data: { isCommon: true } });
  const product = async name => tx.product.findFirst({ where: { name, isActive: true }, include: { packs: { include: { prices: { where: { status: 'APPROVED' } } } }, taxCategory: true } });
  const customers = [];
  for (const [firstName, surname, phone, extra] of [['Rudo', 'Sample', '077 000 0001', { medicalAidName: 'Sample Medical Aid', memberNo: 'SMA-1001', allergies: 'Penicillin' }], ['Tendai', 'Example', '077 000 0002', { address: '12 Sample Road' }], ['Chipo', 'Test', '077 000 0003', {}]]) customers.push(await tx.patient.create({ data: { firstName, surname, name: `${firstName} ${surname}`, phone, ...extra } }));
  for (const [name, quantity, directions] of [['Amlodipine', 30, 'One every morning'], ['Metformin', 60, 'One twice a day with food']]) await tx.customerMedicine.create({ data: { patientId: customers[0].id, productId: (await product(name)).id, quantity, directions, prescriberName: 'Dr Sample', addedById: people.pharmacist.id, confirmedById: people.pharmacist.id } });
  await tx.customerAccount.create({ data: { patientId: customers[1].id, creditLimit: '50', openedById: people.accounts.id } });
  // A closed shift of cash sales over the past six days.
  const till = await tx.till.findFirst({ where: { siteId: 'chinhoyi' }, include: { site: true } }), day = 86_400_000, now = Date.now();
  const shift = await tx.tillShift.create({ data: { tillId: till.id, cashierId: people.till.id, openedAt: new Date(now - 6 * day), closedAt: new Date(now - day / 2), approvedById: people.pharmacist.id, approvedAt: new Date(now - day / 2), closeNote: 'Sample sales' } });
  let cash = 0, number = till.lastReceiptNo;
  const sell = async (basket, daysAgo, customerId = null) => {
    const lines = []; for (const [name, units] of basket) { const p = await product(name), pack = p.packs.find(k => k.unitsPerPack === units), price = pack.prices[0].amount; lines.push({ p, pack, price, tax: price.mul(p.taxCategory.ratePercent).div(p.taxCategory.ratePercent.add(100)).toDecimalPlaces(2) }); }
    const total = lines.reduce((t, l) => t.add(l.price), lines[0].price.mul(0)), receiptNo = `${till.site.code}-${till.code}-${String(++number).padStart(6, '0')}`; cash += Number(total);
    const need = new Map(); for (const { p, pack } of lines) need.set(p.id, pack.unitsPerPack + (need.get(p.id) || 0));
    const given = await dispenseStock(tx, { id: people.till.id, branchId: till.siteId }, { reference: receiptNo, lines: [...need].map(([productId, quantity]) => ({ productId, quantity })) });
    const sale = await tx.sale.create({ data: { receiptNo, dispensingId: given.id, idempotencyKey: `sample-${number}`, shiftId: shift.id, cashierId: people.till.id, customerId, subtotal: total, total, tax: lines.reduce((t, l) => t.add(l.tax), total.mul(0)), soldAt: new Date(now - daysAgo * day), payments: { create: { method: 'CASH', currency: 'USD', amount: total, amountUsd: total } } } });
    for (const { p, pack, price, tax } of lines) { const line = await tx.saleLine.create({ data: { saleId: sale.id, productId: p.id, packId: pack.id, description: `${p.name} ${p.strength}, ${pack.name}`.replace(' ,', ','), packs: 1, quantity: pack.unitsPerPack, packPrice: price, taxCategoryId: p.taxCategoryId, taxPercent: p.taxCategory.ratePercent, tax, lineTotal: price } }); for (const g of given.lines.filter(g => g.productId === p.id)) await tx.saleLineBatch.create({ data: { saleLineId: line.id, batchId: g.batchId, quantity: g.quantity, unitCost: (await tx.stockBatch.findUnique({ where: { id: g.batchId } })).unitCost } }); }
  };
  for (const [name, units, times] of [['Cetirizine', 10, 9], ['Oral rehydration salts', 1, 6], ['Paracetamol', 10, 5], ['Vitamin C', 20, 4], ['Toothpaste', 1, 4], ['Petroleum jelly', 1, 3], ['Ibuprofen', 10, 2], ['Sunscreen SPF 50', 1, 1]]) for (let i = 0; i < times; i++) await sell([[name, units]], 1 + (i % 5));
  await sell([['Vitamin C', 20], ['Paracetamol', 10]], 5, customers[1].id); await sell([['Vitamin C', 20], ['Cough syrup', 1]], 2, customers[1].id);
  await tx.till.update({ where: { id: till.id }, data: { lastReceiptNo: number } });
  await tx.tillShiftCount.create({ data: { shiftId: shift.id, currency: 'USD', openingFloat: 0, expected: cash.toFixed(2), counted: cash.toFixed(2) } });
}

/** One sample medical aid for each kind of policy. */
async function addAids(tx) {
  if (await tx.medicalAidPlan.count()) return;
  const pack = async (name, units) => tx.productPack.findFirst({ where: { unitsPerPack: units, isActive: true, product: { name, isActive: true } } }), prices = [];
  for (const [name, units, amount] of [['Metformin', 60, '5.00'], ['Amlodipine', 30, '3.50'], ['Amoxicillin', 21, '3.00']]) { const found = await pack(name, units); if (found) prices.push({ packId: found.id, amount }); }
  await tx.medicalAidPlan.create({ data: { name: 'Sample Medical Aid', method: 'PERCENT', percent: '80' } });
  await tx.medicalAidPlan.create({ data: { name: 'Sample Fixed Price Aid', method: 'FIXED', prices: { create: prices } } });
  await tx.medicalAidPlan.create({ data: { name: 'Sample Capped Aid', method: 'PERCENT', percent: '100', capUsd: '10', capPeriod: 'MONTH' } });
}

/** Accounts and records for the dispensary. A site that already exists receives them too, and new sign-ins are added to accounts.txt. */
async function addDispensary(tx) {
  const { hashPassword } = require('../dist/auth/passwords.js'), clinicUser = await tx.userAssignment.findFirst({ where: { roleId: 'clinic_staff', siteId: { not: null } } }), email = 'doctor@staff-test.example'; let doctor = await tx.user.findUnique({ where: { email } });
  if (!doctor && clinicUser) {
    const shared = process.env.STAFF_PASSWORD, password = shared ?? randomBytes(15).toString('base64url'), file = path.join(privateDir, 'accounts.txt');
    doctor = await tx.user.create({ data: { name: 'Clinic doctor tester', email, passwordHash: hashPassword(password), mustChangePassword: true, assignments: { create: { roleId: 'clinic_prescriber', siteId: clinicUser.siteId } } } });
    if (shared === undefined) { fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 }); fs.appendFileSync(file, `\nClinic doctor tester\n  Email: ${email}\n  Temporary password: ${password}\n`, { mode: 0o600 }); }
  }
  if (!doctor || await tx.script.count() || await tx.prescriber.count()) return;
  const person = key => tx.user.findUnique({ where: { email: `${key}@staff-test.example` } }), pharmacist = await person('pharmacist'), people = { accounts: await person('accounts'), director: await person('director') }, named = firstName => tx.patient.findFirst({ where: { firstName, surname: { in: ['Sample', 'Example', 'Test'] } } }), rudo = await named('Rudo'), chipo = await named('Chipo'), product = name => tx.product.findFirst({ where: { name, isActive: true } });
  if (!pharmacist || !people.accounts || !rudo || !chipo) return;
  if (!await product('Morphine')) { await addProducts(tx, [['Morphine', 'TABLET', 'tablet', 'Medicines', 'DANGEROUS_DRUG', 'exempt', [['morphine sulfate', '10', 'mg']], [['Strip of 10', 10, '6.00'], ['Single', 1, '0.65']], 200, 60, '0.30']], await tx.product.count() + 100, people); }
  await tx.patient.update({ where: { id: rudo.id }, data: { title: 'Mrs', dateOfBirth: new Date('1979-03-14'), street: '7 Sample Avenue', area: 'Avondale', city: 'Harare', address: '7 Sample Avenue, Avondale, Harare', suffix: '00' } });
  await tx.patient.create({ data: { firstName: 'Tawanda', surname: 'Sample', name: 'Tawanda Sample', title: 'Master', dateOfBirth: new Date('2016-08-02'), suffix: '01', mainMemberId: rudo.id, medicalAidName: rudo.medicalAidName, memberNo: rudo.memberNo, street: '7 Sample Avenue', area: 'Avondale', city: 'Harare', address: '7 Sample Avenue, Avondale, Harare' } });
  const outside = await tx.prescriber.create({ data: { name: 'Dr Sample', regNo: 'SAMPLE-001', practice: 'Sample Surgery' } }), ours = await tx.prescriber.create({ data: { name: doctor.name, userId: doctor.id, regNo: 'SAMPLE-002', practice: 'Test Clinic' } }), day = 86_400_000, ago = n => new Date(Date.now() - n * day);
  const script = async (patient, prescriber, name, quantity, directions, extra, given, daysAgo) => tx.script.create({ data: { status: 'ACTIVE', siteId: 'chinhoyi', patientId: patient.id, prescriberId: prescriber.id, issuedOn: new Date(ago(daysAgo).toISOString().slice(0, 10)), createdById: pharmacist.id, createdAt: ago(daysAgo), items: { create: { productId: (await product(name)).id, quantity, directions } }, ...(given ? { issues: { create: { kind: 'SUPPLY', requestKey: `sample-${name}`, note: 'Sample record', issuedById: pharmacist.id, createdAt: ago(daysAgo), items: { create: { productId: (await product(name)).id, quantity: given } } } } } : {}), ...extra } });
  await script(rudo, outside, 'Amlodipine', 30, 'One every morning', { repeats: 5, repeatDays: 30 }, 30, 28);
  await script(chipo, outside, 'Amoxicillin', 21, 'One three times a day', {}, 15, 2);
  await script(chipo, ours, 'Metformin', 60, 'One twice a day with food', { status: 'SENT', fromSiteId: clinicUser.siteId, createdById: doctor.id, note: 'New diagnosis. Please explain how to take it.' }, 0, 0);
}

async function setup() {
  execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], { stdio: 'inherit' });
  await seed();
}
async function seed() {
  const { prisma: db } = require('../dist/common/prisma.js');
  const { hashPassword } = require('../dist/auth/passwords.js');
  try {
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(820261212)::text`;
      if (await tx.user.count()) { await addSamples(tx); await addAids(tx); await addDispensary(tx); return; } // a later start keeps testers' passwords, orders and stock
      const shared = process.env.STAFF_PASSWORD, people = {}, lines = ['Staff test accounts. Each person chooses a new password at first sign-in.', ''];
      if (shared !== undefined && (shared.length < 15 || shared.length > 128)) throw new Error('STAFF_PASSWORD must be 15–128 characters.');
      const counts = {};
      for (const site of await tx.branch.findMany({ orderBy: { id: 'asc' } })) { const n = counts[site.type] = (counts[site.type] || 0) + 1, kind = site.type[0] + site.type.slice(1).toLowerCase(); await tx.branch.update({ where: { id: site.id }, data: { name: `Test ${kind} ${n}`, address: `Sample location ${kind} ${n}`, phone: null, hours: null, mapsUrl: null } }); }
      for (const [key, name, roleId, siteId = null] of accounts) {
        const password = shared ?? randomBytes(15).toString('base64url'), email = `${key}@staff-test.example`;
        people[key] = await tx.user.create({ data: { name, email, passwordHash: hashPassword(password), mustChangePassword: true, assignments: { create: { roleId, siteId } } } });
        if (shared === undefined) lines.push(`${name}\n  Email: ${email}\n  Temporary password: ${password}\n`);
      }
      await tx.exchangeRate.create({ data: { currency: 'ZWG', perUsd: '25', setById: people.accounts.id } });
      for (const siteId of ['chinhoyi', 'gumbe']) await tx.till.create({ data: { siteId, name: 'Till 1', code: '1' } });
      await addProducts(tx, catalogue, 0, people);
      await addSamples(tx);
      await addAids(tx);
      if (shared === undefined) { // publish the invitations before the accounts are committed
        fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
        const file = path.join(privateDir, 'accounts.txt'), temp = `${file}.${randomBytes(8).toString('hex')}`;
        fs.writeFileSync(temp, lines.join('\n'), { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file);
      }
      await addDispensary(tx);
    }, { timeout: 60_000 });
  } finally { await db.$disconnect(); }
}

async function main() {
  const command = process.argv[2];
  if (command === 'setup' || command === 'serve') await setup();
  if (command === 'seed') await seed();
  if (command === 'start' || command === 'serve') { fs.accessSync(path.resolve(apiDir, '../web/dist-staff/index.html')); require('../dist/main.js'); }
  else if (!['setup', 'seed'].includes(command)) throw new Error('Choose setup, seed, start or serve.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
