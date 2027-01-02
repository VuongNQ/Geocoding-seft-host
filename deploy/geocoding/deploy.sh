#!/usr/bin/env bash
# Deploys the geocoding API on this server. Guide: ../README.md
set -euo pipefail
cd "$(dirname "$0")"

usage() {
  cat <<'TEXT'
Usage: bash deploy.sh <command>
  build    build the images (Internet)
  check    test the database, the sources and the access to Nominatim; changes no data
  init     check the database and the sources, then import them (Internet). Safe to run again
  start    start the API, or apply a new .env or image
  update   build, then start (Internet)
  status   containers, then every part of /api/health
  logs     follow the logs of the API
  stop     stop the containers; the databases stay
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

check() { docker compose run --rm check "$@"; }
# Also tells what is not ready, which the healthcheck of the container does not cover.
status() {
  docker compose ps -a
  docker compose exec -T api node -e '
    fetch("http://127.0.0.1:3000/api/health").then(async (r) => {
      const h = await r.json();
      const parts = { nominatim: h.ready ? "ready" : "unavailable" };
      for (const k of ["database", "administrative", "vnPolygon", "geonames", "whosonfirst", "cache"])
        parts[k] = h[k]?.status ?? "unknown";
      console.log(parts);
      const ok = ["ready", "disabled", "off"];
      process.exit(Object.entries(parts).every(([k, v]) => k === "cache" || ok.includes(v)) ? 0 : 1);
    }).catch((e) => { console.error(e.message); process.exit(1); });' ||
    { echo 'Not everything is ready: see deploy/README.md' >&2; return 1; }
}
start() { docker compose up -d --wait api && status; }

case "$command" in
  build) docker compose --profile init build ;;
  check) check database sources nominatim ;;
  init)
    check database sources
    docker compose run --rm init-data
    # The API only opens the sources when it starts.
    if [[ -n "$(docker compose ps -q api)" ]]; then docker compose restart api; fi
    echo 'Data ready. Next: bash deploy.sh start'
    ;;
  start) start ;;
  update) docker compose --profile init build && start ;;
  status) status ;;
  logs) docker compose logs -f --tail 200 api ;;
  stop) docker compose --profile init stop ;;
esac
