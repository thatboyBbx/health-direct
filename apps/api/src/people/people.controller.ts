import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Prisma, SiteType } from '@prisma/client';
import { hashPassword } from '../auth/passwords';
import { audit, CurrentUser, hashToken, Me, need, Permission, PERMISSIONS } from '../common/access';
import { prisma, transaction, Tx } from '../common/prisma';
import { body, email, list, newPassword, oneOf, optional, str, unique } from '../common/validate';

const personView = { id: true, name: true, email: true, isActive: true, professionalRegNo: true, assignments: { select: { id: true, roleId: true, siteId: true, role: { select: { key: true, name: true } }, site: { select: { code: true, name: true, address: true } } } } } satisfies Prisma.UserSelect;

/** Checks that each role is given at the right kind of site. */
async function readAssignments(tx: Tx, value: unknown) {
  const wanted = list(value, 'roles', 1, 20).map(a => ({ roleId: str(a.roleId, 'Role'), siteId: optional(a.siteId, 'Site') }));
  unique(wanted.map(a => `${a.roleId}|${a.siteId}`), 'Each role can be given once per site.');
  const labels: string[] = [];
  for (const { roleId, siteId } of wanted) {
    const role = await tx.role.findUnique({ where: { id: roleId } });
    if (!role) throw new BadRequestException('Role not found.');
    if (!role.siteType) {
      if (siteId) throw new BadRequestException(`${role.name} covers every site, so leave the site blank.`);
      labels.push(role.name); continue;
    }
    const site = siteId ? await tx.branch.findUnique({ where: { id: siteId } }) : null;
    if (!site || site.type !== role.siteType || !site.isActive) throw new BadRequestException(`${role.name} needs an active ${role.siteType.toLowerCase()} site.`);
    labels.push(`${role.name} at ${site.code}`);
  }
  return { wanted, labels };
}
/** Someone must always be able to manage accounts. */
async function keepAnAdministrator(tx: Tx) {
  if (!await tx.user.count({ where: { isActive: true, assignments: { some: { role: { permissions: { some: { permission: 'user.manage' } } } } } } })) throw new ConflictException('At least one active Super User must remain.');
}
function readRole(input: unknown) {
  const data = body(input);
  if (!Array.isArray(data.permissions) || data.permissions.some((p: unknown) => typeof p !== 'string' || !(p in PERMISSIONS))) throw new BadRequestException('Choose valid permissions.');
  return { name: str(data.name, 'Role name', 80), description: optional(data.description, 'Description', 300) || '', permissions: [...new Set(data.permissions as Permission[])] };
}

@Controller()
export class PeopleController {
  @Get('users') users(@CurrentUser() me: Me) { need(me, ['user.view', 'user.manage']); return prisma.user.findMany({ select: personView, orderBy: { name: 'asc' } }); }

  @Post('users') async create(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'user.manage');
    const data = body(input), person = { name: str(data.name, 'Name'), email: email(data.email), professionalRegNo: optional(data.professionalRegNo, 'Registration number', 60) }, pass = newPassword(data.password);
    return transaction(async tx => {
      if (await tx.user.findUnique({ where: { email: person.email } })) throw new ConflictException('An account with this email already exists.');
      const { wanted, labels } = await readAssignments(tx, data.assignments);
      const user = await tx.user.create({ data: { ...person, passwordHash: hashPassword(pass), mustChangePassword: true, assignments: { create: wanted } }, select: personView });
      await audit(tx, me, 'USER_CREATED', 'USER', user.id, `Created ${user.name} (${user.email})`, { details: { roles: labels } });
      return user;
    });
  }

  @Patch('users/:id') async update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'user.manage');
    const data = body(input), name = str(data.name, 'Name'), professionalRegNo = optional(data.professionalRegNo, 'Registration number', 60);
    return transaction(async tx => {
      const before = await tx.user.findUnique({ where: { id }, select: personView });
      if (!before) throw new NotFoundException('Person not found.');
      const { wanted, labels } = await readAssignments(tx, data.assignments);
      await tx.userAssignment.deleteMany({ where: { userId: id } });
      const user = await tx.user.update({ where: { id }, data: { name, professionalRegNo, assignments: { create: wanted } }, select: personView });
      await keepAnAdministrator(tx);
      await audit(tx, me, 'USER_UPDATED', 'USER', id, `Updated ${user.name} (${user.email})`, { details: { before: before.assignments.map(a => a.site ? `${a.role.name} at ${a.site.code}` : a.role.name), after: labels } });
      return user;
    });
  }

  @Patch('users/:id/status') async setStatus(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'user.manage');
    const { isActive } = body(input);
    if (typeof isActive !== 'boolean') throw new BadRequestException('Choose an account status.');
    if (id === me.id) throw new ConflictException('You cannot deactivate your own account.');
    await transaction(async tx => {
      const user = await tx.user.findUnique({ where: { id } });
      if (!user) throw new NotFoundException('Person not found.');
      if (user.isActive === isActive) throw new ConflictException('Account already has that status.');
      if (!isActive && await tx.tillShift.count({ where: { cashierId: id, closedAt: null } })) throw new ConflictException('Close this person’s till shift before deactivating the account.');
      await tx.user.update({ where: { id }, data: { isActive } });
      if (!isActive) await tx.session.deleteMany({ where: { userId: id } });
      await keepAnAdministrator(tx);
      await audit(tx, me, isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED', 'USER', id, `${isActive ? 'Activated' : 'Deactivated'} ${user.name} (${user.email})`);
    });
    return { ok: true };
  }

  @Post('users/:id/reset-password') async resetPassword(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'user.manage');
    const next = newPassword(body(input).newPassword);
    if (id === me.id) throw new ConflictException('Change your own password under Profile.');
    await transaction(async tx => {
      const user = await tx.user.findUnique({ where: { id } });
      if (!user) throw new NotFoundException('Person not found.');
      await tx.user.update({ where: { id }, data: { passwordHash: hashPassword(next), mustChangePassword: true } });
      await tx.session.deleteMany({ where: { userId: id } });
      await tx.loginThrottle.deleteMany({ where: { key: hashToken(user.email) } });
      await audit(tx, me, 'PASSWORD_RESET', 'USER', id, `Reset password for ${user.name} (${user.email})`);
    });
    return { ok: true };
  }

  @Get('roles') async roles(@CurrentUser() me: Me) {
    need(me, ['user.view', 'user.manage', 'role.manage']);
    const roles = await prisma.role.findMany({ include: { permissions: true, _count: { select: { assignments: true } } }, orderBy: [{ isSystem: 'desc' }, { name: 'asc' }] });
    return { permissions: PERMISSIONS, roles: roles.map(({ permissions, _count, ...role }) => ({ ...role, permissions: permissions.map(p => p.permission), people: _count.assignments })) };
  }

  @Post('roles') async createRole(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'role.manage');
    const { permissions, ...role } = readRole(input), siteType = body(input).siteType ? oneOf(body(input).siteType, Object.values(SiteType), 'site type') : null;
    return transaction(async tx => {
      const key = role.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      if (await tx.role.findUnique({ where: { key } })) throw new ConflictException('A role with this name already exists.');
      const created = await tx.role.create({ data: { ...role, key, siteType, permissions: { create: permissions.map(permission => ({ permission })) } } });
      await audit(tx, me, 'ROLE_CREATED', 'ROLE', created.id, `Created role ${role.name}`, { details: { siteType, permissions } });
      return created;
    });
  }

  @Patch('roles/:id') async updateRole(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'role.manage');
    const { permissions, ...data } = readRole(input);
    await transaction(async tx => {
      const role = await tx.role.findUnique({ where: { id }, include: { permissions: true } });
      if (!role) throw new NotFoundException('Role not found.');
      if (role.key === 'SUPER_USER') throw new ConflictException('The Super User role is fixed, so that nobody can lock everyone out or give IT access to sales and stock.');
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      await tx.role.update({ where: { id }, data: { ...data, permissions: { create: permissions.map(permission => ({ permission })) } } });
      await audit(tx, me, 'ROLE_UPDATED', 'ROLE', id, `Updated role ${data.name}`, { details: { before: role.permissions.map(p => p.permission), after: permissions } });
    });
    return { ok: true };
  }
}
