#!/usr/bin/env bash
set -euo pipefail
mkdir -p data/tiles

TIPPECANOE_BIN="${TIPPECANOE_BIN:-tippecanoe}"
PMTILES_BIN="${PMTILES_BIN:-pmtiles}"

build_one () {
  local SCEN="$1"
  local IN="data/tiles/tmp/${SCEN}.geojson"
  local MB="data/tiles/${SCEN}.mbtiles"
  local PM="data/tiles/${SCEN}.pmtiles"

  if [ ! -f "$IN" ]; then
    echo ">> Skipping ${SCEN}: missing ${IN}"
    return
  fi

  "$TIPPECANOE_BIN" -o "$MB" --force --projection=EPSG:4326 --layer="plots" \
    --no-tile-compression --minimum-zoom=3 --maximum-zoom=12 "$IN"

  "$PMTILES_BIN" convert "$MB" "$PM"
  echo "Wrote $PM"
}

for s in current ssp126 ssp370 ssp585; do build_one "$s"; done
