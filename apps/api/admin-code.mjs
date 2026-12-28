import { PrismaService } from './dist/database/prisma.service.js';
import { issueCode } from './dist/modules/auth/local-access.js';

if (!process.env.DATABASE_URL && process.env.VERCEL_TOKEN) {
  const headers = { Authorization: 'Bearer ' + process.env.VERCEL_TOKEN };
  const base = 'https://api.vercel.com';
  const project = await fetch(base + '/v9/projects/alem-do-sisu-api', { headers }).then((r) =>
    r.json(),
  );
  const variable = project.env?.find(
    (item) => item.key === 'DATABASE_URL_UNPOOLED' && item.target.includes('production'),
  );
  if (!variable) throw new Error('Verifique sua autorização na Vercel.');
  const result = await fetch(base + '/v1/projects/alem-do-sisu-api/env/' + variable.id, {
    headers,
  }).then((r) => r.json());
  process.env.DATABASE_URL = result.value;
}
const db = new PrismaService();
try {
  console.log(await issueCode(db, process.argv[2] ?? 'owner'));
} finally {
  await db.$disconnect();
}
