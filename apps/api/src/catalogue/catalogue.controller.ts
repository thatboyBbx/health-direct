import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { DosageForm, Prisma, SupplyCategory } from '@prisma/client';
import { audit, can, CurrentUser, Me, need, notOwnWork } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, decimal, int, list, oneOf, optional, page as readPage, str, today, unique } from '../common/validate';
import { currentPrices, currentRates } from './pricing';

const compact = (value: string) => value.toLowerCase().replace(/\s/g, '');
export const productView = { taxCategory: true, ingredients: { include: { ingredient: true } }, aliases: true, packs: { where: { isActive: true }, orderBy: { unitsPerPack: 'asc' as const } } } satisfies Prisma.ProductInclude;
const label = (p: { name: string; brandName?: string | null; strength: string }) => [p.name, p.strength, p.brandName ? `(${p.brandName})` : ''].filter(Boolean).join(' ');

/** A product as every screen sees it: packs with today's prices, and how many each site can sell. */
export async function describeProducts(me: Me, products: Prisma.ProductGetPayload<{ include: typeof productView }>[], siteId?: string) {
  const balances = await prisma.stockBalance.findMany({ where: { status: 'AVAILABLE', onHand: { gt: 0 }, site: { isActive: true }, batch: { productId: { in: products.map(p => p.id) }, expiryDate: { gte: today() } } }, select: { siteId: true, onHand: true, reserved: true, batch: { select: { productId: true } } } });
  const prices = can(me, 'price.view') ? await currentPrices(products.flatMap(p => p.packs.map(k => k.id)), siteId) : new Map();
  return products.map(({ searchText, identityKey, ...p }) => {
    const availability: Record<string, number> = {};
    for (const b of balances) if (b.batch.productId === p.id && b.onHand > b.reserved) availability[b.siteId] = (availability[b.siteId] || 0) + b.onHand - b.reserved;
    return { ...p, aliases: p.aliases.map(a => a.alias), ingredients: p.ingredients.map(({ ingredient, productId, ingredientId, ...i }) => ({ name: ingredient.name, ...i })), packs: p.packs.map(k => ({ ...k, price: prices.get(k.id) ?? null })), availability };
  });
}

function readProduct(input: unknown) {
  const data = body(input);
  const ingredients = list(data.ingredients ?? [], 'ingredients', 0, 20).map(i => ({
    name: str(i.name, 'Ingredient', 120).toLowerCase(), strengthValue: decimal(i.strengthValue, 'Ingredient strength', 4, '0.0001'), strengthUnit: str(i.strengthUnit, 'Strength unit', 20),
    perValue: i.perValue ? decimal(i.perValue, 'Per amount', 4, '0.0001') : null, perUnit: optional(i.perUnit, 'Per unit', 20),
  }));
  unique(ingredients.map(i => i.name), 'Add each ingredient once.');
  if (ingredients.some(i => !!i.perValue !== !!i.perUnit)) throw new BadRequestException('Enter both the amount and the unit after “per”, or leave both blank.');
  const fromIngredients = ingredients.map(i => `${i.strengthValue} ${i.strengthUnit}${i.perValue ? ` / ${i.perValue} ${i.perUnit}` : ''}`).join(' + ');
  const packs = list(data.packs ?? [], 'packs', 0, 20).map(p => ({ id: optional(p.id, 'Pack'), name: str(p.name, 'Pack name', 80), unitsPerPack: int(p.unitsPerPack, 'Units in the pack', 1, 100_000), barcode: optional(p.barcode, 'Barcode', 60) }));
  unique(packs.map(p => p.name.toLowerCase()), 'Give each pack a different name.');
  const aliases = [...new Set<string>((Array.isArray(data.aliases) ? data.aliases : []).map((a: unknown) => str(a, 'Other name', 120)))];
  const product = {
    name: str(data.name, 'Product name', 200), brandName: optional(data.brandName, 'Brand', 120), strength: optional(data.strength, 'Strength', 100) || fromIngredients, dosageForm: oneOf(data.dosageForm, Object.values(DosageForm), 'form'),
    unit: str(data.unit, 'Unit', 40), category: optional(data.category, 'Category', 100) || 'Uncategorised', productType: optional(data.productType, 'Type', 100) || '', registrationNo: optional(data.registrationNo, 'Registration number', 80), description: optional(data.description, 'Description', 500) || '', isCommon: data.isCommon === true,
  };
  const identityKey = compact([product.name, product.brandName || '', product.strength, product.dosageForm, product.unit].join('|'));
  const searchText = [product.name, product.brandName, product.strength, compact(product.strength), product.dosageForm, product.unit, product.category, product.productType, ...ingredients.map(i => i.name), ...aliases, ...packs.map(p => p.barcode)].filter(Boolean).join(' ').toLowerCase();
  return { product: { ...product, identityKey, searchText }, ingredients, packs, aliases };
}
async function saveIngredients(tx: Tx, productId: string, ingredients: ReturnType<typeof readProduct>['ingredients']) {
  await tx.productIngredient.deleteMany({ where: { productId } });
  for (const { name, ...strength } of ingredients) {
    const ingredient = await tx.ingredient.upsert({ where: { name }, create: { name }, update: {} });
    await tx.productIngredient.create({ data: { productId, ingredientId: ingredient.id, ...strength } });
  }
}
async function barcodesFree(tx: Tx, packs: { id: string | null; barcode: string | null }[]) {
  const codes = packs.flatMap(p => p.barcode ? [p.barcode] : []); unique(codes, 'Each barcode can belong to one pack only.');
  const taken = await tx.productPack.findFirst({ where: { barcode: { in: codes }, id: { notIn: packs.flatMap(p => p.id ? [p.id] : []) } }, include: { product: true } });
  if (taken) throw new ConflictException(`Barcode ${taken.barcode} already belongs to ${label(taken.product)}, ${taken.name}.`);
}

@Controller()
export class CatalogueController {
  @Get('products') async products(@CurrentUser() me: Me, @Query() query: Record<string, string>) {
    need(me, 'product.view');
    const page = readPage(query.page), pageSize = query.ids ? 100 : 30, words = (query.q || '').slice(0, 120).toLowerCase().split(/\s+/).filter(Boolean);
    const where: Prisma.ProductWhereInput = {
      ...(query.inactive === 'true' ? {} : { isActive: true }), ...(query.form ? { dosageForm: oneOf(query.form, Object.values(DosageForm), 'form') } : {}), ...(query.category ? { category: query.category } : {}),
      ...(query.supply ? { supplyCategory: oneOf(query.supply, Object.values(SupplyCategory), 'supply category') } : {}), ...(query.setup === 'true' ? { OR: [{ supplyCategory: 'UNCLASSIFIED' }, { taxCategoryId: null }] } : {}),
      AND: words.map(word => ({ searchText: { contains: word } })), ...(query.ids ? { id: { in: query.ids.split(',').slice(0, 100) } } : {}),
    };
    const [products, total] = await prisma.$transaction([prisma.product.findMany({ where, include: productView, orderBy: [{ name: 'asc' }, { strength: 'asc' }, { id: 'asc' }], take: pageSize, skip: (page - 1) * pageSize }), prisma.product.count({ where })]);
    return { total, page, pageSize, products: await describeProducts(me, products, query.siteId) };
  }

  @Get('products/options') async options(@CurrentUser() me: Me) {
    need(me, 'product.view');
    const [categories, taxCategories] = await Promise.all([prisma.product.findMany({ distinct: ['category'], select: { category: true }, orderBy: { category: 'asc' } }), prisma.taxCategory.findMany({ orderBy: { name: 'asc' } })]);
    return { forms: Object.values(DosageForm), supplyCategories: Object.values(SupplyCategory), categories: categories.map(c => c.category), taxCategories };
  }

  @Post('products') async create(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'product.manage');
    const { product, ingredients, packs, aliases } = readProduct(input);
    return transaction(async tx => {
      const same = await tx.product.findUnique({ where: { identityKey: product.identityKey } });
      if (same) throw new ConflictException(`This product already exists as ${label(same)}${same.isActive ? '' : ', but it is inactive'}.`);
      await barcodesFree(tx, packs);
      const wanted = packs.some(p => p.unitsPerPack === 1) ? packs : [{ id: null, name: 'Single', unitsPerPack: 1, barcode: null }, ...packs];
      const created = await tx.product.create({ data: { ...product, aliases: { create: aliases.map(alias => ({ alias })) }, packs: { create: wanted.map(({ id, ...p }) => p) } } });
      await saveIngredients(tx, created.id, ingredients);
      await audit(tx, me, 'PRODUCT_CREATED', 'PRODUCT', created.id, `Created product ${label(created)}`, { details: { ...product, ingredients, packs: wanted, aliases } });
      return tx.product.findUnique({ where: { id: created.id }, include: productView });
    });
  }

  @Patch('products/:id') async update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'product.manage');
    const { product, ingredients, packs, aliases } = readProduct(input), isActive = body(input).isActive !== false;
    return transaction(async tx => {
      const before = await tx.product.findUnique({ where: { id }, include: { ...productView, _count: { select: { batches: true } } } });
      if (!before) throw new NotFoundException('Product not found.');
      if (before._count.batches && before.unit !== product.unit) throw new ConflictException('This product already has stock counted in its current unit, so the unit cannot change.');
      if (!isActive && before.isActive && await tx.stockBalance.count({ where: { batch: { productId: id }, onHand: { gt: 0 } } })) throw new ConflictException('This product still has stock. Sell, move or write it off first.');
      const same = await tx.product.findUnique({ where: { identityKey: product.identityKey } });
      // A duplicate carried over from the old system keeps its own key until it is merged.
      const inherited = before.identityKey === `${product.identityKey}#${id}`;
      if (same && same.id !== id && !inherited) throw new ConflictException(`Another product already has these details: ${label(same)}. Merge them instead.`);
      await barcodesFree(tx, packs);
      for (const pack of before.packs) if (!packs.some(p => p.id === pack.id)) { if (pack.unitsPerPack === 1) throw new ConflictException('Keep the single-unit pack.'); await tx.productPack.update({ where: { id: pack.id }, data: { isActive: false, barcode: null, name: `${pack.name} (removed ${pack.id.slice(-4)})` } }); }
      for (const { id: packId, ...pack } of packs) {
        const old = packId ? before.packs.find(p => p.id === packId) : undefined;
        if (packId && !old) throw new BadRequestException('Pack not found.');
        if (old && old.unitsPerPack !== pack.unitsPerPack) throw new ConflictException(`The number of units in “${old.name}” cannot change. Remove it and add a new pack.`);
        if (old) await tx.productPack.update({ where: { id: old.id }, data: pack }); else await tx.productPack.create({ data: { ...pack, productId: id } });
      }
      await tx.productAlias.deleteMany({ where: { productId: id } });
      const updated = await tx.product.update({ where: { id }, data: { ...product, identityKey: inherited ? before.identityKey : product.identityKey, isActive, aliases: { create: aliases.map(alias => ({ alias })) } } });
      await saveIngredients(tx, id, ingredients);
      await audit(tx, me, 'PRODUCT_UPDATED', 'PRODUCT', id, `Updated product ${label(updated)}`, { details: { before: { name: before.name, brandName: before.brandName, strength: before.strength, dosageForm: before.dosageForm, category: before.category, isActive: before.isActive }, after: { ...product, isActive } } });
      return tx.product.findUnique({ where: { id }, include: productView });
    });
  }

  /** Pharmacists decide how a product may be supplied. Accounts may also set its tax. */
  @Patch('products/:id/classify') async classify(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    const data = body(input);
    if (data.supplyCategory !== undefined) need(me, 'product.classify');
    if (data.taxCategoryId !== undefined) need(me, ['product.classify', 'rate.manage']);
    const change = { ...(data.supplyCategory !== undefined ? { supplyCategory: oneOf(data.supplyCategory, Object.values(SupplyCategory), 'supply category') } : {}), ...(data.taxCategoryId !== undefined ? { taxCategoryId: str(data.taxCategoryId, 'Tax category') } : {}) };
    if (!Object.keys(change).length) throw new BadRequestException('Choose a supply category or a tax category.');
    return transaction(async tx => {
      const before = await tx.product.findUnique({ where: { id }, include: { taxCategory: true } });
      if (!before) throw new NotFoundException('Product not found.');
      const after = await tx.product.update({ where: { id }, data: change, include: { taxCategory: true } });
      await audit(tx, me, 'PRODUCT_CLASSIFIED', 'PRODUCT', id, `Classified ${label(after)}`, { details: { before: { supply: before.supplyCategory, tax: before.taxCategory?.name }, after: { supply: after.supplyCategory, tax: after.taxCategory?.name } } });
      return { ok: true };
    });
  }

  /** Moves everything from a duplicate onto the product being kept, then retires the duplicate. */
  @Post('products/:id/merge') async merge(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'product.manage');
    const intoId = str(body(input).intoId, 'Product to keep');
    if (id === intoId) throw new BadRequestException('Choose two different products.');
    await transaction(async tx => {
      const [from, into] = await Promise.all([id, intoId].map(x => prisma.product.findUnique({ where: { id: x }, include: { batches: true } })));
      if (!from || !into || !from.isActive || !into.isActive) throw new NotFoundException('Choose two active products.');
      if (compact(from.unit) !== compact(into.unit)) throw new ConflictException('These products are counted in different units, so they cannot be merged.');
      const clash = from.batches.find(b => into.batches.some(x => x.batchKey === b.batchKey));
      if (clash) throw new ConflictException(`Both products have batch ${clash.batchNumber}. Correct one of them with a stock count first.`);
      if (await tx.prescriptionItem.count({ where: { productId: id, prescription: { status: 'READY' } } })) throw new ConflictException('A released prescription still uses this product. Complete or cancel it first.');
      await tx.stockBatch.updateMany({ where: { productId: id }, data: { productId: intoId } });
      await tx.requestItem.updateMany({ where: { productId: id }, data: { productId: intoId } });
      await tx.productPack.updateMany({ where: { productId: id }, data: { barcode: null, isActive: false } });
      await tx.product.update({ where: { id }, data: { isActive: false } });
      await audit(tx, me, 'PRODUCT_MERGED', 'PRODUCT', intoId, `Merged duplicate ${label(from)} into ${label(into)}`, { details: { from: id, batches: from.batches.map(b => b.batchNumber) } });
    });
    return { ok: true };
  }

  // ── Selling prices: Accounts proposes, a Director approves ──
  @Get('prices') prices(@CurrentUser() me: Me, @Query('status') status?: string) {
    need(me, ['price.manage', 'price.approve']);
    return prisma.productPrice.findMany({ where: status ? { status: oneOf(status, ['PENDING', 'APPROVED', 'REJECTED'] as const, 'status') } : {}, include: { pack: { include: { product: { select: { name: true, brandName: true, strength: true } } } }, site: { select: { code: true, name: true } }, requestedBy: { select: { id: true, name: true } }, decidedBy: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 200 });
  }
  @Post('prices') async propose(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'price.manage');
    const data = body(input), packId = str(data.packId, 'Pack'), siteId = optional(data.siteId, 'Site'), amount = decimal(data.amount, 'Price', 2, '0.01');
    return transaction(async tx => {
      const pack = await tx.productPack.findUnique({ where: { id: packId }, include: { product: true } });
      if (!pack?.isActive) throw new NotFoundException('Pack not found.');
      if (siteId && (await tx.branch.findUnique({ where: { id: siteId } }))?.type !== 'PHARMACY') throw new BadRequestException('Prices can be set for pharmacies only.');
      await tx.productPrice.updateMany({ where: { packId, siteId, status: 'PENDING' }, data: { status: 'REJECTED', decidedAt: new Date() } });
      const price = await tx.productPrice.create({ data: { packId, siteId, amount, requestedById: me.id } });
      await audit(tx, me, 'PRICE_PROPOSED', 'PRODUCT', pack.productId, `Proposed USD ${amount.toFixed(2)} for ${label(pack.product)}, ${pack.name}`, { siteId });
      return price;
    });
  }
  @Post('prices/:id/decision') async decidePrice(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'price.approve');
    const decision = oneOf(body(input).decision, ['APPROVED', 'REJECTED'] as const, 'decision');
    await transaction(async tx => {
      const price = await tx.productPrice.findUnique({ where: { id }, include: { pack: { include: { product: true } } } });
      if (!price) throw new NotFoundException('Price not found.');
      if (decision === 'APPROVED') notOwnWork(me, price.requestedById, 'price');
      const { count } = await tx.productPrice.updateMany({ where: { id, status: 'PENDING' }, data: { status: decision, decidedById: me.id, decidedAt: new Date(), ...(decision === 'APPROVED' ? { effectiveFrom: new Date() } : {}) } });
      if (!count) throw new ConflictException('This price has already been decided.');
      await audit(tx, me, 'PRICE_DECIDED', 'PRODUCT', price.pack.productId, `${decision === 'APPROVED' ? 'Approved' : 'Rejected'} USD ${price.amount.toFixed(2)} for ${label(price.pack.product)}, ${price.pack.name}`, { siteId: price.siteId });
    });
    return { ok: true };
  }

  // ── Exchange rates and tax ──
  @Get('rates') rates(@CurrentUser() me: Me) { need(me, ['price.view', 'rate.manage']); return currentRates(); }
  @Post('rates') async setRate(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'rate.manage');
    const currency = oneOf(body(input).currency, ['ZWG'] as const, 'currency'), perUsd = decimal(body(input).perUsd, 'Rate', 6, '0.000001');
    return transaction(async tx => { const rate = await tx.exchangeRate.create({ data: { currency, perUsd, setById: me.id } }); await audit(tx, me, 'RATE_SET', 'RATE', rate.id, `Set the rate to ${perUsd} ${currency} per US dollar`); return rate; });
  }
  @Patch('tax-categories/:id') async setTax(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'rate.manage');
    const ratePercent = decimal(body(input).ratePercent, 'Tax rate');
    if (ratePercent.gt(100)) throw new BadRequestException('Tax rate must be 100 or less.');
    await transaction(async tx => {
      const before = await tx.taxCategory.findUnique({ where: { id } });
      if (!before) throw new NotFoundException('Tax category not found.');
      if (before.key !== 'STANDARD') throw new ConflictException('Exempt and zero-rated stay at 0%.');
      await tx.taxCategory.update({ where: { id }, data: { ratePercent } });
      await audit(tx, me, 'TAX_RATE_SET', 'TAX', id, `Changed ${before.name} from ${before.ratePercent}% to ${ratePercent}%`);
    });
    return { ok: true };
  }
}
