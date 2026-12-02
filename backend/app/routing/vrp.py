"""Répartition automatique des livraisons entre plusieurs livreurs (VRP).

Entrée : la même matrice de durées que pour un seul livreur (indice 0 = dépôt).
Sortie : une liste d'ordres de livraison, un par livreur.

* OR-Tools (recommandé) : VRP multi-véhicules avec fenêtres horaires souples et un
  coût sur la tournée la plus longue, pour équilibrer la charge entre livreurs ;
* repli sans OR-Tools : balayage angulaire autour du dépôt (« sweep »), découpage en
  groupes de charge équivalente, puis optimisation de chaque tournée.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

from .tsp import LATE_PENALTY_PER_S, PRIORITY_WEIGHTS, Problem, evaluate, local_search, ortools_available, solve


@dataclass
class VrpSolution:
    routes: list[list[int]]      # indices des livraisons (1..n) par livreur
    totals: list[float]          # durée de chaque tournée (s)
    method: str
    elapsed_ms: float

    @property
    def makespan(self) -> float:
        return max(self.totals, default=0.0)


def _sub_problem(p: Problem, idx: list[int]) -> tuple[Problem, list[int]]:
    """Problème restreint au dépôt + aux livraisons ``idx``."""
    keep = [0] + idx
    return (
        Problem(
            durations=[[p.durations[i][j] for j in keep] for i in keep],
            service=[p.service[i] for i in keep],
            windows=[p.windows[i] for i in keep],
            priority=[p.priority[i] for i in keep],
            return_to_start=p.return_to_start,
        ),
        keep,
    )


def optimize_route(p: Problem, idx: list[int]) -> tuple[list[int], float]:
    """Optimise l'ordre d'une tournée (sous-ensemble ``idx``) ; retourne (ordre, durée)."""
    if not idx:
        return [], 0.0
    sub, keep = _sub_problem(p, idx)
    sol = solve(sub, "auto")
    return [keep[i] for i in sol.order], sol.evaluation.total


def _sweep(p: Problem, coords: list[tuple[float, float]], k: int) -> list[list[int]]:
    """Trie les livraisons par angle autour du dépôt et coupe en ``k`` parts équilibrées."""
    la0, lo0 = coords[0]
    order = sorted(
        range(1, p.size),
        key=lambda i: math.atan2(coords[i][0] - la0, (coords[i][1] - lo0) * math.cos(math.radians(la0))),
    )
    # Charge approximative d'une livraison : aller-retour depuis le dépôt / 3 + arrêt.
    weight = {i: (p.durations[0][i] + p.durations[i][0]) / 3 + p.service[i] for i in order}
    total = sum(weight.values())
    groups: list[list[int]] = [[] for _ in range(k)]
    acc, g = 0.0, 0
    for i in order:
        if g < k - 1 and acc + weight[i] / 2 > total * (g + 1) / k:
            g += 1
        groups[g].append(i)
        acc += weight[i]
    return groups


def _rebalance(p: Problem, routes: list[list[int]], budget_s: float = 1.5) -> list[list[int]]:
    """Déplace des livraisons de la tournée la plus longue vers une autre si cela réduit la plus longue."""
    t_end = time.perf_counter() + budget_s
    durations = [optimize_route(p, r)[1] for r in routes]
    improved = True
    while improved and time.perf_counter() < t_end:
        improved = False
        worst = max(range(len(routes)), key=durations.__getitem__)
        for stop in list(routes[worst]):
            best = None
            for other in range(len(routes)):
                if other == worst:
                    continue
                a_order, a_t = optimize_route(p, [x for x in routes[worst] if x != stop])
                b_order, b_t = optimize_route(p, routes[other] + [stop])
                new_max = max(a_t, b_t, *(d for j, d in enumerate(durations) if j not in (worst, other)))
                if new_max < max(durations) - 1 and (best is None or new_max < best[0]):
                    best = (new_max, other, a_order, a_t, b_order, b_t)
            if best:
                _, other, a_order, a_t, b_order, b_t = best
                routes[worst], durations[worst] = a_order, a_t
                routes[other], durations[other] = b_order, b_t
                improved = True
                break
    return routes


def solve_vrp_ortools(p: Problem, k: int, time_limit_s: float = 2.0) -> list[list[int]]:
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2

    n = p.size
    # Sans retour : chaque livreur finit sur un nœud fantôme à coût nul.
    size = n if p.return_to_start else n + k
    ends = [0] * k if p.return_to_start else [n + v for v in range(k)]

    def dur(i: int, j: int) -> int:
        if i >= n or j >= n:
            return 0
        return int(round(p.durations[i][j] + p.service[i]))

    manager = pywrapcp.RoutingIndexManager(size, k, [0] * k, ends)
    routing = pywrapcp.RoutingModel(manager)
    cb = routing.RegisterTransitCallback(lambda a, b: dur(manager.IndexToNode(a), manager.IndexToNode(b)))
    routing.SetArcCostEvaluatorOfAllVehicles(cb)
    horizon = 24 * 3600
    routing.AddDimension(cb, horizon, horizon, True, "Time")
    tdim = routing.GetDimensionOrDie("Time")
    tdim.SetGlobalSpanCostCoefficient(100)  # équilibre : pénalise la tournée la plus longue
    for i in range(1, n):
        idx = manager.NodeToIndex(i)
        w = p.windows[i]
        if w is not None:
            tdim.CumulVar(idx).SetMin(int(w[0]))
            tdim.SetCumulVarSoftUpperBound(idx, int(w[1]), int(LATE_PENALTY_PER_S))
        if p.priority[i]:
            tdim.SetCumulVarSoftUpperBound(idx, 0, max(1, int(PRIORITY_WEIGHTS[p.priority[i]] * 10)))
    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    params.time_limit.FromMilliseconds(int(time_limit_s * 1000))
    sol = routing.SolveWithParameters(params)
    if sol is None:
        raise RuntimeError("OR-Tools n'a pas trouvé de répartition")
    routes = []
    for v in range(k):
        order = []
        idx = routing.Start(v)
        while not routing.IsEnd(idx):
            node = manager.IndexToNode(idx)
            if 0 < node < n:
                order.append(node)
            idx = sol.Value(routing.NextVar(idx))
        routes.append(order)
    return routes


def solve_vrp(
    p: Problem, k: int, coords: list[tuple[float, float]] | None = None, method: str = "auto"
) -> VrpSolution:
    t0 = time.perf_counter()
    n = p.size - 1
    k = max(1, min(k, n)) if n else 1
    if method == "auto":
        method = "ortools" if ortools_available() else "sweep"
    if method == "ortools":
        routes = solve_vrp_ortools(p, k)
    elif method == "sweep":
        if coords is None:
            raise ValueError("Le balayage nécessite les coordonnées")
        routes = _rebalance(p, [optimize_route(p, g)[0] for g in _sweep(p, coords, k)])
    else:
        raise ValueError(f"Méthode inconnue : {method}")
    # Chaque tournée est ensuite affinée individuellement.
    final, totals = [], []
    for r in routes:
        if not r:
            final.append([])
            totals.append(0.0)
            continue
        sub, keep = _sub_problem(p, r)
        order = local_search(sub, list(range(1, len(keep))))
        final.append([keep[i] for i in order])
        totals.append(evaluate(sub, order).total)
    return VrpSolution(final, totals, method, (time.perf_counter() - t0) * 1000)
