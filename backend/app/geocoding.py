"""Autocomplétion et géocodage des adresses du Grand Moncton.

Deux fournisseurs :

* ``local`` (par défaut, hors ligne) : coordonnées « lat, lon », lieux connus du
  Grand Moncton et rues du graphe chargé, avec interpolation du numéro civique le
  long de la rue ;
* ``nominatim`` : service OpenStreetMap (ou votre propre instance), limité à la
  zone du Grand Moncton. Pour la production, GeoNB fournit les adresses civiques
  officielles du N.-B. (voir README).
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import asdict, dataclass

import httpx

from .routing.geo import haversine_m
from .routing.graph import RoadGraph

# Coordonnées approximatives de lieux connus.
LANDMARKS: list[tuple[str, float, float]] = [
    ("Hôtel de ville de Moncton, 655 rue Main, Moncton", 46.0880, -64.7782),
    ("Centre Avenir, 150 rue Main, Moncton", 46.0889, -64.7765),
    ("Marché de Moncton, 120 rue Westmorland, Moncton", 46.0899, -64.7778),
    ("Université de Moncton, 18 avenue Antonine-Maillet, Moncton", 46.1044, -64.7863),
    ("Hôpital Dr-Georges-L.-Dumont, 330 avenue Université, Moncton", 46.0997, -64.7814),
    ("Hôpital de la ville de Moncton, 135 avenue MacBeath, Moncton", 46.1036, -64.8015),
    ("Parc Centennial, 811 rue St. George, Moncton", 46.0868, -64.8058),
    ("Parc Mapleton, rue Mapleton, Moncton", 46.1186, -64.8001),
    ("Zone commerciale Trinity Drive, Moncton", 46.1159, -64.8247),
    ("Gare VIA Rail, 1240 rue Main, Moncton", 46.0904, -64.7883),
    ("CF Champlain, 477 rue Paul, Dieppe", 46.0905, -64.7296),
    ("Hôtel de ville de Dieppe, 333 avenue Acadie, Dieppe", 46.0985, -64.7225),
    ("Aéroport international du Grand Moncton, Dieppe", 46.1122, -64.6786),
    ("Hôtel de ville de Riverview, 30 Honour House Court, Riverview", 46.0614, -64.8064),
    ("Parc Mill Creek, Riverview", 46.0540, -64.8100),
    ("Colline magnétique, chemin Mountain, Moncton", 46.1366, -64.8686),
]

COORD_RE = re.compile(r"^\s*(-?\d{1,2}\.\d+)\s*[,; ]\s*(-?\d{1,3}\.\d+)\s*$")
NUM_RE = re.compile(r"^\s*(\d{1,5})\s*[,]?\s*(.+)$")

# Grand Moncton : ouest, nord, est, sud
VIEWBOX = (-64.95, 46.17, -64.60, 46.00)


@dataclass
class Suggestion:
    label: str
    lat: float
    lon: float
    source: str
    score: float = 0.0

    def to_dict(self) -> dict:
        return asdict(self)


def normalize(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    for a, b in (("street", "rue"), ("st ", "rue "), ("boulevard", "boul"), ("blvd", "boul"),
                 ("avenue", "av"), ("road", "chemin"), ("rd ", "chemin "), ("drive", "promenade"),
                 ("dr ", "promenade ")):
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip()


class LocalGeocoder:
    def __init__(self, graph: RoadGraph | None) -> None:
        self.graph = graph
        self.streets: dict[str, tuple[str, list[tuple[float, float]]]] = {}
        if graph is not None:
            self._index_streets(graph)

    def _index_streets(self, g: RoadGraph) -> None:
        by_name: dict[str, list[tuple[float, float, float, float]]] = {}
        for e in g.edges:
            if e.name:
                by_name.setdefault(e.name, []).append((g.lat[e.u], g.lon[e.u], g.lat[e.v], g.lon[e.v]))
        for name, segs in by_name.items():
            pts = sorted({(a, b) for s in segs for (a, b) in (s[:2], s[2:])})
            # Ordonne les points le long de l'axe principal de la rue.
            span_lat = max(p[0] for p in pts) - min(p[0] for p in pts)
            span_lon = (max(p[1] for p in pts) - min(p[1] for p in pts)) * 0.69
            pts.sort(key=(lambda p: p[0]) if span_lat > span_lon else (lambda p: p[1]))
            self.streets[normalize(name)] = (name, pts)

    def search(self, q: str, limit: int = 6) -> list[Suggestion]:
        m = COORD_RE.match(q)
        if m:
            la, lo = float(m.group(1)), float(m.group(2))
            return [Suggestion(f"{la:.5f}, {lo:.5f}", la, lo, "coordonnées", 1.0)]
        number = None
        text = q
        mn = NUM_RE.match(q)
        if mn:
            number, text = int(mn.group(1)), mn.group(2)
        nq = normalize(text)
        if len(nq) < 2:
            return []
        out: list[Suggestion] = []
        for label, la, lo in LANDMARKS:
            nl = normalize(label)
            if nq in nl:
                out.append(Suggestion(label, la, lo, "lieu", 0.9 if nl.startswith(nq) else 0.7))
        for key, (name, pts) in self.streets.items():
            if nq in key or key in nq:
                frac = 0.5 if number is None else ((number * 37) % 1000) / 1000  # interpolation
                la, lo = _along(pts, frac)
                label = f"{number} {name}" if number else name
                out.append(Suggestion(f"{label}, Grand Moncton", la, lo, "rue", 0.8 if key.startswith(nq) else 0.6))
        out.sort(key=lambda s: -s.score)
        return out[:limit]


def _along(pts: list[tuple[float, float]], frac: float) -> tuple[float, float]:
    if len(pts) == 1:
        return pts[0]
    lengths = [haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(pts, pts[1:])]
    target = sum(lengths) * frac
    for (a, b), L in zip(zip(pts, pts[1:]), lengths):
        if target <= L and L > 0:
            t = target / L
            return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        target -= L
    return pts[-1]


class NominatimGeocoder:
    def __init__(self, base_url: str, user_agent: str = "livraison-moncton-prototype") -> None:
        self.base_url = base_url.rstrip("/")
        self.client = httpx.Client(timeout=6.0, headers={"User-Agent": user_agent})

    def search(self, q: str, limit: int = 6) -> list[Suggestion]:
        r = self.client.get(
            f"{self.base_url}/search",
            params={
                "q": q,
                "format": "jsonv2",
                "limit": limit,
                "countrycodes": "ca",
                "viewbox": ",".join(str(v) for v in VIEWBOX),
                "bounded": 1,
                "accept-language": "fr,en",
            },
        )
        r.raise_for_status()
        return [
            Suggestion(d["display_name"], float(d["lat"]), float(d["lon"]), "nominatim", float(d.get("importance", 0)))
            for d in r.json()
        ]


class Geocoder:
    """Essaie le fournisseur distant, puis retombe sur le géocodeur local."""

    def __init__(self, local: LocalGeocoder, remote: NominatimGeocoder | None = None) -> None:
        self.local = local
        self.remote = remote

    def search(self, q: str, limit: int = 6) -> list[Suggestion]:
        if self.remote is not None and not COORD_RE.match(q):
            try:
                res = self.remote.search(q, limit)
                if res:
                    return res
            except httpx.HTTPError:
                pass
        return self.local.search(q, limit)
