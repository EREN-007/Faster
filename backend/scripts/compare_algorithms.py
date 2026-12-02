#!/usr/bin/env python3
"""Compare Dijkstra et A* (et, en option, OSRM) sur des trajets aléatoires.

Étape 2 du plan de travail : « Implémente Dijkstra et A* sur ce graphe et
compare-les à OSRM. »

    python scripts/compare_algorithms.py --pairs 200
    python scripts/compare_algorithms.py --osrm http://localhost:5000
"""

from __future__ import annotations

import argparse
import random
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import settings  # noqa: E402
from app.routing.demo_graph import build_demo_graph  # noqa: E402
from app.routing.engine import LatLon, OSRMEngine, RoutingError  # noqa: E402
from app.routing.graph import RoadGraph  # noqa: E402
from app.routing.shortest_path import astar, dijkstra  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pairs", type=int, default=100)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--graph", default=str(settings.graph_path))
    ap.add_argument("--osrm", help="URL d'un serveur OSRM à comparer")
    args = ap.parse_args()

    path = Path(args.graph)
    g = RoadGraph.load(path) if path.exists() else build_demo_graph()
    print(f"Graphe : {g.name} — {g.node_count} nœuds, {len(g.edges)} tronçons")
    g.adjacency("car")
    rnd = random.Random(args.seed)
    la0, lo0, la1, lo1 = g.bbox()

    rows = []
    osrm = OSRMEngine(args.osrm) if args.osrm else None
    for _ in range(args.pairs):
        a, _ = g.nearest_node(rnd.uniform(la0, la1), rnd.uniform(lo0, lo1))
        b, _ = g.nearest_node(rnd.uniform(la0, la1), rnd.uniform(lo0, lo1))
        t = time.perf_counter()
        d = dijkstra(g, a, b)
        td = time.perf_counter() - t
        t = time.perf_counter()
        s = astar(g, a, b)
        ta = time.perf_counter() - t
        assert abs(d.cost - s.cost) < 1e-6, "A* et Dijkstra doivent donner le même coût"
        row = {"dij_ms": td * 1000, "astar_ms": ta * 1000, "dij_nodes": d.settled, "astar_nodes": s.settled, "cost": d.cost}
        if osrm:
            try:
                leg = osrm.route(LatLon(g.lat[a], g.lon[a]), LatLon(g.lat[b], g.lon[b]))
                row["osrm_s"] = leg.duration
            except RoutingError as exc:
                print("OSRM :", exc)
                osrm = None
        rows.append(row)

    def med(k):
        return statistics.median(r[k] for r in rows)

    print(f"\n{args.pairs} trajets aléatoires (médianes)")
    print(f"  Dijkstra : {med('dij_ms'):7.2f} ms, {med('dij_nodes'):7.0f} nœuds explorés")
    print(f"  A*       : {med('astar_ms'):7.2f} ms, {med('astar_nodes'):7.0f} nœuds explorés")
    print(f"  A* explore {100 * (1 - med('astar_nodes') / med('dij_nodes')):.0f} % de nœuds en moins, résultat identique")
    if rows and "osrm_s" in rows[0]:
        diffs = [100 * (r["cost"] - r["osrm_s"]) / r["osrm_s"] for r in rows if r.get("osrm_s")]
        print(f"  Écart médian avec OSRM : {statistics.median(diffs):+.1f} % sur la durée")


if __name__ == "__main__":
    main()
