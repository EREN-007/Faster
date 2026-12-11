"""Graphe routier pondéré : nœuds = intersections, arêtes = tronçons de rue.

Le poids d'une arête est le temps de parcours (secondes), calculé à partir de la
longueur, de la limite de vitesse (ou d'une vitesse par défaut selon le type de
route), du profil de véhicule et d'une pénalité aux feux de circulation.

Format du fichier JSON (produit par ``scripts/build_moncton_graph.py``) ::

    {
      "name": "Grand Moncton",
      "nodes": [[lat, lon], ...],
      "signals": [index_noeud, ...],            # feux de circulation
      "edges": [
        {"u": 0, "v": 1, "length": 125.3, "highway": "primary",
         "maxspeed": 60, "name": "Main Street", "oneway": false,
         "geometry": [[lat, lon], ...]}          # optionnel
      ]
    }
"""

from __future__ import annotations

import gzip
import json
import math
from dataclasses import dataclass, field
from pathlib import Path

from .geo import haversine_m

# Vitesses par défaut (km/h) quand OSM n'indique pas de limite (valeurs N.-B.).
DEFAULT_SPEEDS_KMH: dict[str, float] = {
    "motorway": 100,
    "motorway_link": 60,
    "trunk": 80,
    "trunk_link": 50,
    "primary": 60,
    "primary_link": 40,
    "secondary": 50,
    "secondary_link": 40,
    "tertiary": 50,
    "tertiary_link": 30,
    "unclassified": 40,
    "residential": 40,
    "living_street": 20,
    "service": 20,
}
FALLBACK_SPEED_KMH = 30.0
SIGNAL_PENALTY_S = 12.0  # attente moyenne à un feu
MAX_LIVE = 3  # réseaux « heure + circulation » gardés en mémoire

NON_DRIVABLE = {"footway", "cycleway", "path", "steps", "pedestrian", "track", "bridleway"}
NO_BIKE_OR_FOOT = {"motorway", "motorway_link", "trunk", "trunk_link"}


@dataclass(frozen=True)
class Profile:
    name: str
    speed_factor: float = 1.0          # multiplicateur appliqué aux vitesses routières
    fixed_speed_kmh: float | None = None  # vélo / à pied : vitesse constante
    respect_oneway: bool = True
    excluded: frozenset[str] = field(default_factory=frozenset)
    signal_penalty_s: float = SIGNAL_PENALTY_S


PROFILES: dict[str, Profile] = {
    "car": Profile("car", excluded=frozenset(NON_DRIVABLE)),
    "van": Profile("van", speed_factor=0.92, excluded=frozenset(NON_DRIVABLE)),
    "bike": Profile(
        "bike", fixed_speed_kmh=16, excluded=frozenset(NO_BIKE_OR_FOOT), signal_penalty_s=8
    ),
    "foot": Profile(
        "foot",
        fixed_speed_kmh=5,
        respect_oneway=False,
        excluded=frozenset(NO_BIKE_OR_FOOT),
        signal_penalty_s=20,
    ),
}


@dataclass(slots=True)
class Edge:
    u: int
    v: int
    length: float
    highway: str = "residential"
    maxspeed: float | None = None
    name: str = ""
    oneway: bool = False
    geometry: list[tuple[float, float]] | None = None

    def coords(self, lat: list[float], lon: list[float], forward: bool) -> list[tuple[float, float]]:
        pts = self.geometry or [(lat[self.u], lon[self.u]), (lat[self.v], lon[self.v])]
        return list(pts) if forward else list(reversed(pts))


@dataclass(slots=True)
class Arc:
    """Arc orienté de la liste d'adjacence d'un profil."""

    to: int
    time: float      # secondes
    length: float    # mètres
    edge: int        # index de l'arête d'origine
    forward: bool    # sens de parcours par rapport à la géométrie de l'arête


class RoadGraph:
    def __init__(
        self,
        lat: list[float],
        lon: list[float],
        edges: list[Edge],
        signals: set[int] | None = None,
        name: str = "graphe",
    ) -> None:
        self.name = name
        self.lat = lat
        self.lon = lon
        self.edges = edges
        self.signals = signals or set()
        self._adj: dict[str, list[list[Arc]]] = {}
        self._radj: dict[str, list[list[Arc]]] = {}
        self._index: dict[str, _GridIndex] = {}
        self._max_speed: dict[str, float] = {}
        self.traffic: dict[int, float] = {}
        self.traffic_version = 0

    # ------------------------------------------------------------------ I/O
    @classmethod
    def from_dict(cls, data: dict) -> "RoadGraph":
        nodes = data["nodes"]
        lat = [float(p[0]) for p in nodes]
        lon = [float(p[1]) for p in nodes]
        edges = []
        for e in data["edges"]:
            geom = e.get("geometry")
            edges.append(
                Edge(
                    u=int(e["u"]),
                    v=int(e["v"]),
                    length=float(e.get("length") or haversine_m(lat[e["u"]], lon[e["u"]], lat[e["v"]], lon[e["v"]])),
                    highway=e.get("highway") or "residential",
                    maxspeed=float(e["maxspeed"]) if e.get("maxspeed") else None,
                    name=e.get("name") or "",
                    oneway=bool(e.get("oneway", False)),
                    geometry=[(float(a), float(b)) for a, b in geom] if geom else None,
                )
            )
        return cls(lat, lon, edges, set(data.get("signals", [])), data.get("name", "graphe"))

    @classmethod
    def load(cls, path: str | Path) -> "RoadGraph":
        with _open(path, "rt") as fh:
            return cls.from_dict(json.load(fh))

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "nodes": [[a, b] for a, b in zip(self.lat, self.lon)],
            "signals": sorted(self.signals),
            "edges": [
                {
                    "u": e.u,
                    "v": e.v,
                    "length": round(e.length, 2),
                    "highway": e.highway,
                    "maxspeed": e.maxspeed,
                    "name": e.name,
                    "oneway": e.oneway,
                    **({"geometry": [list(p) for p in e.geometry]} if e.geometry else {}),
                }
                for e in self.edges
            ],
        }

    def save(self, path: str | Path) -> None:
        with _open(path, "wt") as fh:
            json.dump(self.to_dict(), fh, ensure_ascii=False, separators=(",", ":"))

    # ------------------------------------------------------------ profils
    @property
    def node_count(self) -> int:
        return len(self.lat)

    def speed_kmh(self, edge: Edge, profile: Profile) -> float:
        if profile.fixed_speed_kmh is not None:
            return profile.fixed_speed_kmh
        base = edge.maxspeed or DEFAULT_SPEEDS_KMH.get(edge.highway, FALLBACK_SPEED_KMH)
        return base * profile.speed_factor

    # -------------------------------------------------------- circulation
    def set_traffic(self, factors: dict[int, float]) -> None:
        """Facteurs de ralentissement par arête (≥ 1 : l'heuristique A* reste admissible)."""
        self.traffic = {i: max(1.0, f) for i, f in factors.items() if f > 1.0}
        self.traffic_version += 1
        # Les adjacences « avec circulation » sont reconstruites à la demande.
        for key in [k for k in self._adj if k != _split(k)[0]]:
            self._adj.pop(key, None)
            self._radj.pop(key, None)

    def adjacency(self, profile_key: str = "car") -> list[list[Arc]]:
        """``profile_key`` = ``"car"`` (temps à vide) ou ``"car@8"`` (circulation de 8 h)."""
        if profile_key not in self._adj:
            self._build(profile_key)
        return self._adj[profile_key]

    def reverse_adjacency(self, profile_key: str = "car") -> list[list[Arc]]:
        if profile_key not in self._radj:
            self._build(profile_key)
        return self._radj[profile_key]

    def max_speed_mps(self, profile_key: str = "car") -> float:
        name = _split(profile_key)[0]
        if name not in self._max_speed:
            self._build(name)
        return self._max_speed[name]

    def _build(self, profile_key: str) -> None:
        name, hour = _split(profile_key)
        profile = PROFILES[name]
        live = hour is not None
        n = self.node_count
        adj: list[list[Arc]] = [[] for _ in range(n)]
        radj: list[list[Arc]] = [[] for _ in range(n)]
        vmax = 0.0
        for i, e in enumerate(self.edges):
            if e.highway in profile.excluded:
                continue
            kmh = self.speed_kmh(e, profile)
            vmax = max(vmax, kmh)
            t = e.length / (kmh / 3.6)
            if live and profile.fixed_speed_kmh is None:
                t *= hour_factor(e.highway, hour) * self.traffic.get(i, 1.0)
            # Pénalité de feu appliquée en arrivant sur le nœud muni d'un feu.
            t_uv = t + (profile.signal_penalty_s if e.v in self.signals else 0.0)
            t_vu = t + (profile.signal_penalty_s if e.u in self.signals else 0.0)
            adj[e.u].append(Arc(e.v, t_uv, e.length, i, True))
            radj[e.v].append(Arc(e.u, t_uv, e.length, i, True))
            if not e.oneway or not profile.respect_oneway:
                adj[e.v].append(Arc(e.u, t_vu, e.length, i, False))
                radj[e.u].append(Arc(e.v, t_vu, e.length, i, False))
        self._adj[profile_key] = adj
        self._radj[profile_key] = radj
        if live:
            # Garde au plus MAX_LIVE réseaux « avec circulation » (un par heure et par véhicule) :
            # au-delà, on libère le plus ancien pour tenir dans 512 Mo de mémoire.
            live_keys = [k for k in self._adj if "@" in k]
            for old_key in live_keys[: max(0, len(live_keys) - MAX_LIVE)]:
                self._adj.pop(old_key, None)
                self._radj.pop(old_key, None)
        if not live:
            self._max_speed[name] = max(vmax, 1.0) / 3.6
            component = _largest_scc(adj)
            self._index[name] = _GridIndex(self.lat, self.lon, component)

    # ------------------------------------------------------- accrochage
    def nearest_node(self, lat: float, lon: float, profile_key: str = "car") -> tuple[int, float]:
        """Nœud routable le plus proche (dans la plus grande composante fortement connexe)."""
        name = _split(profile_key)[0]
        if name not in self._index:
            self._build(name)
        return self._index[name].nearest(lat, lon)

    def bbox(self) -> tuple[float, float, float, float]:
        return min(self.lat), min(self.lon), max(self.lat), max(self.lon)


def _open(path: str | Path, mode: str):
    """Ouvre un fichier JSON, compressé en gzip si son nom finit par .gz."""
    if str(path).endswith(".gz"):
        return gzip.open(path, mode, encoding="utf-8")
    return open(path, mode, encoding="utf-8")


def _split(profile_key: str) -> tuple[str, int | None]:
    name, _, hour = profile_key.partition("@")
    return name, (int(hour) % 24 if hour else None)


def profile_key(profile: str, hour: int | None) -> str:
    return profile if hour is None else f"{profile}@{hour % 24}"


# Circulation historique à Moncton selon l'heure (heures de pointe en semaine).
_RUSH = {7: 1.15, 8: 1.35, 9: 1.15, 12: 1.1, 15: 1.15, 16: 1.35, 17: 1.35, 18: 1.1}
_ARTERIALS = {"motorway", "trunk", "primary", "secondary", "motorway_link", "trunk_link", "primary_link"}


def hour_factor(highway: str, hour: int) -> float:
    f = _RUSH.get(hour, 1.0)
    if highway in _ARTERIALS:
        return f
    return 1.0 + (f - 1.0) * 0.4  # les rues résidentielles sont moins touchées


class _GridIndex:
    """Index spatial simple : grille régulière en degrés."""

    def __init__(self, lat: list[float], lon: list[float], nodes: list[int], cell: float = 0.005):
        self.lat, self.lon, self.cell = lat, lon, cell
        self.cells: dict[tuple[int, int], list[int]] = {}
        for i in nodes:
            self.cells.setdefault(self._key(lat[i], lon[i]), []).append(i)
        if not self.cells:
            raise ValueError("Graphe vide : aucun nœud routable")
        ks = [k[0] for k in self.cells]
        js = [k[1] for k in self.cells]
        self.kmin, self.kmax, self.jmin, self.jmax = min(ks), max(ks), min(js), max(js)

    def _key(self, la: float, lo: float) -> tuple[int, int]:
        return int(math.floor(la / self.cell)), int(math.floor(lo / self.cell))

    def nearest(self, la: float, lo: float) -> tuple[int, float]:
        ki, kj = self._key(la, lo)
        best, best_d = -1, math.inf
        if not (self.kmin - 5 <= ki <= self.kmax + 5 and self.jmin - 5 <= kj <= self.jmax + 5):
            # Point loin du réseau : un balayage linéaire est plus rapide que les anneaux.
            for cell in self.cells.values():
                for i in cell:
                    d = haversine_m(la, lo, self.lat[i], self.lon[i])
                    if d < best_d:
                        best, best_d = i, d
            return best, best_d
        ring = 0
        # Au-delà de cet anneau, toutes les cellules de l'index ont été visitées.
        max_ring = max(abs(ki - self.kmin), abs(ki - self.kmax), abs(kj - self.jmin), abs(kj - self.jmax))
        while ring <= max_ring:
            for di in range(-ring, ring + 1):
                for dj in range(-ring, ring + 1):
                    if max(abs(di), abs(dj)) != ring:
                        continue
                    for i in self.cells.get((ki + di, kj + dj), ()):
                        d = haversine_m(la, lo, self.lat[i], self.lon[i])
                        if d < best_d:
                            best, best_d = i, d
            # Une fois un candidat trouvé, un anneau de plus suffit à garantir le minimum.
            if best >= 0 and ring >= 1 and best_d < ring * self.cell * 111_000 * 0.68:
                break
            ring += 1
        if best < 0:
            raise ValueError("Aucun nœud routable à proximité")
        return best, best_d


def _largest_scc(adj: list[list[Arc]]) -> list[int]:
    """Plus grande composante fortement connexe (Kosaraju itératif)."""
    n = len(adj)
    visited = [False] * n
    order: list[int] = []
    for s in range(n):
        if visited[s] or not adj[s]:
            continue
        visited[s] = True
        stack = [(s, 0)]
        while stack:
            u, i = stack[-1]
            if i < len(adj[u]):
                stack[-1] = (u, i + 1)
                v = adj[u][i].to
                if not visited[v]:
                    visited[v] = True
                    stack.append((v, 0))
            else:
                stack.pop()
                order.append(u)
    radj: list[list[int]] = [[] for _ in range(n)]
    for u in range(n):
        for a in adj[u]:
            radj[a.to].append(u)
    comp = [-1] * n
    sizes: list[int] = []
    for s in reversed(order):
        if comp[s] >= 0:
            continue
        c = len(sizes)
        comp[s] = c
        stack2 = [s]
        size = 0
        while stack2:
            u = stack2.pop()
            size += 1
            for v in radj[u]:
                if comp[v] < 0:
                    comp[v] = c
                    stack2.append(v)
        sizes.append(size)
    if not sizes:
        return []
    biggest = max(range(len(sizes)), key=sizes.__getitem__)
    return [i for i in range(n) if comp[i] == biggest]
