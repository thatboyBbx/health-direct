import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { SiteType } from '@prisma/client';
import { audit, CurrentUser, Me, need } from '../common/access';
import { prisma, transaction } from '../common/prisma';
import { body, oneOf, optional, phone, str } from '../common/validate';

function readSite(input: unknown) {
  const data = body(input), mapsUrl = optional(data.mapsUrl, 'Map link'), code = str(data.code, 'Short code', 8).toUpperCase();
  if (!/^[A-Z0-9]{2,8}$/.test(code)) throw new BadRequestException('Short code must be 2–8 letters or numbers.');
  if (mapsUrl) { try { if (!['http:', 'https:'].includes(new URL(mapsUrl).protocol)) throw new Error(); } catch { throw new BadRequestException('Map link must be a valid HTTP or HTTPS URL.'); } }
  return { code, name: str(data.name, 'Name'), type: oneOf(data.type, Object.values(SiteType), 'site type'), address: str(data.address, 'Address'), phone: phone(data.phone), hours: optional(data.hours, 'Hours'), licenceNo: optional(data.licenceNo, 'Licence number', 80), mapsUrl };
}

@Controller('sites')
export class SitesController {
  @Get() list(@CurrentUser() _me: Me) { return prisma.branch.findMany({ orderBy: [{ type: 'asc' }, { name: 'asc' }, { address: 'asc' }] }); }

  @Post() async create(@CurrentUser() me: Me, @Body() input: unknown) {
    need(me, 'site.manage'); const data = readSite(input);
    return transaction(async tx => {
      if (await tx.branch.findUnique({ where: { code: data.code } })) throw new ConflictException('Another site already uses this short code.');
      const site = await tx.branch.create({ data });
      await audit(tx, me, 'BRANCH_CREATED', 'BRANCH', site.id, `Created site ${site.name} (${site.code})`, { siteId: site.id, details: data });
      return site;
    });
  }

  @Patch(':id') async update(@CurrentUser() me: Me, @Param('id') id: string, @Body() input: unknown) {
    need(me, 'site.manage'); const data = readSite(input), isActive = body(input).isActive !== false;
    return transaction(async tx => {
      const before = await tx.branch.findUnique({ where: { id }, include: { _count: { select: { assignments: true, movements: true, tills: true } } } });
      if (!before) throw new NotFoundException('Site not found.');
      const used = before._count.assignments + before._count.movements + before._count.tills;
      if (data.type !== before.type && used) throw new ConflictException('This site already has people, stock or tills, so its type cannot change. Add a new site instead.');
      if (!isActive && before.isActive && await tx.stockBalance.count({ where: { siteId: id, onHand: { gt: 0 } } })) throw new ConflictException('Move or write off this site’s stock before closing it.');
      const other = await tx.branch.findUnique({ where: { code: data.code } });
      if (other && other.id !== id) throw new ConflictException('Another site already uses this short code.');
      const { _count, ...previous } = before;
      const site = await tx.branch.update({ where: { id }, data: { ...data, isActive } });
      await audit(tx, me, 'BRANCH_UPDATED', 'BRANCH', id, `Updated site ${site.name} (${site.code})`, { siteId: id, details: { before: previous, after: data } });
      return site;
    });
  }
}
