#!/usr/bin/env python3
"""Télécharge le réseau routier du Grand Moncton (OpenStreetMap) et construit le graphe.

Étape 1 du plan de travail : « Écris le script Python qui télécharge la carte du
Nouveau-Brunswick, extrait Moncton et construit le graphe routier. »

Utilisation (depuis le dossier ``backend``) ::

    pip install -r requirements-osm.txt
    python scripts/build_moncton_graph.py                 # Moncton + Dieppe + Riverview
    python scripts/build_moncton_graph.py --network all   # inclut pistes cyclables / trottoirs
    python scripts/build_moncton_graph.py --bbox 46.00 -64.95 46.17 -64.60

Le fichier produit (``data/moncton.graph.json``) est chargé automatiquement par l'API.
Les données viennent de l'API Overpass d'OpenStreetMap (© contributeurs OSM, ODbL).
"""

from __future__ import annotations

import argparse
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.routing.graph import Edge, RoadGraph  # noqa: E402

PLACES = [
    "Moncton, New Brunswick, Canada",
    "Dieppe, New Brunswick, Canada",
    "Riverview, New Brunswick, Canada",
]


def parse_maxspeed(value) -> float | None:
    if value is None:
        return None
    if isinstance(value, list):
        speeds = [s for s in (parse_maxspeed(v) for v in value) if s]
        return min(speeds) if speeds else None
    m = re.search(r"(\d+(?:\.\d+)?)", str(value))
    if not m:
        return None
    v = float(m.group(1))
    return v * 1.609 if "mph" in str(value) else v


def first(value, default=""):
    if isinstance(value, list):
        return value[0] if value else default
    return default if value is None else value


def largest_strong_component(ox, G):
    try:
        return ox.truncate.largest_component(G, strongly=True)  # osmnx ≥ 2
    except AttributeError:
        return ox.utils_graph.get_largest_component(G, strongly=True)  # osmnx 1.x


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--network", default="drive", choices=["drive", "drive_service", "all"])
    ap.add_argument("--bbox", nargs=4, type=float, metavar=("SUD", "OUEST", "NORD", "EST"))
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "data" / "moncton.graph.json"))
    args = ap.parse_args()

    try:
        import osmnx as ox
    except ImportError:
        sys.exit("osmnx manquant : pip install -r requirements-osm.txt")

    ox.settings.useful_tags_way = list(
        set(ox.settings.useful_tags_way) | {"maxspeed", "oneway", "name", "highway"}
    )
    ox.settings.useful_tags_node = list(set(ox.settings.useful_tags_node) | {"highway"})

    t0 = time.time()
    if args.bbox:
        s, w, n, e = args.bbox
        print(f"Téléchargement OSM pour la zone {s},{w} → {n},{e} …")
        try:
            G = ox.graph_from_bbox(bbox=(w, s, e, n), network_type=args.network, simplify=True)
        except TypeError:  # osmnx 1.x
            G = ox.graph_from_bbox(n, s, e, w, network_type=args.network, simplify=True)
    else:
        print("Téléchargement OSM : " + " ; ".join(PLACES))
        G = ox.graph_from_place(PLACES, network_type=args.network, simplify=True)
    print(f"  {G.number_of_nodes()} nœuds, {G.number_of_edges()} arêtes ({time.time() - t0:.1f} s)")

    G = largest_strong_component(ox, G)
    print(f"  composante fortement connexe : {G.number_of_nodes()} nœuds")

    ids = {osm_id: i for i, osm_id in enumerate(G.nodes)}
    lat = [float(G.nodes[n]["y"]) for n in G.nodes]
    lon = [float(G.nodes[n]["x"]) for n in G.nodes]
    signals = {ids[n] for n, d in G.nodes(data=True) if first(d.get("highway")) == "traffic_signals"}

    edges: list[Edge] = []
    seen: set[tuple[int, int, int]] = set()
    for u, v, k, d in G.edges(keys=True, data=True):
        if u == v:
            continue
        oneway = bool(d.get("oneway", False))
        a, b = ids[u], ids[v]
        if not oneway:
            # OSMnx stocke les deux sens d'une rue à double sens : on n'en garde qu'un.
            key = (min(a, b), max(a, b), k)
            if key in seen:
                continue
            seen.add(key)
        geom = d.get("geometry")
        coords = [(float(y), float(x)) for x, y in geom.coords] if geom is not None else None
        if coords is not None and not oneway and (abs(coords[0][0] - lat[a]) > 1e-6 or abs(coords[0][1] - lon[a]) > 1e-6):
            coords.reverse()
        name = d.get("name")
        edges.append(
            Edge(
                u=a,
                v=b,
                length=float(d.get("length", 0.0)),
                highway=str(first(d.get("highway"), "residential")),
                maxspeed=parse_maxspeed(d.get("maxspeed")),
                name=" / ".join(name) if isinstance(name, list) else (name or ""),
                oneway=oneway,
                geometry=coords,
            )
        )

    graph = RoadGraph(lat, lon, edges, signals, name="Grand Moncton (OpenStreetMap)")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    graph.save(out)
    print(f"Graphe enregistré : {out} — {graph.node_count} nœuds, {len(edges)} tronçons, {len(signals)} feux")
    print(f"Taille : {out.stat().st_size / 1e6:.1f} Mo — durée totale {time.time() - t0:.1f} s")


if __name__ == "__main__":
    main()
