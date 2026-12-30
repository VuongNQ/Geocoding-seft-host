#!/usr/bin/env bash
# Entrypoint of the nominatim container. Replaces /app/start.sh of the image, which always runs
# its own PostgreSQL. The database is reached through PGHOST, PGPORT, PGUSER and PGPASSWORD.
set -euo pipefail

log() { echo "nominatim-start: $*"; }
id nominatim >/dev/null 2>&1 || useradd -m nominatim
as_nominatim() {
  setpriv --reuid nominatim --regid nominatim --init-groups env HOME=/home/nominatim "$@"
}
sql() { psql -X -At -v ON_ERROR_STOP=1 "$@"; }

# Fills in the project .env (replication URL, import style). Does not start anything.
/app/config.sh
chown -R nominatim:nominatim "$PROJECT_DIR"
cd "$PROJECT_DIR"

log "waiting for PostgreSQL at $PGHOST:$PGPORT"
for ((attempt = 1; ; attempt++)); do
  pg_isready -q -d postgres && break
  if ((attempt == 60)); then log 'PostgreSQL does not answer' >&2; exit 1; fi
  sleep 2
done

import_database() {
  local osm_file="$PROJECT_DIR/data.osm.pbf" threads="${THREADS:-$(nproc)}"
  # Nominatim grants read access to this role and refuses to import without it.
  if [[ -z "$(sql -d postgres -c "SELECT 1 FROM pg_roles WHERE rolname = 'www-data'")" ]]; then
    sql -d postgres -c 'CREATE ROLE "www-data" LOGIN'
  fi
  log "downloading $PBF_URL"
  as_nominatim curl -L -A "${USER_AGENT:-nominatim}" --fail-with-body -C - -o "$osm_file" "$PBF_URL"
  as_nominatim nominatim import --osm-file "$osm_file" --threads "$threads"
  # The import can leave a few parent places unindexed.
  as_nominatim nominatim index --threads "$threads"
  as_nominatim nominatim admin --check-database
  if [[ -n "${REPLICATION_URL:-}" ]]; then as_nominatim nominatim replication --init; fi
  sql -d nominatim -c 'ANALYZE'
  rm -f "$osm_file"
}

# Never drops a database: it may be on a shared server.
if [[ -z "$(sql -d postgres -c "SELECT 1 FROM pg_database WHERE datname = 'nominatim'")" ]]; then
  log 'no nominatim database yet: importing'
  import_database
else
  # Nominatim writes this property at the very end of an import.
  finished=''
  if [[ -n "$(sql -d nominatim -c "SELECT to_regclass('public.nominatim_properties')")" ]]; then
    finished=$(sql -d nominatim -c \
      "SELECT 1 FROM nominatim_properties WHERE property = 'database_version'")
  fi
  if [[ -z "$finished" ]]; then
    log 'the nominatim database exists but its import did not finish.' >&2
    log 'Check that it holds nothing you need, drop it, then start again.' >&2
    exit 1
  fi
fi

as_nominatim nominatim refresh --website --functions

update_mode="${UPDATE_MODE:-none}"
if [[ -n "${REPLICATION_URL:-}" && "$update_mode" != none ]]; then
  case "$update_mode" in
    continuous) replication=() ;;
    once) replication=(--once) ;;
    catch-up) replication=(--catch-up) ;;
    *) log "invalid UPDATE_MODE: $update_mode" >&2; exit 1 ;;
  esac
  as_nominatim nominatim replication --init
  log "replication: $update_mode"
  as_nominatim nominatim replication "${replication[@]}" &
fi

log 'ready to accept requests'
export PYTHONUNBUFFERED=1
exec setpriv --reuid nominatim --regid nominatim --init-groups env HOME=/home/nominatim \
  gunicorn --bind :8080 --workers "${GUNICORN_WORKERS:-$(nproc)}" \
  --worker-class uvicorn.workers.UvicornWorker \
  'nominatim_api.server.falcon.server:run_wsgi()'
