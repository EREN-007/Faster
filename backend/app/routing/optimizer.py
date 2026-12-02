"""Pipeline de calcul en 3 étapes (section 3.2 de la fiche technique).

1. Matrice de durées entre tous les points (départ + livraisons).
2. Optimisation de l'ordre (Held-Karp, heuristique 2-opt/Or-opt ou OR-Tools).
3. Tracé final : géométrie complète et manœuvres de chaque tronçon.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timedelta

from zoneinfo import ZoneInfo

from .engine import LatLon, RoutingEngine
from .graph import profile_key
from .tsp import Problem, evaluate, solve

DEFAULT_SERVICE_S = 180.0  # 3 minutes par arrêt


@dataclass
class StopInput:
    lat: float
    lon: float
    service_s: float = DEFAULT_SERVICE_S
    window_start: datetime | None = None
    window_end: datetime | None = None
    priority: int = 0


@dataclass
class OptimizeOptions:
    profile: str = "car"
    return_to_start: bool = False
    end: LatLon | None = None           # point d'arrivée différent du départ (recalcul)
    start_time: datetime | None = None
    conditions_factor: float = 1.0      # hiver : 1.25 (neige) à 1.5 (verglas)
    method: str = "auto"
    with_geometry: bool = True
    traffic: bool = True                # profil horaire + incidents en temps réel
    timezone: str = "America/Moncton"


def _rel(t: datetime | None, start: datetime) -> float | None:
    return None if t is None else (t - start).total_seconds()


def optimize_tour(
    engine: RoutingEngine, start: LatLon, stops: list[StopInput], opts: OptimizeOptions
) -> dict:
    t0 = time.perf_counter()
    start_time = opts.start_time or datetime.now().astimezone()
    points = [start] + [LatLon(s.lat, s.lon) for s in stops]
    has_end = opts.return_to_start and opts.end is not None
    if has_end:
        points.append(opts.end)  # type: ignore[arg-type]

    hour = start_time.astimezone(ZoneInfo(opts.timezone)).hour if opts.traffic else None
    key = profile_key(opts.profile, hour)

    # 1. Matrice ---------------------------------------------------------
    T, D = engine.table(points, key)
    f = opts.conditions_factor
    T = [[x * f for x in row] for row in T]
    if has_end:
        # Le « retour » se fait vers le point d'arrivée : on le loge dans la colonne 0.
        e = len(points) - 1
        for row_t, row_d in zip(T, D):
            row_t[0], row_d[0] = row_t[e], row_d[e]
        T = [row[:e] for row in T[:e]]
        D = [row[:e] for row in D[:e]]
    t_matrix = time.perf_counter()

    # 2. Ordre -----------------------------------------------------------
    windows: list[tuple[float, float] | None] = [None]
    for s in stops:
        if s.window_start or s.window_end:
            ws = _rel(s.window_start, start_time) or 0.0
            we = _rel(s.window_end, start_time)
            windows.append((max(0.0, ws), we if we is not None else 1e9))
        else:
            windows.append(None)
    problem = Problem(
        durations=T,
        service=[0.0] + [s.service_s for s in stops],
        windows=windows,
        priority=[0] + [s.priority for s in stops],
        return_to_start=opts.return_to_start,
    )
    sol = solve(problem, opts.method)
    baseline = evaluate(problem, list(range(1, len(points) if not has_end else len(points) - 1)))
    t_solve = time.perf_counter()

    def dist_of(order: list[int]) -> float:
        prev, tot = 0, 0.0
        for i in order:
            tot += D[prev][i]
            prev = i
        if opts.return_to_start and order:
            tot += D[prev][0]
        return tot

    # 3. Tracé -----------------------------------------------------------
    legs = []
    seq = [0] + sol.order
    route_pts = [points[i] for i in seq]
    if opts.return_to_start and sol.order:
        route_pts.append(opts.end or start)
    if opts.with_geometry:
        for a, b in zip(route_pts, route_pts[1:]):
            leg = engine.route(a, b, key)
            legs.append(
                {
                    "duration": leg.duration * f,
                    "distance": leg.distance,
                    "geometry": leg.geometry,
                    "steps": [s.to_dict() for s in leg.steps],
                }
            )
    t_geom = time.perf_counter()

    ordered = []
    for rank, (idx, arr) in enumerate(zip(sol.order, sol.evaluation.arrivals), start=1):
        s = stops[idx - 1]
        w = windows[idx]
        eta = start_time + timedelta(seconds=arr)
        ordered.append(
            {
                "input_index": idx - 1,
                "rank": rank,
                "eta": eta.isoformat(),
                "arrival_offset_s": arr,
                "late": bool(w and arr > w[1]),
            }
        )

    opt_dist = dist_of(sol.order)
    base_dist = dist_of(list(range(1, len(stops) + 1)))
    return {
        "engine": engine.name,
        "method": sol.method,
        "order": [i - 1 for i in sol.order],
        "stops": ordered,
        "legs": legs,
        "summary": {
            "drive_time_s": sol.evaluation.travel,
            "total_time_s": sol.evaluation.total,
            "distance_m": opt_dist,
            "lateness_s": sol.evaluation.lateness,
            "end_time": (start_time + timedelta(seconds=sol.evaluation.total)).isoformat(),
        },
        "baseline": {
            "drive_time_s": baseline.travel,
            "total_time_s": baseline.total,
            "distance_m": base_dist,
        },
        "savings": {
            "time_s": max(0.0, baseline.total - sol.evaluation.total),
            "distance_m": max(0.0, base_dist - opt_dist),
        },
        "timings_ms": {
            "matrix": round((t_matrix - t0) * 1000, 1),
            "solve": round((t_solve - t_matrix) * 1000, 1),
            "geometry": round((t_geom - t_solve) * 1000, 1),
            "total": round((t_geom - t0) * 1000, 1),
        },
        "start_time": start_time.isoformat(),
    }
