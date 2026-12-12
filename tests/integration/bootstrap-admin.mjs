import bcrypt from 'bcryptjs';
import { createDb } from './src/db/prisma.js';

const { project, marker, password } = globalThis.integrationFixture ?? {};
const url = new URL(process.env.DATABASE_URL);
if (!/^parkinson-it-[a-f0-9]{24}$/.test(project) ||
    !/^[a-f0-9]{64}$/.test(marker) || !/^[a-f0-9]{48}$/.test(password) ||
    url.protocol !== 'postgresql:' || url.hostname !== 'postgres' || url.port !== '5432' ||
    url.pathname !== '/it_' + project.slice(-24) || url.search || url.hash) {
  throw new Error('Synthetic database configuration required');
}

const db = createDb();
try {
  await db.$transaction(async tx => {
    const claimed = await tx.$queryRaw`
      UPDATE integration_fixture.run SET used = true
      WHERE project = ${project} AND marker = ${marker} AND NOT used
        AND current_database() = ${'it_' + project.slice(-24)} AND NOT pg_is_in_recovery()
      RETURNING project
    `;
    if (claimed.length !== 1 || await tx.user.count() || await tx.patient.count() ||
        await tx.retrainingJob.count()) {
      throw new Error('Synthetic database scope or initial contents could not be verified');
    }
    await tx.user.create({ data: {
      email: 'integration-admin@example.invalid', username: 'integration-admin',
      name: 'Synthetic Integration Administrator', role: 'ADMIN', adminSlot: 1,
      passwordHash: await bcrypt.hash(password, 12),
    } });
  });
  console.log('Synthetic administrator fixture created');
} catch {
  console.error('Synthetic administrator bootstrap failed');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
