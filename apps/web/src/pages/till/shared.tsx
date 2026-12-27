import { call, money, Pack, Product, toCents } from '../../api';

export type Line = { product: Product; pack: Pack; packs: number; directions?: string };
export type Amount = { type: 'PERCENT' | 'AMOUNT'; value: string };
export type Discount = Amount & { reason: string };
export type Rate = { currency: string; perUsd: string };
export type CustomerBrief = { id: string; name: string; phone: string | null; address?: string | null; medicalAidName: string | null; memberNo: string | null; allergies?: string | null; account?: { number: number; isActive: boolean } | null; title?: string | null; suffix?: string | null; dateOfBirth?: string | null; street?: string | null; area?: string | null; city?: string | null; notes?: string | null; smsConsent?: boolean };
export type OrderLine = { packId: string; packs: number; directions: string; aidCovered: boolean; pack: { id: string; name: string; unitsPerPack: number; product: { id: string; name: string; brandName: string | null; strength: string; unit: string; supplyCategory: string } } };
export type Order = { id: string; number: number; version: number; status: string; total: string; aidUsd: string; aidRequested: boolean; aidName: string | null; aidMemberNo: string | null; note: string | null; discountType: Amount['type'] | null; discountValue: string | null; discountReason: string | null; reviewNote: string | null; reviewedBy: { name: string } | null; queueNo: number | null; deliveryAddress: string | null; deliveryPhone: string | null; driver: string | null; createdAt: string; updatedAt: string; createdBy: { id: string; name: string }; customer: CustomerBrief | null; prescription: { number: number } | null; scriptIssue: { script: { id: string; number: number } } | null; lines: OrderLine[] };
export type Board = { orders: Order[]; onDuty: { id: string; name: string }[]; fromClinics: number };
export type AidPlan = { id: string; name: string; method: 'PERCENT' | 'FIXED'; percent: string | null; capUsd: string | null; capPeriod: 'SALE' | 'MONTH' | 'YEAR' | null; isActive: boolean; prices: { packId: string; amount: string; pack: { id: string; name: string; unitsPerPack: number; product: { id: string; name: string; brandName: string | null; strength: string } } }[] };
/** Money in cents. `max` is what is left under a spending cap, or null when there is none. */
export type AidTerms = { covered: Set<string>; amount: Amount | null; fixed: Map<string, number>; max: number | null };
export const capText: Record<string, string> = { SALE: 'per sale', MONTH: 'a month', YEAR: 'a year' };
export const planText = (p: AidPlan) => `${p.method === 'PERCENT' ? `Pays ${Number(p.percent)}%` : `Pays a fixed amount for each of ${p.prices.length} ${p.prices.length === 1 ? 'item' : 'items'}`}${p.capUsd ? `, up to ${money(p.capUsd)} ${capText[p.capPeriod!]}` : ''}`;

export const scripted = ['PRESCRIPTION', 'PRESCRIPTION_10', 'SPECIAL_RESTRICTED', 'DANGEROUS_DRUG'], dispensary = ['PHARMACIST_INITIATED', ...scripted];
export const groupOf = (supply: string) => dispensary.includes(supply) ? 'Dispensary' : supply === 'NOT_A_MEDICINE' ? 'Cosmetics & shop' : supply === 'UNCLASSIFIED' ? 'Not classified' : 'OTC';
export const orderDiscount = (o: Order): Discount | null => o.discountType && o.discountValue ? { type: o.discountType, value: String(Number(o.discountValue)), reason: o.discountReason || '' } : null;

/** The same arithmetic as the server, in cents, so the screen shows the final figures before anything is sent. */
export function priceCart(lines: Line[], discount: Amount | null, aid?: AidTerms | null) {
  const gross = lines.map(l => Math.round(Number(l.pack.price || 0) * 100) * l.packs), subtotal = gross.reduce((a, b) => a + b, 0);
  const off = !discount || !Number(discount.value) ? 0 : discount.type === 'PERCENT' ? Math.round(subtotal * Number(discount.value) / 100) : Math.min(Math.round(Number(discount.value) * 100), subtotal);
  let run = 0, given = 0, covered = 0, fixed = 0, tax = 0;
  lines.forEach((l, i) => { run += gross[i]; const soFar = subtotal ? Math.round(run * off / subtotal) : 0, net = gross[i] - (soFar - given), rate = Number(l.product.taxCategory?.ratePercent || 0); given = soFar; tax += Math.round(net * rate / (100 + rate)); if (aid?.covered.has(l.pack.id)) { covered += net; fixed += Math.min((aid.fixed.get(l.pack.id) || 0) * l.packs, net); } });
  const beforeCap = !aid ? 0 : !aid.amount ? fixed : aid.amount.type === 'PERCENT' ? Math.round(covered * Number(aid.amount.value || 0) / 100) : Math.min(toCents(aid.amount.value || 0), covered), aidPays = aid && aid.max !== null ? Math.min(beforeCap, aid.max) : beforeCap;
  return { subtotal, discount: off, tax, total: subtotal - off, aid: aidPays, due: subtotal - off - aidPays, capped: aidPays < beforeCap };
}
/** Splits a number of units into the largest priced packs. */
export function toPacks(product: Product, count: number): { pack: Pack; packs: number }[] {
  const result: { pack: Pack; packs: number }[] = []; let left = count;
  for (const pack of [...product.packs].filter(p => p.price).sort((a, b) => b.unitsPerPack - a.unitsPerPack)) { const packs = Math.floor(left / pack.unitsPerPack); if (packs) { result.push({ pack, packs }); left -= packs * pack.unitsPerPack; } }
  return result;
}
export async function fetchProducts(ids: string[], siteId: string) { return ids.length ? (await call<{ products: Product[] }>(`/products?siteId=${siteId}&ids=${[...new Set(ids)].join(',')}`)).products : []; }
export async function orderToLines(order: Order, siteId: string): Promise<Line[]> {
  const products = await fetchProducts(order.lines.map(l => l.pack.product.id), siteId);
  return order.lines.flatMap(l => { const product = products.find(p => p.id === l.pack.product.id), pack = product?.packs.find(k => k.id === l.packId); return product && pack ? [{ product, pack, packs: l.packs, directions: l.directions }] : []; });
}
const paths: Record<string, string> = {
  scan: 'M3 8V4h4M17 4h4v4M21 16v4h-4M7 20H3v-4M8 8v8M12 8v8M16 8v8', search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5', user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 4-6 8-6s8 2 8 6', phone: 'M5 4h4l2 5-3 2a12 12 0 0 0 5 5l2-3 5 2v4c0 1-1 2-2 2C10 21 3 13 3 6c0-1 1-2 2-2z', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', close: 'M6 6l12 12M18 6L6 18',
  save: 'M5 3h11l3 3v15H5zM8 3v5h7V3M8 21v-7h8v7', print: 'M7 9V3h10v6M7 17H4v-8h16v8h-3M7 14h10v7H7z', back: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10', truck: 'M2 6h12v11H2zM14 10h4l4 4v3h-8zM6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4', queue: 'M4 6h16M4 12h16M4 18h10', percent: 'M19 5L5 19M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4', account: 'M3 6h18v12H3zM3 10h18M7 15h4', card: 'M3 6h18v12H3zM3 10h18', pill: 'M10 21a5 5 0 0 1-7-7L14 3a5 5 0 0 1 7 7zM8 8l8 8', box: 'M12 3l8 4v10l-8 4-8-4V7zM4 7l8 4 8-4M12 11v10', warn: 'M12 4l9 16H3zM12 10v4M12 17v.5', send: 'M4 12l16-8-6 17-3-7z', flame: 'M12 3c1 4 5 6 5 11a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 1-3-1-6 1-10z', heart: 'M4 5h16v14H4zM12 8v8M8 12h8',
};
export const Icon = ({ name }: { name: string }) => <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>;
