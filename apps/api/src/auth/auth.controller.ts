import { BadRequestException, Body, ConflictException, Controller, Get, HttpException, Patch, Post, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { AllowPasswordChange, audit, CurrentUser, hashToken, loadSession, Me, Public, publicMe } from '../common/access';
import { transaction } from '../common/prisma';
import { body, email, newPassword, str } from '../common/validate';
import { dummyPasswordHash, hashPassword, passwordMatches } from './passwords';

const sessionLength = 8 * 3600_000, throttleWindow = 15 * 60_000;

@Controller('auth')
export class AuthController {
  @Public() @Post('login') async login(@Body() input: unknown) {
    const data = body(input), userEmail = email(data.email), key = hashToken(userEmail), now = Date.now(), token = randomBytes(32).toString('hex');
    const result = await transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
      const attempts = await tx.loginThrottle.findUnique({ where: { key } });
      const counting = !!attempts && attempts.expiresAt.getTime() > now;
      if (counting && attempts!.failures >= 5) return 'limited';
      const user = await tx.user.findUnique({ where: { email: userEmail } });
      const supplied = typeof data.password === 'string' && data.password.length <= 128 ? data.password : '';
      const matches = passwordMatches(supplied, user?.passwordHash || dummyPasswordHash);
      if (!user || !user.isActive || !matches || !supplied) {
        const fresh = { failures: 1, expiresAt: new Date(now + throttleWindow) };
        await tx.loginThrottle.upsert({ where: { key }, create: { key, ...fresh }, update: counting ? { failures: { increment: 1 } } : fresh });
        return 'invalid';
      }
      const [locked] = await tx.$queryRaw<{ isActive: boolean; passwordHash: string }[]>`SELECT "isActive", "passwordHash" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
      if (!locked?.isActive || locked.passwordHash !== user.passwordHash) return 'invalid';
      const weak = supplied.length < 15 && !user.mustChangePassword, oldHash = !user.passwordHash.startsWith('scrypt-v2:');
      if (weak || oldHash) await tx.user.update({ where: { id: user.id }, data: { ...(weak ? { mustChangePassword: true } : {}), ...(oldHash ? { passwordHash: hashPassword(supplied) } : {}) } });
      await tx.loginThrottle.deleteMany({ where: { key } });
      await tx.session.create({ data: { tokenHash: hashToken(token), userId: user.id, expiresAt: new Date(now + sessionLength) } });
      await audit(tx, user, 'LOGIN', 'USER', user.id, 'Signed in');
      return 'ok';
    });
    if (result === 'limited') throw new HttpException('Too many sign-in attempts. Try again later.', 429);
    if (result === 'invalid') throw new UnauthorizedException('Invalid email or password.');
    return { token, user: publicMe(await loadSession(`Bearer ${token}`)) };
  }

  @AllowPasswordChange() @Get('me') me(@CurrentUser() me: Me) { return publicMe(me); }

  @AllowPasswordChange() @Post('logout') async logout(@CurrentUser() me: Me) {
    await transaction(async tx => { await tx.session.deleteMany({ where: { tokenHash: me.tokenHash } }); await tx.user.update({ where: { id: me.id }, data: { onDutySiteId: null } }); await audit(tx, me, 'LOGOUT', 'USER', me.id, 'Signed out'); });
    return { ok: true };
  }

  @Patch('profile') async updateProfile(@CurrentUser() me: Me, @Body() input: unknown) {
    const name = str(body(input).name, 'Name');
    await transaction(async tx => { await tx.user.update({ where: { id: me.id }, data: { name } }); await audit(tx, me, 'PROFILE_UPDATED', 'USER', me.id, `Updated profile name to ${name}`, { details: { before: me.name, after: name } }); });
    return publicMe({ ...me, name });
  }

  @AllowPasswordChange() @Post('password') async changePassword(@CurrentUser() me: Me, @Body() input: unknown) {
    const data = body(input);
    if (typeof data.currentPassword !== 'string' || !passwordMatches(data.currentPassword, me.passwordHash)) throw new BadRequestException('Current password is incorrect.');
    const next = newPassword(data.newPassword), token = randomBytes(32).toString('hex');
    if (passwordMatches(next, me.passwordHash)) throw new BadRequestException('Choose a different password.');
    await transaction(async tx => {
      const changed = await tx.user.updateMany({ where: { id: me.id, passwordHash: me.passwordHash }, data: { passwordHash: hashPassword(next), mustChangePassword: false } });
      if (!changed.count) throw new ConflictException('Your password was changed in another session. Please sign in again.');
      await tx.session.deleteMany({ where: { userId: me.id } });
      await tx.session.create({ data: { tokenHash: hashToken(token), userId: me.id, expiresAt: new Date(Date.now() + sessionLength) } });
      await audit(tx, me, 'PASSWORD_CHANGED', 'USER', me.id, 'Changed account password');
    });
    return { token };
  }

  @Post('logout-others') async logoutOthers(@CurrentUser() me: Me) {
    await transaction(async tx => { const { count } = await tx.session.deleteMany({ where: { userId: me.id, tokenHash: { not: me.tokenHash } } }); await audit(tx, me, 'SESSIONS_REVOKED', 'USER', me.id, 'Signed out other sessions', { details: { count } }); });
    return { ok: true };
  }
}
