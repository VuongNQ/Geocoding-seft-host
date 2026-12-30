#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Compose performs its own .env parsing, including exported variable overrides.
configuration=$(docker compose config --environment)
config_value() {
  local key="$1" fallback="$2" line
  while IFS= read -r line; do
    if [[ "$line" == "$key="* ]]; then printf '%s' "${line#*=}"; return; fi
  done <<< "$configuration"
  printf '%s' "$fallback"
}
provider=$(config_value GEOCODER_MODE nominatim)
case "$provider" in nominatim|off|fixture) ;; *) echo 'Invalid GEOCODER_MODE' >&2; exit 1;; esac
services=(demo)
database=$(config_value NOMINATIM_DB_HOST '')
database=${database:-nominatim-db}
geodata=$(config_value GEODATA_DB_HOST '')
geodata=${geodata:-$database}
password=$(config_value NOMINATIM_DB_PASSWORD '')
# Former name, still accepted.
password=${password:-$(config_value NOMINATIM_PASSWORD '')}
# The geodata sources need their database in every mode.
if [[ "$geodata" == nominatim-db || ( "$provider" == nominatim && "$database" == nominatim-db ) ]]; then
  services+=(nominatim-db)
fi
if [[ "$geodata" == geodata-db ]]; then services+=(geodata-db); fi
if [[ -z "$password" && ( "$provider" == nominatim || "$geodata" == nominatim-db ) ]]; then
  echo 'Set NOMINATIM_DB_PASSWORD in .env' >&2; exit 1
fi
if [[ -z "$password" && -z "$(config_value GEODATA_DB_PASSWORD '')" ]]; then
  echo 'Set GEODATA_DB_PASSWORD in .env' >&2; exit 1
fi
# Without this, a new major version of PostgreSQL would start empty and import everything again.
major=$(sed -n 's/^ARG PG_MAJOR=//p' Dockerfile.db)
project=$(docker compose config | sed -n 's/^name: //p')
for service in "${services[@]}"; do
  if [[ "$service" == *-db ]] && docker volume inspect "${project}_$service" >/dev/null 2>&1 &&
    ! docker volume inspect "${project}_$service-$major" >/dev/null 2>&1; then
    echo "$service still has its data in the former volume: run bash scripts/upgrade-postgres.sh" >&2
    exit 1
  fi
done
if [[ "$provider" != nominatim ]]; then
  docker compose stop nominatim
elif [[ "$database" == nominatim-db ]]; then
  services+=(nominatim)
else
  # Another database server: do not start the bundled nominatim-db.
  docker compose up -d --no-deps nominatim
fi
# Also remove containers of services that are no longer in compose.yaml.
docker compose up -d --build --remove-orphans "${services[@]}"
