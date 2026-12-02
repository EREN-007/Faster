"""Plus courts chemins : Dijkstra et A* (A étoile).

Le poids minimisé est le temps de parcours (secondes). A* utilise une heuristique
admissible : la distance à vol d'oiseau divisée par la vitesse maximale du réseau,
ce qui garantit le même résultat que Dijkstra en explorant beaucoup moins de nœuds.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass

from .geo import haversine_m
from .graph import Arc, RoadGraph

INF = math.inf


@dataclass
class PathResult:
    cost: float                 # secondes
    length: float               # mètres
    nodes: list[int]
    arcs: list[Arc]
    settled: int                # nombre de nœuds explorés (pour comparer les algorithmes)

    @property
    def found(self) -> bool:
        return self.cost < INF


def _reconstruct(src: int, dst: int, parent: dict[int, tuple[int, Arc]]) -> tuple[list[int], list[Arc]]:
    nodes = [dst]
    arcs: list[Arc] = []
    cur = dst
    while cur != src:
        prev, arc = parent[cur]
        arcs.append(arc)
        nodes.append(prev)
        cur = prev
    nodes.reverse()
    arcs.reverse()
    return nodes, arcs


def dijkstra(graph: RoadGraph, src: int, dst: int, profile: str = "car") -> PathResult:
    """Dijkstra classique point à point (arrêt dès que la destination est fixée)."""
    adj = graph.adjacency(profile)
    dist: dict[int, float] = {src: 0.0}
    parent: dict[int, tuple[int, Arc]] = {}
    done: set[int] = set()
    heap = [(0.0, src)]
    while heap:
        d, u = heapq.heappop(heap)
        if u in done:
            continue
        done.add(u)
        if u == dst:
            nodes, arcs = _reconstruct(src, dst, parent)
            return PathResult(d, sum(a.length for a in arcs), nodes, arcs, len(done))
        for a in adj[u]:
            nd = d + a.time
            if nd < dist.get(a.to, INF):
                dist[a.to] = nd
                parent[a.to] = (u, a)
                heapq.heappush(heap, (nd, a.to))
    return PathResult(INF, INF, [], [], len(done))


def astar(graph: RoadGraph, src: int, dst: int, profile: str = "car") -> PathResult:
    """A* : Dijkstra guidé par une borne inférieure du temps restant."""
    adj = graph.adjacency(profile)
    vmax = graph.max_speed_mps(profile)
    lat, lon = graph.lat, graph.lon
    tla, tlo = lat[dst], lon[dst]

    def h(n: int) -> float:
        return haversine_m(lat[n], lon[n], tla, tlo) / vmax

    g: dict[int, float] = {src: 0.0}
    parent: dict[int, tuple[int, Arc]] = {}
    done: set[int] = set()
    heap = [(h(src), 0.0, src)]
    while heap:
        _, d, u = heapq.heappop(heap)
        if u in done:
            continue
        done.add(u)
        if u == dst:
            nodes, arcs = _reconstruct(src, dst, parent)
            return PathResult(d, sum(a.length for a in arcs), nodes, arcs, len(done))
        for a in adj[u]:
            nd = d + a.time
            if nd < g.get(a.to, INF):
                g[a.to] = nd
                parent[a.to] = (u, a)
                heapq.heappush(heap, (nd + h(a.to), nd, a.to))
    return PathResult(INF, INF, [], [], len(done))


def dijkstra_one_to_many(
    graph: RoadGraph, src: int, targets: list[int], profile: str = "car"
) -> tuple[dict[int, float], dict[int, float]]:
    """Dijkstra depuis ``src`` qui s'arrête dès que toutes les cibles sont atteintes.

    Retourne (durées, distances) vers chaque cible. Une seule exécution par ligne de
    la matrice : N exécutions au lieu de N² requêtes point à point.
    """
    adj = graph.adjacency(profile)
    remaining = set(targets)
    dist: dict[int, float] = {src: 0.0}
    length: dict[int, float] = {src: 0.0}
    done: set[int] = set()
    heap = [(0.0, src)]
    out_t: dict[int, float] = {}
    out_l: dict[int, float] = {}
    while heap and remaining:
        d, u = heapq.heappop(heap)
        if u in done:
            continue
        done.add(u)
        if u in remaining:
            remaining.discard(u)
            out_t[u] = d
            out_l[u] = length[u]
        lu = length[u]
        for a in adj[u]:
            nd = d + a.time
            if nd < dist.get(a.to, INF):
                dist[a.to] = nd
                length[a.to] = lu + a.length
                heapq.heappush(heap, (nd, a.to))
    for t in remaining:
        out_t[t] = INF
        out_l[t] = INF
    return out_t, out_l
