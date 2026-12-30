#!/usr/bin/env bash
# Copies the databases of nominatim-db and geodata-db from their former volumes (PostgreSQL 16) to
# the volumes of the major version that compose.yaml now uses. The former volumes are kept.
# Can be run again after an interruption.
# Usage: bash scripts/upgrade-postgres.sh
set -euo pipefail
cd "$(dirname "$0")/.."

major=$(sed -n 's/^ARG PG_MAJOR=//p' Dockerfile.db)
project=$(docker compose config | sed -n 's/^name: //p')
old="$project-postgres-upgrade"
dump="${project}_postgres-upgrade"
image="$project-postgres-upgrade"

services=()
for service in nominatim-db geodata-db; do
  if docker volume inspect "${project}_$service" >/dev/null 2>&1; then services+=("$service"); fi
done
if ((${#services[@]} == 0)); then echo "No former volume in project $project: nothing to do"; exit; fi

cleanup() {
  docker rm -f "$old" >/dev/null 2>&1 || true
  docker volume rm "$dump" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker build -q -f Dockerfile.db --build-arg "PG_MAJOR=$major" -t "$image:$major" .
docker compose stop -t 120 demo nominatim nominatim-db geodata-db

upgrade() {
  local service="$1" volume="${project}_$1" from user new databases name found
  # Two servers on one data directory would corrupt it.
  if [[ -n "$(docker ps -q --filter "volume=$volume")" ]]; then
    echo "Volume $volume is still used by a running container" >&2; return 1
  fi
  from=$(docker run --rm -v "$volume:/old:ro" "$image:$major" sh -c 'cat /old/PG_VERSION 2>/dev/null || true')
  if [[ -z "$from" ]]; then echo "$service: the former volume holds no database"; return; fi

  docker compose up -d --build --no-deps --wait "$service"
  new=$(docker compose ps -q "$service")
  user=$(docker exec "$new" printenv POSTGRES_USER)
  # The client of the new version, on the network of one of the servers: the PostgreSQL image
  # trusts connections from 127.0.0.1.
  client() {
    local server="$1"; shift
    docker run --rm --network "container:$server" -v "$dump:/dump" \
      -e PGHOST=127.0.0.1 -e "PGUSER=$user" -e PGDATABASE=postgres "$image:$major" "$@"
  }
  sql() { client "$1" psql -X -At -v ON_ERROR_STOP=1 "${@:2}"; }

  if [[ "$(sql "$new" -c 'SHOW server_version_num')" != "$major"???? ]]; then
    echo "$service does not run PostgreSQL $major: check its image in .env" >&2; return 1
  fi

  docker build -q -f Dockerfile.db --build-arg "PG_MAJOR=$from" -t "$image:$from" .
  docker run -d --name "$old" --stop-timeout 120 --shm-size 1g \
    -v "$volume:/var/lib/postgresql/data" -e PGDATA=/var/lib/postgresql/data "$image:$from" >/dev/null
  for ((attempt = 1; ; attempt++)); do
    docker exec "$old" pg_isready -q -h 127.0.0.1 && break
    if ((attempt == 60)); then docker logs --tail 20 "$old" >&2; return 1; fi
    sleep 2
  done

  # Nominatim grants read access to this role.
  if [[ -n "$(sql "$old" -c "SELECT 1 FROM pg_roles WHERE rolname = 'www-data'")" &&
    -z "$(sql "$new" -c "SELECT 1 FROM pg_roles WHERE rolname = 'www-data'")" ]]; then
    sql "$new" -c 'CREATE ROLE "www-data" LOGIN'
  fi

  databases=$(sql "$old" -c "SELECT datname FROM pg_database
    WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY pg_database_size(oid)")
  while IFS= read -r name <&3; do
    if [[ -z "$name" ]]; then continue; fi
    found=$(sql "$new" -c "SELECT coalesce(shobj_description(oid, 'pg_database'), 'other')
      FROM pg_database WHERE datname = '$name'")
    if [[ "$found" == 'Copied by upgrade-postgres.sh' ]]; then
      echo "$service: $name is already copied"; continue
    fi
    # The container creates an empty geodata by itself. Anything more is not ours to replace.
    if [[ -n "$found" && "$(sql "$new" -d "$name" -c "SELECT count(*) FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'")" != 0 ]]; then
      echo "$service: the new server already has data in $name, nothing copied." >&2
      echo "If it was only imported again by starting too early, drop it and run this again." >&2
      return 1
    fi
    echo "$service: copying $name from PostgreSQL $from to $major"
    client "$old" sh -c 'rm -rf /dump/* && pg_dump -d "$1" -Fd -j 4 -Z 1 -f /dump/db' sh "$name"
    # Restored under another name, so that an interrupted copy is never taken for a complete one.
    sql "$new" -c 'DROP DATABASE IF EXISTS upgrade_restore'
    sql "$new" -c 'CREATE DATABASE upgrade_restore TEMPLATE template0'
    client "$new" pg_restore -d upgrade_restore --no-owner --exit-on-error -j 4 /dump/db
    sql "$new" -d upgrade_restore -c 'ANALYZE'
    sql "$new" -c "COMMENT ON DATABASE upgrade_restore IS 'Copied by upgrade-postgres.sh'"
    if [[ -n "$found" ]]; then sql "$new" -c "DROP DATABASE \"$name\""; fi
    sql "$new" -c "ALTER DATABASE upgrade_restore RENAME TO \"$name\""
  done 3<<< "$databases"

  docker stop "$old" >/dev/null
  docker rm "$old" >/dev/null
}

for service in "${services[@]}"; do upgrade "$service"; done

echo "Done. Start the stack with: bash scripts/start-stack.sh"
echo "Former volumes are kept: ${services[*]/#/${project}_}. Remove them once the stack is checked."
