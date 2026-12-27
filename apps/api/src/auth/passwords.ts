import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';

const strong = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `scrypt-v2:${salt}:${scryptSync(password, salt, 64, strong).toString('hex')}`;
}
export function passwordMatches(password: string, hash: string) {
  const parts = hash.split(':'), modern = parts.length === 3 && parts[0] === 'scrypt-v2';
  const salt = modern ? parts[1] : parts[0], key = modern ? parts[2] : parts[1];
  if (!salt || !key || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(key) || (!modern && parts.length !== 2)) return false;
  return timingSafeEqual(modern ? scryptSync(password, salt, 64, strong) : scryptSync(password, salt, 64), Buffer.from(key, 'hex'));
}
export const dummyPasswordHash = hashPassword(randomBytes(32).toString('hex'));
