// Creates the first Super User. Run it after `npm run build` and the database migrations.
const { prisma } = require('../dist/common/prisma.js');
const { hashPassword } = require('../dist/auth/passwords.js');
(async () => {
  const name = (process.env.ADMIN_NAME || '').trim(), email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase(), password = process.env.ADMIN_PASSWORD || '';
  if (!name || name.length > 300 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 15 || password.length > 128) throw new Error('Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD (15–128 characters).');
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(820261209)::text`; // two runs at once cannot both succeed
    if (await tx.user.count()) throw new Error('Initial setup is only available when there are no users.');
    await tx.user.create({ data: { name, email, passwordHash: hashPassword(password), assignments: { create: { roleId: 'super_user' } } } });
  });
  console.log('Super User created. Sign in and add everyone else under People.');
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
