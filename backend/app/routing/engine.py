"""Moteurs de routage interchangeables.

* ``InternalEngine`` : notre propre graphe + Dijkstra/A* (Python). Idéal pour
  apprendre, prototyper et fonctionner sans dépendance externe.
* ``OSRMEngine`` : délègue à un serveur OSRM (Contraction Hierarchies, en C++),
  recommandé en production. Voir ``docker-compose.yml``.

Les deux exposent la même interface : ``table`` (matrice de durées) et ``route``
(géométrie + manœuvres d'un trajet).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Protocol

import httpx

from .geo import haversine_m
from .graph import DEFAULT_SPEEDS_KMH, FALLBACK_SPEED_KMH, RoadGraph
from .instructions import Segment, Step, build_steps
from .shortest_path import astar, dijkstra_one_to_many

ACCESS_SPEED_MPS = 20 / 3.6  # vitesse pour rejoindre le réseau depuis l'adresse exacte


@dataclass
class LatLon:
    lat: float
    lon: float


@dataclass
class Leg:
    duration: float                 # secondes (avec facteur de conditions)
    distance: float                 # mètres
    geometry: list[list[float]]     # [[lon, lat], ...] (ordre GeoJSON)
    steps: list[Step] = field(default_factory=list)


class RoutingError(RuntimeError):
    pass


class RoutingEngine(Protocol):
    name: str

    def table(self, points: list[LatLon], profile: str) -> tuple[list[list[float]], list[list[float]]]: ...

    def route(self, a: LatLon, b: LatLon, profile: str) -> Leg: ...


class InternalEngine:
    name = "interne (Dijkstra/A*)"

    def __init__(self, graph: RoadGraph, max_snap_m: float = 3000.0) -> None:
        self.graph = graph
        self.max_snap_m = max_snap_m

    def snap(self, p: LatLon, profile: str) -> tuple[int, float]:
        node, d = self.graph.nearest_node(p.lat, p.lon, profile)
        if d > self.max_snap_m:
            raise RoutingError(
                f"Adresse hors de la zone couverte ({p.lat:.5f}, {p.lon:.5f}) : "
                f"{d / 1000:.1f} km du réseau routier"
            )
        return node, d

    def table(self, points: list[LatLon], profile: str = "car"):
        snapped = [self.snap(p, profile) for p in points]
        nodes = [s[0] for s in snapped]
        access = [s[1] / ACCESS_SPEED_MPS for s in snapped]
        n = len(points)
        T = [[0.0] * n for _ in range(n)]
        D = [[0.0] * n for _ in range(n)]
        unique = list(dict.fromkeys(nodes))
        for i in range(n):
            times, dists = dijkstra_one_to_many(self.graph, nodes[i], unique, profile)
            for j in range(n):
                if i == j:
                    continue
                t = times[nodes[j]]
                if math.isinf(t):
                    raise RoutingError(f"Aucun chemin entre le point {i} et le point {j}")
                T[i][j] = t + access[i] + access[j]
                D[i][j] = dists[nodes[j]] + snapped[i][1] + snapped[j][1]
        return T, D

    def route(self, a: LatLon, b: LatLon, profile: str = "car") -> Leg:
        g = self.graph
        (na, da), (nb, db) = self.snap(a, profile), self.snap(b, profile)
        res = astar(g, na, nb, profile)
        if not res.found:
            raise RoutingError("Aucun chemin trouvé")
        segments: list[Segment] = []
        coords: list[tuple[float, float]] = [(a.lat, a.lon)]
        first_name = g.edges[res.arcs[0].edge].name if res.arcs else ""
        last_name = g.edges[res.arcs[-1].edge].name if res.arcs else ""
        if da > 1:
            segments.append(
                Segment([(a.lat, a.lon), (g.lat[na], g.lon[na])], first_name, da, da / ACCESS_SPEED_MPS)
            )
        for arc in res.arcs:
            e = g.edges[arc.edge]
            pts = e.coords(g.lat, g.lon, arc.forward)
            limit = e.maxspeed or DEFAULT_SPEEDS_KMH.get(e.highway, FALLBACK_SPEED_KMH)
            segments.append(Segment(pts, e.name, arc.length, arc.time, round(limit)))
            coords.extend(pts[1:] if coords and _same(coords[-1], pts[0]) else pts)
        if not res.arcs:
            coords.append((g.lat[na], g.lon[na]))
        if db > 1:
            segments.append(
                Segment([(g.lat[nb], g.lon[nb]), (b.lat, b.lon)], last_name, db, db / ACCESS_SPEED_MPS)
            )
        coords.append((b.lat, b.lon))
        duration = res.cost + (da + db) / ACCESS_SPEED_MPS
        distance = res.length + da + db
        return Leg(duration, distance, [[lo, la] for la, lo in coords], build_steps(segments))


def _same(p: tuple[float, float], q: tuple[float, float]) -> bool:
    return abs(p[0] - q[0]) < 1e-9 and abs(p[1] - q[1]) < 1e-9


class OSRMEngine:
    """Client HTTP pour OSRM (``osrm-routed``)."""

    name = "OSRM"
    PROFILE_MAP = {"car": "driving", "van": "driving", "bike": "cycling", "foot": "walking"}

    def __init__(self, base_url: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.client = httpx.Client(timeout=timeout)

    def _coords(self, pts: list[LatLon]) -> str:
        return ";".join(f"{p.lon:.6f},{p.lat:.6f}" for p in pts)

    def _get(self, url: str, params: dict) -> dict:
        try:
            r = self.client.get(url, params=params)
            r.raise_for_status()
        except httpx.HTTPError as exc:
            raise RoutingError(f"OSRM indisponible : {exc}") from exc
        data = r.json()
        if data.get("code") != "Ok":
            raise RoutingError(f"OSRM : {data.get('message', data.get('code'))}")
        return data

    def table(self, points: list[LatLon], profile: str = "car"):
        profile = profile.split("@")[0]  # OSRM ne gère pas notre profil horaire
        prof = self.PROFILE_MAP.get(profile, "driving")
        data = self._get(
            f"{self.base_url}/table/v1/{prof}/{self._coords(points)}",
            {"annotations": "duration,distance"},
        )
        T = [[float(x) if x is not None else math.inf for x in row] for row in data["durations"]]
        D = [[float(x) if x is not None else math.inf for x in row] for row in data["distances"]]
        if profile == "van":
            T = [[x / 0.92 for x in row] for row in T]
        return T, D

    def route(self, a: LatLon, b: LatLon, profile: str = "car") -> Leg:
        profile = profile.split("@")[0]
        prof = self.PROFILE_MAP.get(profile, "driving")
        data = self._get(
            f"{self.base_url}/route/v1/{prof}/{self._coords([a, b])}",
            {"overview": "full", "geometries": "geojson", "steps": "true"},
        )
        r = data["routes"][0]
        steps: list[Step] = []
        from .instructions import _text  # réutilise les textes FR/EN

        for leg in r["legs"]:
            for s in leg["steps"]:
                m = s["maneuver"]
                kind = {"depart": "depart", "arrive": "arrive"}.get(m["type"], "turn")
                modifier = m.get("modifier", "straight")
                fr, en = _text(kind, modifier if modifier in _VALID_MODIFIERS else "straight", s.get("name", ""))
                steps.append(Step(kind, modifier, s.get("name", ""), s["distance"], s["duration"],
                                  m["location"], m.get("bearing_after", 0), fr, en))
        factor = 1 / 0.92 if profile == "van" else 1.0
        return Leg(r["duration"] * factor, r["distance"], r["geometry"]["coordinates"], steps)


_VALID_MODIFIERS = {
    "straight", "slight right", "right", "sharp right", "slight left", "left", "sharp left", "uturn",
}


def straight_line_distance(a: LatLon, b: LatLon) -> float:
    return haversine_m(a.lat, a.lon, b.lat, b.lon)
