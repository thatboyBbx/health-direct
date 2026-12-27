import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';
import { prisma, Tx } from './prisma';

export const PERMISSIONS = {
  'user.view': 'See people and their roles', 'user.manage': 'Create people and assign roles', 'role.manage': 'Create and edit roles',
  'site.manage': 'Create and edit sites', 'till.manage': 'Create and edit tills', 'audit.view': 'See the audit trail',
  'product.view': 'Search products', 'product.manage': 'Create and edit products', 'product.classify': 'Set supply and tax categories',
  'price.view': 'See selling prices', 'price.manage': 'Propose selling prices', 'price.approve': 'Approve selling prices',
  'cost.view': 'See cost prices', 'rate.manage': 'Set exchange rates and tax',
  'stock.view': 'See stock', 'stock.receive': 'Receive from suppliers', 'stock.request': 'Request and confirm stock', 'stock.supply': 'Confirm and dispatch requests',
  'stock.adjust': 'Count stock and raise write-offs', 'stock.approve': 'Approve write-offs, counts and discrepancies',
  'sale.create': 'Sell at a till', 'sale.view': 'See all sales', 'refund.approve': 'Approve refunds', 'shift.approve': 'Approve cash-ups',
  'prescription.manage': 'Approve till orders and release prescription medicines',
  'prescription.write': 'Write prescriptions and send them to a pharmacy',
  'account.manage': 'Open shop accounts and set credit limits', 'report.view': 'See reports',
  'aid.manage': 'Set up medical aid policies', 'discount.view': 'See the discount log',
} as const;
export type Permission = keyof typeof PERMISSIONS;

export type Me = {
  id: string; name: string; email: string; passwordHash: string; mustChangePassword: boolean; onDutySiteId: string | null; tokenHash: string;
  assignments: { siteId: string | null; roleKey: string; roleName: string; permissions: string[] }[];
};
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const can = (me: Me, permission: Permission, siteId?: string) =>
  me.assignments.some(a => a.permissions.includes(permission) && (a.siteId === null || siteId === undefined || a.siteId === siteId));
export function need(me: Me, permission: Permission | Permission[], siteId?: string) {
  if (![permission].flat().some(p => can(me, p, siteId))) throw new ForbiddenException('You do not have access to this action.');
}
/** Sites where the person holds any of these permissions. null means every site. */
export function sitesWith(me: Me, ...permissions: Permission[]): string[] | null {
  const held = me.assignments.filter(a => permissions.some(p => a.permissions.includes(p)));
  if (!held.length) throw new ForbiddenException('You do not have access to this action.');
  return held.some(a => a.siteId === null) ? null : held.map(a => a.siteId!);
}
/** A Prisma filter for one chosen site, or for every site the person may see. */
export function siteFilter(me: Me, siteId: string | undefined, ...permissions: Permission[]) {
  const allowed = sitesWith(me, ...permissions);
  if (siteId) { need(me, permissions, siteId); return siteId; }
  return allowed ? { in: allowed } : undefined;
}
export function notOwnWork(me: Me, personId: string, what: string) {
  if (me.id === personId) throw new ForbiddenException(`You cannot approve your own ${what}. Ask someone else to approve it.`);
}

const withAssignments = { assignments: { include: { role: { include: { permissions: true } }, site: { select: { isActive: true } } } } } as const;
/** Screens that refresh themselves say so, and do not keep an unattended session alive. A pharmacist on duty stays reachable. */
export async function loadSession(header: string | undefined, background = false): Promise<Me> {
  const match = /^Bearer ([a-f0-9]{64})$/.exec(header || '');
  if (!match) throw new UnauthorizedException('Please sign in.');
  const tokenHash = hashToken(match[1]), now = Date.now(), idle = 30 * 60_000;
  const session = await prisma.session.findUnique({ where: { tokenHash }, include: { user: { include: withAssignments } } });
  if (!session || !session.user.isActive || session.expiresAt.getTime() <= now || session.lastSeenAt.getTime() <= now - idle) {
    if (session) await prisma.session.deleteMany({ where: { id: session.id } });
    throw new UnauthorizedException('Your session has expired. Please sign in.');
  }
  if (session.lastSeenAt.getTime() < now - 60_000 && (!background || session.user.onDutySiteId)) await prisma.session.updateMany({ where: { id: session.id, lastSeenAt: { gt: new Date(now - idle) } }, data: { lastSeenAt: new Date(now) } });
  const { user } = session;
  return {
    id: user.id, name: user.name, email: user.email, passwordHash: user.passwordHash, mustChangePassword: user.mustChangePassword, onDutySiteId: user.onDutySiteId, tokenHash,
    assignments: user.assignments.filter(a => !a.site || a.site.isActive).map(a => ({ siteId: a.siteId, roleKey: a.role.key, roleName: a.role.name, permissions: a.role.permissions.map(p => p.permission) })),
  };
}
export const publicMe = ({ passwordHash, tokenHash, ...me }: Me) => me;

export const Public = () => SetMetadata('public', true);
export const AllowPasswordChange = () => SetMetadata('allowPasswordChange', true);
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): Me => context.switchToHttp().getRequest().me);

/** Every route needs a signed-in person unless it is marked @Public. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext) {
    if (this.reflector.get('public', context.getHandler())) return true;
    const request = context.switchToHttp().getRequest();
    request.me = await loadSession(request.headers.authorization, request.headers['x-background'] === '1');
    if (request.me.mustChangePassword && !this.reflector.get('allowPasswordChange', context.getHandler())) throw new ForbiddenException('Change your password before continuing.');
    return true;
  }
}

export const audit = (tx: Tx, me: { id: string; name: string; email: string }, action: string, targetType: string, targetId: string, description: string, extra: { siteId?: string | null; details?: unknown } = {}) =>
  tx.auditEvent.create({ data: { actorId: me.id, actorName: me.name, actorEmail: me.email, action, targetType, targetId, description, siteId: extra.siteId ?? null, ...(extra.details === undefined ? {} : { details: JSON.parse(JSON.stringify(extra.details)) }) } });
