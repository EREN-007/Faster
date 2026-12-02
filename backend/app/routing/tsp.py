"""Ordre optimal des livraisons (problème du voyageur de commerce / VRP).

Entrée : une matrice de durées ``T`` (secondes) où l'indice 0 est le point de départ
et les indices 1..n les livraisons.

Stratégie (section 3.2 de la fiche technique) :

* jusqu'à ``EXACT_LIMIT`` livraisons sans contraintes → Held-Karp (programmation
  dynamique), solution exacte ;
* au-delà, ou avec fenêtres horaires / priorités → plus proche voisin, puis
  amélioration locale 2-opt + Or-opt sur une fonction objectif pénalisée ;
* OR-Tools (si installé) peut être demandé explicitement : il gère nativement les
  fenêtres horaires.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from itertools import permutations

INF = math.inf
EXACT_LIMIT = 12  # 12 livraisons → 2^12 × 12² ≈ 590 000 opérations

LATE_PENALTY_PER_S = 20.0           # une seconde de retard « coûte » 20 s de route
PRIORITY_WEIGHTS = {0: 0.0, 1: 0.15, 2: 0.5}  # poids sur l'heure d'arrivée selon la priorité


@dataclass
class Problem:
    durations: list[list[float]]
    service: list[float] = field(default_factory=list)          # durée d'arrêt par point
    windows: list[tuple[float, float] | None] = field(default_factory=list)  # (début, fin) en s
    priority: list[int] = field(default_factory=list)
    return_to_start: bool = False

    def __post_init__(self) -> None:
        n = len(self.durations)
        if not self.service:
            self.service = [0.0] * n
        if not self.windows:
            self.windows = [None] * n
        if not self.priority:
            self.priority = [0] * n

    @property
    def size(self) -> int:
        return len(self.durations)

    @property
    def constrained(self) -> bool:
        return any(w is not None for w in self.windows[1:]) or any(p for p in self.priority[1:])


@dataclass
class Evaluation:
    travel: float     # temps de conduite total
    total: float      # fin de tournée (conduite + arrêts + attentes)
    lateness: float   # retard cumulé sur les fenêtres horaires
    arrivals: list[float]  # heure d'arrivée relative à chaque arrêt de l'ordre
    objective: float


@dataclass
class Solution:
    order: list[int]       # indices des livraisons (sans le 0)
    evaluation: Evaluation
    method: str
    elapsed_ms: float


def evaluate(p: Problem, order: list[int]) -> Evaluation:
    T = p.durations
    t = 0.0
    travel = 0.0
    late = 0.0
    prio = 0.0
    arrivals: list[float] = []
    prev = 0
    for i in order:
        leg = T[prev][i]
        travel += leg
        t += leg
        w = p.windows[i]
        if w is not None:
            if t < w[0]:
                t = w[0]  # on attend l'ouverture de la fenêtre
            if t > w[1]:
                late += t - w[1]
        arrivals.append(t)
        prio += PRIORITY_WEIGHTS.get(p.priority[i], 0.0) * t
        t += p.service[i]
        prev = i
    if p.return_to_start and order:
        travel += T[prev][0]
        t += T[prev][0]
    objective = t + LATE_PENALTY_PER_S * late + prio
    return Evaluation(travel, t, late, arrivals, objective)


# --------------------------------------------------------------- exact
def held_karp(T: list[list[float]], return_to_start: bool) -> list[int]:
    """Programmation dynamique de Held-Karp, O(2^n · n²). Retourne l'ordre optimal."""
    n = len(T) - 1
    if n <= 0:
        return []
    if n == 1:
        return [1]
    full = (1 << n) - 1
    size = 1 << n
    dp = [[INF] * n for _ in range(size)]
    par = [[-1] * n for _ in range(size)]
    for j in range(n):
        dp[1 << j][j] = T[0][j + 1]
    for mask in range(1, size):
        row = dp[mask]
        for j in range(n):
            cost = row[j]
            if cost == INF or not (mask >> j) & 1:
                continue
            Tj = T[j + 1]
            for k in range(n):
                if (mask >> k) & 1:
                    continue
                nm = mask | (1 << k)
                c = cost + Tj[k + 1]
                if c < dp[nm][k]:
                    dp[nm][k] = c
                    par[nm][k] = j
    last, best = -1, INF
    for j in range(n):
        c = dp[full][j] + (T[j + 1][0] if return_to_start else 0.0)
        if c < best:
            best, last = c, j
    order = []
    mask = full
    while last >= 0:
        order.append(last + 1)
        prev = par[mask][last]
        mask &= ~(1 << last)
        last = prev
    order.reverse()
    return order


def brute_force(p: Problem) -> list[int]:
    """Énumération complète (référence pour les tests, n ≤ 8)."""
    best, best_order = INF, []
    for perm in permutations(range(1, p.size)):
        e = evaluate(p, list(perm))
        if e.objective < best:
            best, best_order = e.objective, list(perm)
    return best_order


# ----------------------------------------------------------- heuristique
def nearest_neighbor(T: list[list[float]]) -> list[int]:
    n = len(T)
    left = set(range(1, n))
    order = []
    cur = 0
    while left:
        nxt = min(left, key=lambda j: T[cur][j])
        order.append(nxt)
        left.remove(nxt)
        cur = nxt
    return order


def two_opt(p: Problem, order: list[int]) -> list[int]:
    """Inverse des segments tant que cela améliore l'objectif."""
    best = order[:]
    best_obj = evaluate(p, best).objective
    improved = True
    while improved:
        improved = False
        for i in range(len(best) - 1):
            for k in range(i + 1, len(best)):
                cand = best[:i] + best[i : k + 1][::-1] + best[k + 1 :]
                obj = evaluate(p, cand).objective
                if obj < best_obj - 1e-9:
                    best, best_obj, improved = cand, obj, True
    return best


def or_opt(p: Problem, order: list[int]) -> list[int]:
    """Déplace des blocs de 1 à 3 arrêts consécutifs à une meilleure position."""
    best = order[:]
    best_obj = evaluate(p, best).objective
    improved = True
    while improved:
        improved = False
        for seg in (1, 2, 3):
            for i in range(len(best) - seg + 1):
                block = best[i : i + seg]
                rest = best[:i] + best[i + seg :]
                for j in range(len(rest) + 1):
                    if j == i:
                        continue
                    cand = rest[:j] + block + rest[j:]
                    obj = evaluate(p, cand).objective
                    if obj < best_obj - 1e-9:
                        best, best_obj, improved = cand, obj, True
                        break
                if improved:
                    break
            if improved:
                break
    return best


def local_search(p: Problem, order: list[int]) -> list[int]:
    cur = order
    while True:
        nxt = or_opt(p, two_opt(p, cur))
        if evaluate(p, nxt).objective >= evaluate(p, cur).objective - 1e-9:
            return nxt
        cur = nxt


# ------------------------------------------------------------ OR-Tools
def solve_ortools(p: Problem, time_limit_s: float = 1.0) -> list[int]:
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2  # import paresseux

    n = p.size
    # Sans retour au départ : on ajoute un dépôt « fantôme » à coût nul.
    depot_end = 0 if p.return_to_start else n
    size = n if p.return_to_start else n + 1

    def dur(i: int, j: int) -> int:
        if i == n or j == n:
            return 0
        return int(round(p.durations[i][j] + p.service[i]))

    manager = pywrapcp.RoutingIndexManager(size, 1, [0], [depot_end])
    routing = pywrapcp.RoutingModel(manager)
    cb = routing.RegisterTransitCallback(
        lambda a, b: dur(manager.IndexToNode(a), manager.IndexToNode(b))
    )
    routing.SetArcCostEvaluatorOfAllVehicles(cb)
    horizon = 24 * 3600
    routing.AddDimension(cb, horizon, horizon, False, "Time")
    tdim = routing.GetDimensionOrDie("Time")
    for i in range(1, n):
        w = p.windows[i]
        if w is not None:
            idx = manager.NodeToIndex(i)
            tdim.CumulVar(idx).SetMin(int(w[0]))
            tdim.SetCumulVarSoftUpperBound(idx, int(w[1]), int(LATE_PENALTY_PER_S))
        if p.priority[i]:
            # Les colis prioritaires sont incités à être livrés tôt.
            idx = manager.NodeToIndex(i)
            tdim.SetCumulVarSoftUpperBound(idx, 0, max(1, int(PRIORITY_WEIGHTS[p.priority[i]] * 10)))
    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    params.time_limit.FromMilliseconds(int(time_limit_s * 1000))
    sol = routing.SolveWithParameters(params)
    if sol is None:
        raise RuntimeError("OR-Tools n'a pas trouvé de solution")
    order = []
    idx = routing.Start(0)
    while not routing.IsEnd(idx):
        node = manager.IndexToNode(idx)
        if node != 0:
            order.append(node)
        idx = sol.Value(routing.NextVar(idx))
    return order


def ortools_available() -> bool:
    try:
        import ortools  # noqa: F401
    except ImportError:
        return False
    return True


# ---------------------------------------------------------------- façade
def solve(p: Problem, method: str = "auto") -> Solution:
    """Choisit l'algorithme adapté et retourne l'ordre des livraisons."""
    t0 = time.perf_counter()
    n = p.size - 1
    if n <= 0:
        return Solution([], evaluate(p, []), "trivial", 0.0)

    if method == "auto":
        if n <= EXACT_LIMIT:
            # Exact sans contraintes ; avec contraintes, Held-Karp sert de point de départ
            # à la recherche locale sur l'objectif pénalisé.
            method = "held_karp"
        elif p.constrained and n > 25 and ortools_available():
            method = "ortools"
        else:
            method = "heuristic"

    if method == "held_karp":
        if n > EXACT_LIMIT + 3:
            raise ValueError(f"Held-Karp limité à {EXACT_LIMIT + 3} livraisons")
        order = held_karp(p.durations, p.return_to_start)
        if p.constrained:  # Held-Karp ignore les contraintes : on affine.
            order = local_search(p, order)
    elif method == "ortools":
        order = solve_ortools(p)
        order = local_search(p, order)  # garantit au moins la qualité de la recherche locale
    elif method == "heuristic":
        order = local_search(p, nearest_neighbor(p.durations))
    elif method == "input":
        order = list(range(1, p.size))
    else:
        raise ValueError(f"Méthode inconnue : {method}")

    return Solution(order, evaluate(p, order), method, (time.perf_counter() - t0) * 1000)
