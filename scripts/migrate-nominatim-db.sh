#!/usr/bin/env bash
# Copies the database of the PostgreSQL built into the nominatim container (volume nominatim-data)
# to the database that compose.yaml now uses. The old volume is kept.
# Usage: bash scripts/migrate-nominatim-db.sh [old-volume]
set -euo pipefail
cd "$(dirname "$0")/.."

project=$(docker compose config | sed -n 's/^name: //p')
volume="${1:-${project}_nominatim-data}"
docker volume inspect "$volume" >/dev/null

configuration=$(docker compose config --environment)
host=$(sed -n 's/^NOMINATIM_DB_HOST=//p' <<< "$configuration")
if [[ "${host:-nominatim-db}" == nominatim-db ]]; then
  docker compose up -d --build --wait nominatim-db
fi

# Two PostgreSQL servers on one data directory would corrupt it.
docker compose stop -t 120 nominatim
if [[ -n "$(docker ps -q --filter "volume=$volume")" ]]; then
  echo "Volume $volume is still used by a running container" >&2; exit 1
fi

docker compose run --rm --no-deps -T -v "$volume:/var/lib/postgresql/16/main" \
  --entrypoint bash nominatim -s <<'CONTAINER'
set -euo pipefail
# PG* variables point to the new database; the old one is local, over its socket.
old() { sudo -u postgres env -u PGPASSWORD PGHOST=/var/run/postgresql PGPORT=5432 PGUSER=postgres "$@"; }
sql() { psql -X -At -v ON_ERROR_STOP=1 "$@" </dev/null; }

if [[ -n "$(sql -d postgres -c "SELECT 1 FROM pg_database WHERE datname = 'nominatim'")" ]]; then
  echo 'The new server already has a nominatim database: nothing copied' >&2; exit 1
fi
if [[ ! -f /var/lib/postgresql/16/main/import-finished ]]; then
  echo 'The old volume holds no finished import' >&2; exit 1
fi

pg_ctlcluster 16 main start -o '-c shared_buffers=256MB'
trap 'pg_ctlcluster 16 main stop -m fast' EXIT
install -d -o postgres /tmp/dump
echo 'Dumping the old database'
old pg_dump -d nominatim -Fd -j 4 -Z 1 -f /tmp/dump/nominatim </dev/null

echo 'Restoring into the new server'
if [[ -z "$(sql -d postgres -c "SELECT 1 FROM pg_roles WHERE rolname = 'www-data'")" ]]; then
  sql -d postgres -c 'CREATE ROLE "www-data" LOGIN'
fi
# Restored under another name, so that an interrupted copy is never taken for a complete one.
sql -d postgres -c 'DROP DATABASE IF EXISTS nominatim_restore'
sql -d postgres -c 'CREATE DATABASE nominatim_restore TEMPLATE template0'
pg_restore -d nominatim_restore --no-owner --exit-on-error -j 4 /tmp/dump/nominatim </dev/null
sql -d nominatim_restore -c 'ANALYZE'
sql -d postgres -c 'ALTER DATABASE nominatim_restore RENAME TO nominatim'
CONTAINER

echo "Done. Start the stack with: bash scripts/start-stack.sh"
echo "Volume $volume is kept. Remove it once the new database is checked."
