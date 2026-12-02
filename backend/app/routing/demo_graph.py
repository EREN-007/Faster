"""Graphe de DÉMONSTRATION du Grand Moncton (synthétique).

Sert quand la vraie carte OpenStreetMap n'a pas encore été téléchargée
(``scripts/build_moncton_graph.py``). C'est une grille de rues couvrant Moncton,
Dieppe et Riverview, avec :

* des artères plus rapides, un boulevard périphérique à 80 km/h ;
* des sens uniques au centre-ville ;
* des feux aux croisements d'artères ;
* la rivière Petitcodiac qu'on ne traverse que par deux ponts.

Les noms de rue sont réels, mais leur position est approximative : les trajets
sont réalistes en durée, pas en tracé exact.
"""

from __future__ import annotations

import random

from .geo import haversine_m
from .graph import Edge, RoadGraph

LAT_MIN, LAT_MAX = 46.046, 46.122
LON_MIN, LON_MAX = -64.865, -64.640
DLAT, DLON = 0.0036, 0.0052  # ≈ 400 m × 400 m

RIVER_LAT = 46.0775          # rive nord (Moncton) / rive sud (Riverview)
RIVER_EAST_LON = -64.745     # à l'est, la rivière s'éloigne vers le sud
BRIDGES_LON = (-64.8095, -64.7730)  # chaussée de la Petitcodiac, pont Gunningsville

ROW_NAMES = {
    # lat approx → nom
    46.1184: "Rue McLaughlin",
    46.1112: "Boulevard Wheeler",
    46.1040: "Rue Morton",
    46.0968: "Chemin Mountain",
    46.0896: "Rue St. George",
    46.0860: "Rue Main",
    46.0824: "Rue Assomption",
    46.0716: "Chemin Coverdale",
    46.0644: "Promenade Pine Glen",
    46.0572: "Chemin Hillsborough",
    46.0500: "Promenade Findlay",
}
COL_NAMES = {
    -64.8546: "Chemin Berry Mills",
    -64.8338: "Promenade Elmwood",
    -64.8130: "Avenue Vaughan Harvey",
    -64.7922: "Rue Highfield",
    -64.7818: "Rue Archibald",
    -64.7714: "Rue Botsford",
    -64.7506: "Boulevard Dieppe",
    -64.7298: "Rue Paul",
    -64.7090: "Rue Champlain",
    -64.6882: "Rue Amirault",
    -64.6674: "Rue Melanson",
}
TRUNK_ROWS = {46.1112}
PRIMARY_ROWS = {46.0968, 46.0860, 46.0716}
PRIMARY_COLS = {-64.8338, -64.8130, -64.7714, -64.7506, -64.7090}
DOWNTOWN = (46.080, 46.094, -64.800, -64.760)


LOCAL_STREETS = [
    "Rue Lutz", "Rue Weldon", "Rue Church", "Rue Robinson", "Rue Bonaccord", "Rue Queen",
    "Rue King", "Rue Wesley", "Rue Cameron", "Rue Pearl", "Rue Gordon", "Rue Steadman",
    "Rue Lewisville", "Rue Edinburgh", "Rue Dominion", "Rue Mapleton", "Rue Birch",
    "Rue Lakeside", "Rue Acadie", "Rue Gauvin", "Rue Thomas", "Rue Bourque", "Rue Léger",
    "Rue Cormier", "Rue Gould", "Rue Belliveau", "Rue Kennedy", "Rue Pleasant",
    "Rue Victoria", "Rue Hall", "Rue Wilbur", "Rue Shediac", "Rue Ryan", "Rue Hennessey",
    "Rue Connaught", "Rue Park", "Rue Bridge", "Rue Fairview", "Rue Brookside",
    "Rue Harrisville", "Rue Irishtown", "Rue Caledonia", "Rue Riverview", "Rue Cleveland",
    "Rue Hampton", "Rue Lockhart", "Rue Gunningsville", "Rue Runnymede", "Rue Trites",
    "Rue Dobson", "Rue Bridgedale", "Rue Biggs", "Rue Sunny Brae", "Rue Killam",
]


def _closest(value: float, table: dict[float, str], tol: float) -> str | None:
    best = min(table, key=lambda k: abs(k - value))
    return table[best] if abs(best - value) <= tol else None


def build_demo_graph(seed: int = 7) -> RoadGraph:
    rnd = random.Random(seed)
    rows = []
    v = LAT_MIN
    while v <= LAT_MAX + 1e-9:
        rows.append(round(v, 5))
        v += DLAT
    cols = []
    v = LON_MIN
    while v <= LON_MAX + 1e-9:
        cols.append(round(v, 5))
        v += DLON

    lat: list[float] = []
    lon: list[float] = []
    idx: dict[tuple[int, int], int] = {}
    for i, la in enumerate(rows):
        for j, lo in enumerate(cols):
            # Léger bruit pour éviter une grille parfaite.
            idx[(i, j)] = len(lat)
            lat.append(la + rnd.uniform(-0.0005, 0.0005))
            lon.append(lo + rnd.uniform(-0.0007, 0.0007))

    row_name = [_closest(r, ROW_NAMES, DLAT / 2) for r in rows]
    col_name = [_closest(c, COL_NAMES, DLON / 2) for c in cols]
    row_kind = []
    for r in rows:
        if any(abs(r - t) < DLAT / 2 for t in TRUNK_ROWS):
            row_kind.append("trunk")
        elif any(abs(r - t) < DLAT / 2 for t in PRIMARY_ROWS):
            row_kind.append("primary")
        else:
            row_kind.append(None)
    col_kind = ["primary" if any(abs(c - t) < DLON / 2 for t in PRIMARY_COLS) else None for c in cols]

    def side(la: float, lo: float) -> str:
        return "south" if la < RIVER_LAT and lo < RIVER_EAST_LON else "north"

    edges: list[Edge] = []
    signals: set[int] = set()

    def add(a: int, b: int, highway: str, name: str, oneway: bool = False) -> None:
        edges.append(Edge(a, b, haversine_m(lat[a], lon[a], lat[b], lon[b]), highway, None, name, oneway))

    def in_downtown(la: float, lo: float) -> bool:
        return DOWNTOWN[0] <= la <= DOWNTOWN[1] and DOWNTOWN[2] <= lo <= DOWNTOWN[3]

    # Rues est-ouest
    for i, la in enumerate(rows):
        kind = row_kind[i]
        name = row_name[i] or LOCAL_STREETS[i % len(LOCAL_STREETS)]
        for j in range(len(cols) - 1):
            a, b = idx[(i, j)], idx[(i, j + 1)]
            if side(lat[a], lon[a]) != side(lat[b], lon[b]):
                continue
            hw = kind or ("secondary" if row_name[i] else "residential")
            oneway = kind is None and in_downtown(la, cols[j])
            if oneway and i % 2:  # sens alterné d'une rue à l'autre
                a, b = b, a
            add(a, b, hw, name, oneway)

    # Rues nord-sud
    for j, lo in enumerate(cols):
        kind = col_kind[j]
        name = col_name[j] or LOCAL_STREETS[(len(rows) + j) % len(LOCAL_STREETS)]
        for i in range(len(rows) - 1):
            a, b = idx[(i, j)], idx[(i + 1, j)]
            crosses = side(lat[a], lon[a]) != side(lat[b], lon[b])
            if crosses:
                bridge = next((bl for bl in BRIDGES_LON if abs(lo - bl) < DLON / 2), None)
                if bridge is None:
                    continue
                pname = "Pont Gunningsville" if bridge == BRIDGES_LON[1] else "Chaussée de la Petitcodiac"
                add(a, b, "primary", pname)
                continue
            hw = kind or ("secondary" if col_name[j] else "residential")
            oneway = kind is None and in_downtown(rows[i], lo)
            if oneway and j % 2:
                a, b = b, a
            add(a, b, hw, name, oneway)

    for i in range(len(rows)):
        for j in range(len(cols)):
            if (row_kind[i] or row_name[i]) and (col_kind[j] or col_name[j]) and (row_kind[i] or col_kind[j]):
                signals.add(idx[(i, j)])

    return RoadGraph(lat, lon, edges, signals, name="Grand Moncton (démo synthétique)")
