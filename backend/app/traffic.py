"""Circulation en temps réel.

Deux sources, combinées :

* **TomTom Traffic Incidents** (``TOMTOM_API_KEY``) : ralentissements, accidents et
  fermetures de rue dans la zone du Grand Moncton, rafraîchis toutes les
  ``TRAFFIC_REFRESH_S`` secondes ;
* **signalements** faits depuis l'application (livreur ou répartiteur), qui expirent
  automatiquement.

Chaque incident est projeté sur les tronçons du graphe proches de sa géométrie, ce qui
donne un facteur de ralentissement par tronçon, utilisé par Dijkstra/A* (le profil
horaire des heures de pointe s'y ajoute, voir ``graph.hour_factor``).
"""

from __future__ import annotations

import asyncio
import itertools
import logging
import math
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone

import httpx

from .routing.geo import haversine_m
from .routing.graph import RoadGraph

log = logging.getLogger("livraison.traffic")

LEVEL_FACTORS = {"moderate": 1.6, "heavy": 2.5, "closed": 30.0}
# Grand Moncton : ouest, sud, est, nord
BBOX = (-64.95, 46.00, -64.60, 46.17)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class Incident:
    id: str
    level: str                          # moderate | heavy | closed
    coords: list[tuple[float, float]]   # (lat, lon) — un point ou une polyligne
    radius_m: float = 25.0
    description: str = ""
    source: str = "report"              # report | tomtom
    expires_at: datetime | None = None
    created_at: datetime = field(default_factory=utcnow)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["coords"] = [list(c) for c in self.coords]
        for k in ("expires_at", "created_at"):
            d[k] = d[k].isoformat() if d[k] else None
        return d


# ------------------------------------------------------------ TomTom
TOMTOM_FIELDS = (
    "{incidents{type,geometry{type,coordinates},properties{id,iconCategory,"
    "magnitudeOfDelay,events{description},from,to,endTime}}}"
)


def parse_tomtom(payload: dict) -> list[Incident]:
    """Convertit la réponse de l'API Incident Details v5 en incidents."""
    out: list[Incident] = []
    for f in payload.get("incidents", []):
        props = f.get("properties", {})
        geom = f.get("geometry", {})
        coords_raw = geom.get("coordinates") or []
        if geom.get("type") == "Point":
            coords_raw = [coords_raw]
        coords = [(float(c[1]), float(c[0])) for c in coords_raw if len(c) >= 2]
        if not coords:
            continue
        mag = int(props.get("magnitudeOfDelay") or 0)
        icon = int(props.get("iconCategory") or 0)
        if icon == 8:  # route fermée
            level = "closed"
        elif mag >= 3:
            level = "heavy"
        elif mag >= 1:
            level = "moderate"
        else:
            continue  # incident sans impact sur la circulation
        desc = "; ".join(e.get("description", "") for e in props.get("events", []) if e.get("description"))
        where = " → ".join(x for x in (props.get("from"), props.get("to")) if x)
        end = props.get("endTime")
        out.append(
            Incident(
                id=f"tt-{props.get('id', len(out))}",
                level=level,
                coords=coords,
                radius_m=20.0,
                description=(desc + (f" ({where})" if where else "")).strip(),
                source="tomtom",
                expires_at=datetime.fromisoformat(end.replace("Z", "+00:00")) if end else None,
            )
        )
    return out


class TomTomProvider:
    URL = "https://api.tomtom.com/traffic/services/5/incidentDetails"

    def __init__(self, api_key: str, language: str = "fr-FR") -> None:
        self.api_key = api_key
        self.language = language
        self.client = httpx.AsyncClient(timeout=10.0)

    async def fetch(self) -> list[Incident]:
        r = await self.client.get(
            self.URL,
            params={
                "key": self.api_key,
                "bbox": ",".join(str(v) for v in BBOX),
                "fields": TOMTOM_FIELDS,
                "language": self.language,
                "timeValidityFilter": "present",
            },
        )
        r.raise_for_status()
        return parse_tomtom(r.json())


# ------------------------------------------------------------ gestion
class _EdgeIndex:
    """Index spatial des milieux de tronçons (grille de ~250 m)."""

    def __init__(self, g: RoadGraph, cell: float = 0.0025) -> None:
        self.g, self.cell = g, cell
        self.cells: dict[tuple[int, int], list[int]] = {}
        self.mid: list[tuple[float, float]] = []
        for i, e in enumerate(g.edges):
            pts = e.geometry or [(g.lat[e.u], g.lon[e.u]), (g.lat[e.v], g.lon[e.v])]
            m = pts[len(pts) // 2] if len(pts) > 2 else ((pts[0][0] + pts[-1][0]) / 2, (pts[0][1] + pts[-1][1]) / 2)
            self.mid.append(m)
            self.cells.setdefault(self._key(*m), []).append(i)

    def _key(self, la: float, lo: float) -> tuple[int, int]:
        return int(math.floor(la / self.cell)), int(math.floor(lo / self.cell))

    def near(self, la: float, lo: float, radius_m: float) -> set[int]:
        r = int(math.ceil(radius_m / (self.cell * 111_000 * 0.69))) + 1
        ki, kj = self._key(la, lo)
        out = set()
        for di in range(-r, r + 1):
            for dj in range(-r, r + 1):
                for i in self.cells.get((ki + di, kj + dj), ()):
                    m = self.mid[i]
                    # Demi-longueur du tronçon : un long tronçon touché en son bout compte aussi.
                    if haversine_m(la, lo, m[0], m[1]) <= radius_m + self.g.edges[i].length / 2:
                        out.add(i)
        return out


def _densify(coords: list[tuple[float, float]], step_m: float = 20.0) -> list[tuple[float, float]]:
    out = [coords[0]]
    for a, b in zip(coords, coords[1:]):
        d = haversine_m(a[0], a[1], b[0], b[1])
        n = max(1, int(d / step_m))
        for k in range(1, n + 1):
            out.append((a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n))
    return out


class TrafficManager:
    def __init__(self, graph: RoadGraph | None, provider: TomTomProvider | None = None) -> None:
        self.graph = graph
        self.provider = provider
        self.index = _EdgeIndex(graph) if graph is not None else None
        self.reports: dict[str, Incident] = {}
        self.live: list[Incident] = []
        self.edge_levels: dict[int, str] = {}
        self.updated_at: datetime | None = None
        self.last_error: str | None = None
        self._ids = itertools.count(1)

    @property
    def version(self) -> int:
        return self.graph.traffic_version if self.graph is not None else 0

    def incidents(self) -> list[Incident]:
        now = utcnow()
        for k in [k for k, r in self.reports.items() if r.expires_at and r.expires_at < now]:
            del self.reports[k]
        return [i for i in self.live if not i.expires_at or i.expires_at > now] + list(self.reports.values())

    def report(self, lat: float, lon: float, level: str, radius_m: float = 120.0, minutes: float = 60.0,
               description: str = "") -> Incident:
        inc = Incident(
            id=f"r-{next(self._ids)}", level=level, coords=[(lat, lon)], radius_m=radius_m,
            description=description, source="report", expires_at=utcnow() + timedelta(minutes=minutes),
        )
        self.reports[inc.id] = inc
        self.apply()
        return inc

    def remove(self, incident_id: str) -> bool:
        ok = self.reports.pop(incident_id, None) is not None
        if ok:
            self.apply()
        return ok

    def apply(self) -> None:
        """Recalcule les facteurs par tronçon et les pousse dans le graphe."""
        if self.graph is None or self.index is None:
            return
        rank = {"moderate": 1, "heavy": 2, "closed": 3}
        levels: dict[int, str] = {}
        for inc in self.incidents():
            pts = _densify(inc.coords) if len(inc.coords) > 1 else inc.coords
            for la, lo in pts:
                for e in self.index.near(la, lo, inc.radius_m):
                    if rank[inc.level] > rank.get(levels.get(e, ""), 0):
                        levels[e] = inc.level
        self.edge_levels = levels
        self.graph.set_traffic({e: LEVEL_FACTORS[lv] for e, lv in levels.items()})
        self.updated_at = utcnow()

    async def refresh(self) -> None:
        if self.provider is None:
            self.apply()  # retire les signalements expirés
            return
        try:
            self.live = await self.provider.fetch()
            self.last_error = None
        except (httpx.HTTPError, ValueError) as exc:
            self.last_error = str(exc)
            log.warning("TomTom indisponible : %s", exc)
        self.apply()

    async def run(self, every_s: float) -> None:
        while True:
            await self.refresh()
            await asyncio.sleep(every_s)

    def geojson(self) -> dict:
        g = self.graph
        feats = []
        if g is not None:
            for e_idx, level in self.edge_levels.items():
                e = g.edges[e_idx]
                pts = e.coords(g.lat, g.lon, True)
                feats.append({
                    "type": "Feature",
                    "properties": {"level": level, "name": e.name},
                    "geometry": {"type": "LineString", "coordinates": [[p[1], p[0]] for p in pts]},
                })
        return {
            "type": "FeatureCollection",
            "features": feats,
            "version": self.version,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
            "source": "tomtom" if self.provider else "signalements",
            "error": self.last_error,
            "incidents": [i.to_dict() for i in self.incidents()],
        }
