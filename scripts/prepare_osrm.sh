#!/usr/bin/env bash
# Télécharge la carte du Nouveau-Brunswick (Geofabrik) et prépare les données OSRM.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p osrm
cd osrm
IMG=ghcr.io/project-osrm/osrm-backend:v5.27.1
[ -f new-brunswick-latest.osm.pbf ] || curl -fL -o new-brunswick-latest.osm.pbf \
  https://download.geofabrik.de/north-america/canada/new-brunswick-latest.osm.pbf
docker run --rm -t -v "$PWD:/data" $IMG osrm-extract -p /opt/car.lua /data/new-brunswick-latest.osm.pbf
docker run --rm -t -v "$PWD:/data" $IMG osrm-contract /data/new-brunswick-latest.osrm
echo "Prêt. Lancez : ROUTING_ENGINE=osrm docker compose --profile osrm up --build"
