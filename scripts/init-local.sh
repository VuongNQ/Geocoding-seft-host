#!/usr/bin/env bash
# First installation on a developer machine: everything in containers, databases included.
# For a server, see deploy/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  echo 'Keeping the existing .env'
else
  # A volume only takes its password when it is created: a new one would not open it.
  project=$(NOMINATIM_DB_PASSWORD=x docker compose config | sed -n 's/^name: //p')
  if [[ -n "$(docker volume ls -q --filter "name=^${project}_(nominatim|geodata)-")" ]]; then
    echo "No .env, but $project already has database volumes: restore the .env that holds their password" >&2
    exit 1
  fi
  password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
  (
    umask 077
    sed -e "s/^NOMINATIM_DB_PASSWORD=.*/NOMINATIM_DB_PASSWORD=$password/" \
      -e 's/^ADMIN_RESOLVER_MODE=.*/ADMIN_RESOLVER_MODE=apply/' .env.example > .env
  )
  echo 'Created .env with a random database password'
fi
bash scripts/start-stack.sh
echo 'The first import of OSM takes a long time: docker compose logs -f nominatim'
echo 'Ready when http://127.0.0.1:3000/api/health (or your DEMO_PORT) answers "ready":true'
