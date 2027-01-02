#!/usr/bin/env bash
# Deploys Nominatim on this server. Guide: ../README.md
set -euo pipefail
cd "$(dirname "$0")"

usage() {
  cat <<'TEXT'
Usage: bash deploy.sh <command>
  build    build the images (Internet)
  check    test the database, its permissions and the OSM source; changes no data
  init     check, then import OSM (Internet, long). Safe to run again
  start    start the API, or apply a new .env or image
  update   build, then start (Internet)
  status   containers and answer of the API
  logs     follow the logs of the API
  stop     stop the containers; the database stays
TEXT
}

command="${1:-}"
case "$command" in
  build | check | init | start | update | status | logs | stop) ;;
  *) usage; exit 2 ;;
esac
if [[ ! -f .env ]]; then
  echo 'No .env yet: cp .env.example .env, chmod 600 .env, then fill it in' >&2; exit 1
fi
mkdir -p data

# check and import use the image of nominatim. No --profile here: it would replace the
# COMPOSE_PROFILES of .env, and with it the local database.
build() { docker compose build; }
check() { docker compose run --rm check; }
start() { docker compose up -d --wait nominatim && docker compose ps; }

case "$command" in
  build) build ;;
  check) check ;;
  init)
    check
    # Detached: the import goes on if this terminal is closed.
    docker compose up -d import
    echo 'Importing. Ctrl+C only leaves the logs; run init again to follow or resume.'
    docker compose logs -f --since 1m import || true
    container=$(docker compose ps -aq import)
    code=$(docker wait "$container")
    if [[ "$code" != 0 ]]; then echo "Import failed (exit $code): docker compose logs import" >&2; exit 1; fi
    echo 'Import finished. Next: bash deploy.sh start'
    ;;
  start) start ;;
  update) build && start ;;
  status)
    docker compose ps -a
    docker compose exec -T nominatim curl -fsS http://localhost:8080/status; echo
    ;;
  logs) docker compose logs -f --tail 200 nominatim ;;
  stop) docker compose --profile '*' stop ;;
esac
