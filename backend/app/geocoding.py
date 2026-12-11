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
from .routing.naming import street_type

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
    return re.sub(r"\s+", " ", s).strip()


# Types de voie (FR/EN) ignorés pour comparer les noms : « Rue St. George » = « St. George Street ».
STREET_TYPES = {
    "rue", "street", "st", "avenue", "ave", "av", "road", "rd", "chemin", "ch", "drive", "dr",
    "promenade", "prom", "boulevard", "boul", "blvd", "bd", "court", "ct", "crescent", "cres",
    "croissant", "lane", "ln", "allee", "way", "place", "pl", "terrace", "terr", "circle", "cir",
    "route", "rte", "highway", "hwy", "parkway", "pkwy", "trail", "row", "square", "sq", "impasse",
    "cours", "ruelle", "close", "grove", "heights", "hts", "path", "point", "pt", "gate",
}
CITIES = {"moncton", "dieppe", "riverview", "grand", "nb", "n b", "canada", "new brunswick", "nouveau brunswick"}


def full_key(name: str) -> str:
    """Clé d'indexation : cœur du nom + type canonique (« saint george|street »)."""
    return f"{street_key(name)}|{street_type(normalize(name).split()) or ''}"


def street_key(name: str) -> str:
    """Cœur du nom de rue, sans le type de voie : « St. George Street » → « saint george »."""
    toks = normalize(name).split()
    core = []
    for i, t in enumerate(toks):
        last = i == len(toks) - 1
        if t in ("st", "ste") and not last and i + 1 < len(toks) and toks[i + 1] not in STREET_TYPES:
            core.append("saint" if t == "st" else "sainte")
        elif t in STREET_TYPES:
            continue
        else:
            core.append(t)
    return " ".join(core) or " ".join(toks)


@dataclass
class Address:
    num: int
    raw: str      # numéro tel qu'écrit (ex. « 120A »)
    street: str
    city: str
    lat: float
    lon: float


class LocalGeocoder:
    """Géocodeur hors ligne : numéros civiques réels (OSM), rues du graphe, lieux connus."""

    def __init__(self, graph: RoadGraph | None, addresses: list[list] | None = None) -> None:
        self.graph = graph
        self.streets: dict[str, tuple[str, list[tuple[float, float]]]] = {}
        self.addresses: dict[str, list[Address]] = {}
        if graph is not None:
            self._index_streets(graph)
        for row in addresses or []:
            num, street, city, la, lo = row
            m = re.match(r"\d+", str(num))
            if not m:
                continue
            self.addresses.setdefault(full_key(street), []).append(
                Address(int(m.group()), str(num), street, city, float(la), float(lo)))
            self.streets.setdefault(full_key(street), (street, [(float(la), float(lo))]))

    def _index_streets(self, g: RoadGraph) -> None:
        by_key: dict[str, tuple[str, list[tuple[float, float]]]] = {}
        for e in g.edges:
            if not e.name:
                continue
            for name in e.name.split(" / "):
                k = full_key(name)
                entry = by_key.setdefault(k, (name, []))
                entry[1].extend([(g.lat[e.u], g.lon[e.u]), (g.lat[e.v], g.lon[e.v])])
        self.streets = by_key

    @staticmethod
    def _city_of(addr_list: list[Address]) -> str:
        cities = [a.city for a in addr_list if a.city]
        return max(set(cities), key=cities.count) if cities else "Grand Moncton"

    def _house(self, key: str, number: int, raw: str, city: str | None) -> Suggestion | None:
        """Position d'un numéro : exacte si connue, sinon interpolée entre les deux voisins."""
        lst = [a for a in self.addresses.get(key, []) if not city or not a.city or normalize(a.city) == city]
        if not lst:
            return None
        exact = [a for a in lst if a.raw.lower() == raw.lower()] or [a for a in lst if a.num == number]
        if exact:
            a = exact[0]
            return Suggestion(f"{a.raw} {a.street}, {a.city or self._city_of(lst)}", a.lat, a.lon, "adresse", 1.0)
        same = [a for a in lst if a.num % 2 == number % 2] or lst  # même côté de la rue
        lower = max((a for a in same if a.num < number), key=lambda a: a.num, default=None)
        upper = min((a for a in same if a.num > number), key=lambda a: a.num, default=None)
        if lower and upper:
            t = (number - lower.num) / (upper.num - lower.num)
            la, lo = lower.lat + (upper.lat - lower.lat) * t, lower.lon + (upper.lon - lower.lon) * t
        else:
            near = lower or upper
            if near is None or abs(near.num - number) > 60:
                return None
            la, lo = near.lat, near.lon
        street = (lower or upper).street  # type: ignore[union-attr]
        return Suggestion(f"{raw} {street}, {self._city_of(lst)} (approx.)", la, lo, "adresse interpolée", 0.85)

    def search(self, q: str, limit: int = 6) -> list[Suggestion]:
        m = COORD_RE.match(q)
        if m:
            la, lo = float(m.group(1)), float(m.group(2))
            return [Suggestion(f"{la:.5f}, {lo:.5f}", la, lo, "coordonnées", 1.0)]
        raw_num, text = None, q
        mn = re.match(r"^\s*(\d+[a-zA-Z]?)\s*,?\s*(.+)$", q)
        if mn:
            raw_num, text = mn.group(1), mn.group(2)
        # Ville éventuelle en fin de requête : « 653 st george, moncton ».
        city = None
        parts = [p.strip() for p in text.split(",")]
        if len(parts) > 1 and normalize(parts[-1]) in CITIES:
            city = normalize(parts[-1]) if normalize(parts[-1]) in {"moncton", "dieppe", "riverview"} else None
            text = ",".join(parts[:-1])
        words = normalize(text).split()
        while words and words[-1] in {"moncton", "dieppe", "riverview", "nb", "canada"}:
            city = city or (words[-1] if words[-1] in {"moncton", "dieppe", "riverview"} else None)
            words.pop()
        text = " ".join(words)
        qk = street_key(text)
        qt = street_type(words)
        nq = normalize(text)
        if len(nq) < 2:
            return []
        out: list[Suggestion] = []
        full = normalize(q)  # avec le numéro : « 150 rue main » ne doit pas sortir pour « 120 rue main »
        for label, la, lo in LANDMARKS:
            nl = normalize(label)
            if full in nl:
                out.append(Suggestion(label, la, lo, "lieu", 0.9 if nl.startswith(full) else 0.7))
        number = int(re.match(r"\d+", raw_num).group()) if raw_num else None
        for key, (name, pts) in self.streets.items():
            core, _, ktype = key.partition("|")
            if not qk or not (core.startswith(qk) or f" {qk}" in f" {core}"):
                continue
            starts = core.startswith(qk)
            # « rue st george » → St. George Street avant St. George Boulevard.
            bonus = 0.0 if not qt or not ktype else (0.1 if qt == ktype else -0.3)
            if number is not None:
                sug = self._house(key, number, raw_num or "", city)
                if sug:
                    sug.score += bonus - (0 if starts else 0.1)
                    out.append(sug)
                    continue
            la, lo = _middle(pts)
            # Numéro inconnu : on le dit, plutôt que de laisser croire à une position exacte.
            label = f"{name}, Grand Moncton" + (f" — n° {raw_num} non répertorié (milieu de la rue)" if raw_num else "")
            out.append(Suggestion(label, la, lo, "rue",
                                  (0.6 if starts else 0.5) - (0.1 if number else 0) + bonus))
        out.sort(key=lambda s: (-s.score, len(s.label)))
        seen, uniq = set(), []
        for s_ in out:
            if s_.label not in seen:
                seen.add(s_.label)
                uniq.append(s_)
        return uniq[:limit]


def _middle(pts: list[tuple[float, float]]) -> tuple[float, float]:
    """Point de la rue le plus proche de son centre (reste sur la chaussée)."""
    cla = sum(p[0] for p in pts) / len(pts)
    clo = sum(p[1] for p in pts) / len(pts)
    return min(pts, key=lambda p: haversine_m(p[0], p[1], cla, clo))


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
