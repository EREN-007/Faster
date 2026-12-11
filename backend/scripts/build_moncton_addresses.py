#!/usr/bin/env python3
"""Télécharge les adresses civiques du Grand Moncton (OpenStreetMap, API Overpass).

Produit ``data/moncton.addresses.json.gz`` : une liste ``[numéro, rue, ville, lat, lon]``
utilisée par le géocodeur local pour placer chaque adresse à sa vraie position.

    python scripts/build_moncton_addresses.py
"""

from __future__ import annotations

import argparse
import gzip
import json
import sys
import time
from pathlib import Path

import httpx

OVERPASS = "https://overpass-api.de/api/interpreter"
BBOX = (46.03, -64.93, 46.16, -64.62)  # sud, ouest, nord, est


def query(bbox: tuple[float, float, float, float]) -> str:
    b = ",".join(str(v) for v in bbox)
    return f"""
[out:json][timeout:300];
(
  node["addr:housenumber"]["addr:street"]({b});
  way["addr:housenumber"]["addr:street"]({b});
  relation["addr:housenumber"]["addr:street"]({b});
);
out center tags;
"""


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "data" / "moncton.addresses.json.gz"))
    args = ap.parse_args()

    t0 = time.time()
    print("Téléchargement des adresses OSM du Grand Moncton…")
    r = httpx.post(OVERPASS, data={"data": query(BBOX)}, timeout=400,
                   headers={"User-Agent": "faster-livraison/0.2 (prototype)"})
    r.raise_for_status()
    elements = r.json().get("elements", [])

    rows, seen = [], set()
    for el in elements:
        tags = el.get("tags", {})
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        num = (tags.get("addr:housenumber") or "").strip()
        street = (tags.get("addr:street") or "").strip()
        city = (tags.get("addr:city") or "").strip()
        if not (lat and lon and num and street):
            continue
        key = (num.lower(), street.lower(), city.lower())
        if key in seen:
            continue
        seen.add(key)
        rows.append([num, street, city, round(float(lat), 6), round(float(lon), 6)])

    if not rows:
        sys.exit("Aucune adresse reçue")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(out, "wt", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, separators=(",", ":"))
    streets = len({r[1] for r in rows})
    print(f"{len(rows)} adresses sur {streets} rues → {out} ({out.stat().st_size / 1e6:.1f} Mo, {time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
