import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';

/** Opens a client for a normal Prisma URL, including its optional ?schema= part. */
export function createPrisma(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get('schema') || 'public';
  url.searchParams.delete('schema');
  url.searchParams.set('options', `-c search_path=${schema}`);
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }, { schema }) });
}

if (!process.env.DATABASE_URL) {
  try { process.loadEnvFile(); } catch { /* reported below */ }
}
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in apps/api/.env.');

export const prisma = createPrisma(process.env.DATABASE_URL);
export type Tx = Prisma.TransactionClient;
export const transaction = <T>(work: (tx: Tx) => Promise<T>) => prisma.$transaction(work, { maxWait: 10_000, timeout: 20_000 });
