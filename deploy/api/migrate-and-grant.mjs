/**
 * Bootstrap one-shot: ensure least-privilege app role, apply Prisma migrations,
 * then GRANT DML on existing objects (covers volumes that skipped initdb.d).
 * Must run with DATABASE_URL of the PostgreSQL bootstrap/superuser role.
 */
import pg from 'pg';
import { spawnSync } from 'node:child_process';

const APP_DB_USER = process.env.APP_DB_USER || 'parkinson_app';
const APP_DB_PASSWORD = process.env.APP_DB_PASSWORD;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('DATABASE_URL (bootstrap) is required');
  process.exit(1);
}
if (!APP_DB_PASSWORD || APP_DB_PASSWORD.length < 8) {
  console.error('APP_DB_PASSWORD must be set (min 8 characters)');
  process.exit(1);
}
if (!/^[a-z][a-z0-9_]*$/.test(APP_DB_USER)) {
  console.error('APP_DB_USER must match /^[a-z][a-z0-9_]*$/');
  process.exit(1);
}

const url = new URL(DATABASE_URL);
const database = decodeURIComponent(url.pathname.replace(/^\//, '') || 'parkinson');

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();

try {
  await client.query('BEGIN');
  const exists = await client.query('SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1', [APP_DB_USER]);
  const passwordLiteral = client.escapeLiteral(APP_DB_PASSWORD);
  const roleSql = exists.rowCount === 0
    ? `CREATE ROLE ${quoteIdent(APP_DB_USER)} WITH LOGIN PASSWORD ${passwordLiteral} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`
    : `ALTER ROLE ${quoteIdent(APP_DB_USER)} WITH LOGIN PASSWORD ${passwordLiteral} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
  await client.query(roleSql);
  await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(database)} TO ${quoteIdent(APP_DB_USER)}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${quoteIdent(APP_DB_USER)}`);
  await client.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${quoteIdent(APP_DB_USER)}`,
  );
  await client.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${quoteIdent(APP_DB_USER)}`,
  );
  await client.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${quoteIdent(APP_DB_USER)}`,
  );
  await client.query('COMMIT');
  console.log(`Application role ready: ${APP_DB_USER}`);
} catch (error) {
  try { await client.query('ROLLBACK'); } catch { /* ignore */ }
  await client.end();
  console.error('Failed to ensure application role:', error.message);
  process.exit(1);
}

const migrate = spawnSync('npx', ['prisma', 'migrate', 'deploy'], {
  stdio: 'inherit',
  env: process.env,
});
if (migrate.status !== 0) {
  await client.end();
  process.exit(migrate.status ?? 1);
}

try {
  await client.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${quoteIdent(APP_DB_USER)}`,
  );
  await client.query(
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${quoteIdent(APP_DB_USER)}`,
  );
  await client.query(
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${quoteIdent(APP_DB_USER)}`,
  );
  console.log(`DML grants applied on public schema for ${APP_DB_USER}`);
} catch (error) {
  console.error('Failed to GRANT privileges after migrate:', error.message);
  process.exit(1);
} finally {
  await client.end();
}

function quoteIdent(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}
