import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const defaultUrl = 'postgresql://user:pass@localhost:5432/parkinson';

export function createDb(url = process.env.DATABASE_URL || defaultUrl) {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}