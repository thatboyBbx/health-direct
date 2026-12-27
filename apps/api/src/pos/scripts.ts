import { Prisma } from '@prisma/client';
import { Tx } from '../common/prisma';
import { today } from '../common/validate';

const product = { select: { id: true, name: true, brandName: true, strength: true, unit: true, dosageForm: true, supplyCategory: true, isActive: true } } as const;
export const scriptView = {
  patient: { select: { id: true, name: true, firstName: true, surname: true, title: true, phone: true, dateOfBirth: true, medicalAidName: true, memberNo: true, suffix: true, allergies: true, address: true } }, prescriber: { select: { id: true, name: true, regNo: true, practice: true, phone: true } }, site: { select: { id: true, code: true, name: true } }, fromSite: { select: { id: true, code: true, name: true } }, createdBy: { select: { name: true } }, decidedBy: { select: { name: true } },
  items: { include: { product }, orderBy: { productId: 'asc' as const } }, issues: { orderBy: { createdAt: 'asc' as const }, include: { items: true, issuedBy: { select: { name: true } }, order: { select: { id: true, number: true, status: true } } } },
} satisfies Prisma.ScriptInclude;
export type FullScript = Prisma.ScriptGetPayload<{ include: typeof scriptView }>;
const DAY = 86_400_000;

/** Supplies left, what is owed and when the next repeat is due, all worked out from what was actually issued. A cancelled order no longer counts. */
export function scriptState(script: FullScript) {
  const live = script.issues.filter(i => i.order?.status !== 'CANCELLED'), supplies = live.filter(i => i.kind === 'SUPPLY'), last = supplies[supplies.length - 1];
  const items = script.items.map(i => { const given = live.filter(x => x.kind !== 'WRITTEN_OFF').flatMap(x => x.items).filter(x => x.productId === i.productId).reduce((n, x) => n + x.quantity, 0), writtenOff = live.filter(x => x.kind === 'WRITTEN_OFF').flatMap(x => x.items).filter(x => x.productId === i.productId).reduce((n, x) => n + x.quantity, 0); return { ...i, given, owed: Math.max(0, supplies.length * i.quantity - given - writtenOff) }; });
  const suppliesLeft = Math.max(0, script.repeats + 1 - supplies.length), open = ['SENT', 'ACTIVE'].includes(script.status);
  return { ...script, issues: script.issues, items, supplied: supplies.length, suppliesLeft: open ? suppliesLeft : 0, owes: open && items.some(i => i.owed > 0), nextDue: open && last && suppliesLeft && script.repeatDays ? new Date(Math.floor((last.createdAt.getTime() + 2 * 3600_000) / DAY) * DAY + script.repeatDays * DAY) : null, unpaid: live.some(i => i.order && i.order.status !== 'COMPLETED') };
}
export type ScriptState = ReturnType<typeof scriptState>;
export const daysEarly = (s: ScriptState) => s.nextDue ? Math.max(0, Math.round((s.nextDue.getTime() - today().getTime()) / DAY)) : 0;

/** Marks a prescription finished once everything on it has been supplied and paid for. */
export async function settleScript(tx: Tx, id: string) {
  const s = scriptState(await tx.script.findUniqueOrThrow({ where: { id }, include: scriptView }));
  if (s.status === 'ACTIVE' && !s.suppliesLeft && !s.owes && !s.unpaid) await tx.script.update({ where: { id }, data: { status: 'FINISHED' } });
}
