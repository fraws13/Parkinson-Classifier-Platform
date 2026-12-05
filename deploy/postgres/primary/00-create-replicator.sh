#!/bin/bash
# Runs only on first init of the primary data directory.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'replicator') THEN
      CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '${POSTGRES_REPLICATION_PASSWORD}';
    END IF;
  END
  \$\$;
EOSQL

# Allow replication connections from the Docker network.
if ! grep -q "replication replicator" "${PGDATA}/pg_hba.conf"; then
  echo "host replication replicator 0.0.0.0/0 scram-sha-256" >> "${PGDATA}/pg_hba.conf"
  echo "host replication replicator ::0/0 scram-sha-256" >> "${PGDATA}/pg_hba.conf"
fi