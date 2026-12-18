"""Run a local CSV through the demo API using the Python standard library."""

import argparse
import csv
import json
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


FIELDS = [
    "id", "status", "reason", "mode", "coordinate_kind", "match_level",
    "lat", "lon", "candidate_count", "routing_eligible", "geonames_status", "geonames_total",
    "geonames_ids", "geonames_term", "geonames_parent_fallback", "geonames_snapshot",
]


def geocode(endpoint, address):
    request = Request(
        endpoint.rstrip("/") + "/api/geocode",
        data=json.dumps({"address": address}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=30) as response:
            result = json.load(response)
    except HTTPError as error:
        return {"status": "error", "reason": f"http_{error.code}"}
    except (URLError, TimeoutError, ValueError):
        return {"status": "error", "reason": "api_unavailable"}

    observation = result.get("geonames", {})
    suggestion = result["suggested"] or {}
    return {
        "status": result["status"],
        "reason": result["reason"],
        "geonames_status": observation.get("status"),
        "geonames_total": observation.get("total"),
        "geonames_ids": "|".join(str(c["id"]) for c in observation.get("candidates", [])),
        "geonames_term": spreadsheet_text(observation.get("term", "")),
        "geonames_parent_fallback": str(observation["parentFallback"]).lower() if "parentFallback" in observation else "",
        "geonames_snapshot": (observation.get("snapshot") or {}).get("sha256"),
        "mode": result["mode"],
        "coordinate_kind": result["coordinateKind"],
        "match_level": suggestion.get("matchLevel"),
        "lat": suggestion.get("lat"),
        "lon": suggestion.get("lon"),
        "candidate_count": len(result["candidates"]),
        "routing_eligible": str(result["routingEligible"]).lower(),
    }


def spreadsheet_text(value):
    if value.lstrip().startswith(("=", "+", "-", "@")) or value.startswith(("\t", "\r", "\n")):
        return "'" + value
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:3000")
    options = parser.parse_args()
    errors = 0

    with options.input.open(encoding="utf-8-sig", newline="") as source:
        rows = csv.DictReader(source)
        if not {"id", "address"}.issubset(rows.fieldnames or []):
            parser.error("CSV must contain id and address columns")
        with options.output.open("x", encoding="utf-8-sig", newline="") as destination:
            writer = csv.DictWriter(destination, fieldnames=FIELDS)
            writer.writeheader()
            for row in rows:
                code = spreadsheet_text(row.get("id") or "")
                address = (row.get("address") or "").strip()
                if not code or not address:
                    result = {"status": "error", "reason": "missing_id_or_address"}
                else:
                    result = geocode(options.url, address)
                writer.writerow({"id": code, **result})
                errors += result["status"] == "error"

    if errors:
        print(f"Finished with {errors} failed row(s). Inspect the output CSV.", file=sys.stderr)
    return int(errors > 0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, csv.Error) as error:
        sys.exit(str(error))
