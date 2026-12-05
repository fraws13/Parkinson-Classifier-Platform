#!/bin/bash
# Standby replica: base backup from primary, then start Postgres in hot standby.
set -euo pipefail

PGDATA="${PGDATA:-/var/lib/postgresql/data}"
PRIMARY_HOST="${PRIMARY_HOST:-postgres}"
REPLICATOR_USER="${REPLICATOR_USER:-replicator}"

if [ ! -s "${PGDATA}/PG_VERSION" ]; then
  echo "Waiting for primary ${PRIMARY_HOST}..."
  until pg_isready -h "${PRIMARY_HOST}" -U "${POSTGRES_USER}"; do
    sleep 2
  done

  echo "Taking base backup from primary (streaming replication)..."
  rm -rf "${PGDATA:?}"/*
  export PGPASSWORD="${POSTGRES_REPLICATION_PASSWORD}"
  pg_basebackup \
    -h "${PRIMARY_HOST}" \
    -p 5432 \
    -U "${REPLICATOR_USER}" \
    -D "${PGDATA}" \
    -Fp -Xs -P -R
  unset PGPASSWORD
  chown -R postgres:postgres "${PGDATA}" || true
  echo "Replica data directory ready."
fi

exec docker-entrypoint.sh postgres -c hot_standby=on