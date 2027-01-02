#!/usr/bin/env bash
# Entrypoint of the nominatim container. Replaces /app/start.sh of the image, which always runs
# its own PostgreSQL. The database is reached through PGHOST, PGPORT, PGUSER and PGPASSWORD.
#   check   only report whether an import could work: nothing is kept in the database
#   import  import if it has not been done yet, then exit
#   serve   run the API on an imported database: no import, no download
#   all     import if needed, then serve (default)
set -euo pipefail
command="${1:-all}"
case "$command" in check | import | serve | all) ;; *)
  echo "usage: nominatim-start.sh [check|import|serve|all]" >&2; exit 2 ;;
esac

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
  pg_isready -q && break
  if ((attempt == ${DB_WAIT_ATTEMPTS:-60})); then
    log "PostgreSQL does not answer at $PGHOST:$PGPORT: check the address and the network access" >&2
    exit 1
  fi
  sleep 2
done

# The database Nominatim itself is configured to use (NOMINATIM_DATABASE_DSN, default nominatim).
db_name=$(as_nominatim python3 -c '
from nominatim_db.config import Configuration
print(Configuration(".").get_database_params().get("dbname") or "")')
if [[ ! "$db_name" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
  log "invalid database name: '$db_name'" >&2; exit 1
fi

# Sets osm_file to the PBF: downloaded, or the file PBF_URL names (relative to /app, where
# ./data is mounted).
fetch_pbf() {
  local status=0
  case "$PBF_URL" in
    http://?* | https://?*)
      osm_file="$PROJECT_DIR/data.osm.pbf"
      log "downloading $PBF_URL"
      as_nominatim curl -L -A "${USER_AGENT:-nominatim}" --connect-timeout 30 --fail-with-body \
        -C - -o "$osm_file" "$PBF_URL" || status=$?
      if ((status != 0)); then log "PBF_URL: download failed (curl exit $status)" >&2; exit 1; fi
      ;;
    *://*) log 'PBF_URL must be an http(s) URL or a file path' >&2; exit 1 ;;
    *)
      osm_file="$PBF_URL"
      if [[ "$osm_file" != /* ]]; then osm_file="${APP_DIR:-/app}/${osm_file#./}"; fi
      if ! as_nominatim test -f "$osm_file" || ! as_nominatim test -r "$osm_file"; then
        log "PBF_URL: cannot read $osm_file" >&2
        exit 1
      fi
      log "using $osm_file"
      ;;
  esac
}

# Connects to the database itself: the user may have no access to any other one.
database_exists() {
  local error
  if error=$(LC_ALL=C sql -d "$db_name" -c 'SELECT 1' 2>&1 >/dev/null); then return 0; fi
  if [[ "$error" == *"database \"$db_name\" does not exist"* ]]; then return 1; fi
  log "cannot connect to database $db_name as $PGUSER: $error" >&2
  case "$error" in
    *'no encryption'* | *'SSL off'*) log 'the server requires TLS: set NOMINATIM_DB_SSLMODE=require' >&2 ;;
  esac
  exit 1
}
has_table() { [[ -n "$(sql -d "$db_name" -c "SELECT to_regclass('public.$1')")" ]]; }
# Nominatim writes this property at the very end of an import.
import_finished() {
  has_table nominatim_properties && [[ -n "$(sql -d "$db_name" -c \
    "SELECT 1 FROM nominatim_properties WHERE property = 'database_version'")" ]]
}
# Relations of extensions, such as spatial_ref_sys, do not count.
is_empty() {
  [[ "$(sql -d "$db_name" -c "SELECT count(*) FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
        AND d.objid = c.oid AND d.deptype = 'e')")" == 0 ]]
}

# Only one container may import: the lock lasts as long as this connection, so it is released
# when the container is killed.
lock_import() {
  local got waiting=''
  coproc LOCK {
    exec psql -X -q -At -d "dbname=$db_name keepalives_idle=60 keepalives_interval=10" 2>/dev/null
  }
  lock_pid=$LOCK_PID
  exec {lock_in}>&"${LOCK[1]}" {lock_out}<&"${LOCK[0]}"
  # Unknown before PostgreSQL 14, where the error is harmless.
  echo 'SET idle_session_timeout = 0;' >&"$lock_in"
  echo 'SELECT pg_backend_pid();' >&"$lock_in"
  if ! read -r lock_backend <&"$lock_out"; then log 'cannot open the import lock' >&2; exit 1; fi
  while true; do
    echo "SELECT pg_try_advisory_lock(hashtext('nominatim-start'), hashtext('$db_name'));" >&"$lock_in"
    if ! read -r got <&"$lock_out"; then log 'lost the connection of the import lock' >&2; exit 1; fi
    if [[ "$got" == t ]]; then return; fi
    if [[ -z "$waiting" ]]; then log "another container is importing $db_name: waiting"; waiting=1; fi
    sleep 10
  done
}
unlock_import() {
  kill "$lock_pid" 2>/dev/null || true
  wait "$lock_pid" 2>/dev/null || true
  exec {lock_in}>&- {lock_out}<&-
}

# This table marks a database that was empty when this script began to import into it. Without
# it, the content of an unfinished database is not ours to remove.
marker=nominatim_start_import

# Removes what an interrupted import left in the schema public. The database itself, its
# extensions and the marker stay.
clear_data() {
  # The server may still run a query of the container that was killed.
  sql -d "$db_name" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity
    WHERE datname = current_database() AND usename = current_user
      AND pid NOT IN (pg_backend_pid(), $lock_backend)" >/dev/null
  # One transaction per object: all of them in one would need too many locks.
  sql -q -d "$db_name" -v "marker=$marker" >/dev/null <<'SQL'
SET client_min_messages = warning;
SELECT format('DROP %s IF EXISTS public.%I CASCADE', CASE c.relkind WHEN 'v' THEN 'VIEW'
    WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END, c.relname)
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND c.relname <> :'marker'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') \gexec
SELECT format('DROP SEQUENCE IF EXISTS public.%I CASCADE', c.relname)
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') \gexec
SELECT format('DROP ROUTINE IF EXISTS %s CASCADE', p.oid::regprocedure)
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e') \gexec
SELECT format('DROP TYPE IF EXISTS public.%I CASCADE', t.typname)
  FROM pg_type t LEFT JOIN pg_class c ON c.oid = t.typrelid
  WHERE t.typnamespace = 'public'::regnamespace
    AND (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND c.relkind = 'c'))
    AND NOT EXISTS (SELECT 1 FROM pg_depend d
      WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e') \gexec
SQL
}

# Leaves the database without data, or refuses. Never drops the database.
check_database() {
  if is_empty; then log "database $db_name exists and is empty: importing into it"; return; fi
  if ! has_table "$marker"; then
    log "database $db_name is not empty and holds no import started by this script." >&2
    log 'Check that it holds nothing you need, empty it, then start again.' >&2
    exit 1
  fi
  log "the import into $db_name was interrupted: clearing its data to import again"
  clear_data
}

create_database() {
  local error
  log "no database $db_name yet: creating it"
  if error=$(sql -d postgres -c "CREATE DATABASE \"$db_name\"" 2>&1 >/dev/null); then return; fi
  # Another container may have just created it.
  if database_exists; then return; fi
  log "database $db_name does not exist and $PGUSER cannot create it: $error" >&2
  log 'Ask for an empty database, or check NOMINATIM_DB_NAME and NOMINATIM_DB_HOST.' >&2
  exit 1
}

# What nominatim import does after createdb, which --continue skips. postgis_raster only serves
# an optional raster file that this service does not use, so the import goes on without it.
extension_sql() {
  local extension missing
  for extension in hstore postgis; do
    missing=$(sql -d "$db_name" -c "SELECT 1 FROM pg_extension WHERE extname = '$extension'")
    if [[ -z "$missing" ]]; then echo "CREATE EXTENSION $extension;"; fi
  done
}

# Reports everything that is missing at once, before any download. Keeps nothing.
check_permissions() {
  local failed='' extensions error extension
  if [[ "$(sql -d "$db_name" -c "SELECT has_schema_privilege('public', 'CREATE')")" != t ]]; then
    log "MISSING: $PGUSER may not create tables in schema public of $db_name (make it the owner of the database)" >&2
    failed=1
  fi
  extensions=$(extension_sql)
  while IFS= read -r extension; do
    if [[ -z "$extension" ]]; then continue; fi
    if ! error=$(sql -d "$db_name" -c "BEGIN; $extension ROLLBACK;" 2>&1 >/dev/null); then
      log "MISSING: $extension $error" >&2
      failed=1
    fi
  done <<< "$extensions"
  if [[ -z "$failed" ]]; then log "database $db_name: permissions and extensions are sufficient"; return; fi
  log "$PGUSER cannot prepare $db_name. Either get the items above from the team that manages" >&2
  log 'the database, or use the local database container: see deploy/README.md.' >&2
  return 1
}

prepare_database() {
  local extensions
  extensions=$(extension_sql)
  if [[ -n "$extensions" ]]; then sql -q -d "$db_name" -c "$extensions"; fi
  sql -q -d "$db_name" -c 'CREATE EXTENSION IF NOT EXISTS postgis_raster' >/dev/null 2>&1 ||
    log 'postgis_raster is not available: continuing without it'
  sql -q -d "$db_name" -c "CREATE TABLE IF NOT EXISTS public.$marker ()"
}

check_source() {
  case "$PBF_URL" in
    http://?* | https://?*)
      if ! curl -sfIL -o /dev/null --connect-timeout 10 --max-time 30 "$PBF_URL"; then
        log 'MISSING: cannot reach PBF_URL: open the Internet access, or use a file in ./data' >&2
        return 1
      fi ;;
    *) (fetch_pbf) || return 1 ;;
  esac
  log 'PBF_URL: reachable'
}

import_database() {
  local osm_file threads="${THREADS:-$(nproc)}"
  check_database
  check_permissions || exit 1
  fetch_pbf
  prepare_database
  as_nominatim nominatim import --continue import-from-file --osm-file "$osm_file" \
    --threads "$threads"
  sql -d "$db_name" -c "DROP TABLE public.$marker"
  # The import can leave a few parent places unindexed.
  as_nominatim nominatim index --threads "$threads"
  as_nominatim nominatim admin --check-database
  if [[ -n "${REPLICATION_URL:-}" ]]; then as_nominatim nominatim replication --init; fi
  # Without a warning for each system table that only a superuser may analyze.
  sql -q -d "$db_name" -c 'SET client_min_messages = error' -c 'ANALYZE'
  # Only the download: a file given by PBF_URL is kept.
  rm -f "$PROJECT_DIR/data.osm.pbf"
}

# Nominatim grants read access to this role and refuses to import without it. Older databases
# have the role www-data; creating one takes more rights than a provisioned user has, so
# otherwise the user itself serves.
set_web_user() {
  if [[ -n "${NOMINATIM_DATABASE_WEBUSER:-}" ]]; then return; fi
  NOMINATIM_DATABASE_WEBUSER=$(sql -d "$db_name" -c "SELECT coalesce(
    (SELECT rolname FROM pg_roles WHERE rolname = 'www-data'), current_user)")
  export NOMINATIM_DATABASE_WEBUSER
}

if [[ "$command" == check ]]; then
  status=0
  if ! database_exists; then
    may_create=$(sql -d postgres -c "SELECT rolcreatedb OR rolsuper FROM pg_roles
      WHERE rolname = current_user" 2>/dev/null || true)
    if [[ "$may_create" == t ]]; then
      log "database $db_name does not exist yet: the import creates it"
    else
      log "MISSING: database $db_name does not exist and $PGUSER may not create it" >&2
      status=1
    fi
  elif import_finished; then
    log "database $db_name is already imported"
    exit 0
  elif ! is_empty && ! has_table "$marker"; then
    log "MISSING: database $db_name is not empty and holds no import started by this script" >&2
    status=1
  else
    check_permissions || status=1
  fi
  check_source || status=1
  exit "$status"
fi

if [[ "$command" == serve ]]; then
  if ! database_exists || ! import_finished; then
    log "database $db_name holds no finished import: run the import first" >&2; exit 1
  fi
else
  if ! database_exists; then create_database; fi
fi
set_web_user
if ! import_finished; then
  lock_import
  # Another container may have finished it in the meantime.
  if ! import_finished; then import_database; fi
  unlock_import
fi
if [[ "$command" == import ]]; then log 'import finished'; exit 0; fi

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
