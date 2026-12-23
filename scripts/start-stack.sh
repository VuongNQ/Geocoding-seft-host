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
if [[ "$provider" == nominatim && -z "$(config_value NOMINATIM_PASSWORD '')" ]]; then
  echo 'Set NOMINATIM_PASSWORD in .env' >&2; exit 1
fi
services=(demo)
if [[ "$provider" == nominatim ]]; then
  services+=(nominatim)
else
  docker compose stop nominatim
fi
docker compose up -d --build "${services[@]}"
