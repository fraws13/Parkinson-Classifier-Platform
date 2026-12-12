import { createDb } from './src/db/prisma.js';

const db = createDb();
try {
  const [result] = await db.$queryRaw`
    SELECT session_user::text AS login, current_user::text AS effective,
           current_setting('is_superuser') = 'on' AS superuser,
           r.rolcreatedb AS create_db, r.rolcreaterole AS create_role,
           r.rolreplication AS replication, r.rolbypassrls AS bypass_rls,
           has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
           has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
           (SELECT pg_get_userbyid(datdba)::text FROM pg_database WHERE datname = current_database()) AS database_owner,
           ARRAY(SELECT rolname::text FROM pg_roles p WHERE
             (p.rolsuper OR p.rolcreatedb OR p.rolcreaterole OR p.rolreplication OR p.rolbypassrls
              OR p.oid = (SELECT datdba FROM pg_database WHERE datname = current_database())
              OR p.oid = (SELECT nspowner FROM pg_namespace WHERE nspname = 'public')
              OR p.rolname IN ('pg_read_all_data', 'pg_write_all_data', 'pg_read_server_files',
                               'pg_write_server_files', 'pg_execute_server_program',
                               'pg_signal_backend', 'pg_maintain'))
             AND pg_has_role(session_user, p.oid, 'SET') ORDER BY rolname) AS assumable_privileged,
           ARRAY(SELECT rolname::text FROM pg_roles p WHERE
             p.rolname IN ('pg_read_all_data', 'pg_write_all_data', 'pg_read_server_files',
                          'pg_write_server_files', 'pg_execute_server_program',
                          'pg_signal_backend', 'pg_maintain')
             AND pg_has_role(current_user, p.oid, 'USAGE') ORDER BY rolname) AS inherited_privileged
    FROM pg_roles r WHERE r.rolname = current_user
  `;
  console.log(JSON.stringify(result));
} finally {
  await db.$disconnect();
}
