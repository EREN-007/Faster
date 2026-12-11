import math
import random

import pytest

from app.routing.demo_graph import build_demo_graph
from app.routing.engine import InternalEngine, LatLon
from app.routing.geo import haversine_m, turn_angle
from app.routing.graph import Edge, RoadGraph
from app.routing.optimizer import OptimizeOptions, StopInput, optimize_tour
from app.routing.shortest_path import astar, dijkstra, dijkstra_one_to_many
from app.routing.tsp import Problem, brute_force, evaluate, held_karp, solve


@pytest.fixture(scope="module")
def graph():
    return build_demo_graph()


def small_graph() -> RoadGraph:
    #   0 —— 1 —— 2
    #   |         |
    #   3 ———————— 4   (3→4 sens unique)
    lat = [46.10, 46.10, 46.10, 46.09, 46.09]
    lon = [-64.80, -64.79, -64.78, -64.80, -64.78]
    E = lambda u, v, **k: Edge(u, v, haversine_m(lat[u], lon[u], lat[v], lon[v]), **k)  # noqa: E731
    edges = [E(0, 1), E(1, 2), E(0, 3), E(2, 4), E(3, 4, oneway=True, highway="primary")]
    return RoadGraph(lat, lon, edges)


def test_haversine_and_turns():
    assert haversine_m(46.0, -64.0, 46.0, -64.0) == 0
    assert 110_000 < haversine_m(46.0, -64.0, 47.0, -64.0) < 112_000
    assert turn_angle(0, 90) == 90
    assert turn_angle(0, 270) == -90
    assert turn_angle(350, 10) == 20


def test_oneway_is_respected():
    g = small_graph()
    fwd = dijkstra(g, 3, 4)
    back = dijkstra(g, 4, 3)
    assert fwd.nodes == [3, 4]
    assert back.nodes == [4, 2, 1, 0, 3]  # doit faire le tour
    # À pied, le sens unique ne compte pas.
    assert dijkstra(g, 4, 3, "foot").nodes == [4, 3]


def test_astar_matches_dijkstra(graph):
    rnd = random.Random(3)
    n = graph.node_count
    for _ in range(40):
        a, b = rnd.randrange(n), rnd.randrange(n)
        a, _ = graph.nearest_node(graph.lat[a], graph.lon[a])
        b, _ = graph.nearest_node(graph.lat[b], graph.lon[b])
        d, s = dijkstra(graph, a, b), astar(graph, a, b)
        assert d.cost == pytest.approx(s.cost)
        assert s.settled <= d.settled


def test_one_to_many_matches_point_to_point(graph):
    nodes = [graph.nearest_node(la, lo)[0] for la, lo in [(46.09, -64.78), (46.06, -64.81), (46.11, -64.68), (46.10, -64.84)]]
    times, _ = dijkstra_one_to_many(graph, nodes[0], nodes[1:])
    for t in nodes[1:]:
        assert times[t] == pytest.approx(dijkstra(graph, nodes[0], t).cost)


def test_river_only_crossed_by_bridges(graph):
    a, _ = graph.nearest_node(46.065, -64.840)   # Riverview ouest
    b, _ = graph.nearest_node(46.090, -64.840)   # Moncton ouest, juste en face
    res = astar(graph, a, b)
    names = {graph.edges[arc.edge].name for arc in res.arcs}
    assert names & {"Chaussée de la Petitcodiac", "Pont Gunningsville"}


def random_matrix(n, seed):
    rnd = random.Random(seed)
    pts = [(rnd.random(), rnd.random()) for _ in range(n)]
    return [[0 if i == j else math.dist(pts[i], pts[j]) * 1000 * (1 + 0.2 * rnd.random()) for j in range(n)] for i in range(n)]


@pytest.mark.parametrize("ret", [False, True])
@pytest.mark.parametrize("seed", range(5))
def test_held_karp_is_optimal(seed, ret):
    T = random_matrix(8, seed)
    p = Problem(T, return_to_start=ret)
    hk = evaluate(p, held_karp(T, ret)).objective
    bf = evaluate(p, brute_force(p)).objective
    assert hk == pytest.approx(bf)


def test_heuristic_close_to_optimal():
    gaps = []
    for seed in range(10):
        T = random_matrix(11, seed)
        p = Problem(T, return_to_start=True)
        opt = solve(p, "held_karp").evaluation.objective
        heu = solve(p, "heuristic").evaluation.objective
        assert heu >= opt - 1e-6
        gaps.append(heu / opt - 1)
    assert sum(gaps) / len(gaps) < 0.03  # moins de 3 % d'écart en moyenne


def test_time_windows_are_honoured():
    T = random_matrix(6, 1)
    # Le point 5 n'est atteignable à temps que s'il est livré en premier.
    deadline = T[0][5] + 60
    p = Problem(T, windows=[None, None, None, None, None, (0, deadline)], return_to_start=False)
    free = solve(Problem(T), "held_karp")
    assert free.order[0] != 5  # sans contrainte, ce n'est pas le meilleur ordre
    sol = solve(p, "heuristic")
    assert sol.evaluation.lateness == 0
    assert sol.order != free.order


def test_ortools_solution_is_valid():
    pytest.importorskip("ortools")
    T = random_matrix(10, 4)
    p = Problem(T, return_to_start=True)
    sol = solve(p, "ortools")
    assert sorted(sol.order) == list(range(1, 10))
    opt = solve(p, "held_karp").evaluation.objective
    assert sol.evaluation.objective <= opt * 1.02


def test_full_pipeline_ten_deliveries(graph):
    rnd = random.Random(11)
    stops = [StopInput(rnd.uniform(46.05, 46.12), rnd.uniform(-64.86, -64.65)) for _ in range(10)]
    res = optimize_tour(InternalEngine(graph), LatLon(46.088, -64.778), stops, OptimizeOptions(return_to_start=True))
    assert sorted(res["order"]) == list(range(10))
    assert len(res["legs"]) == 11
    assert res["summary"]["total_time_s"] <= res["baseline"]["total_time_s"] + 1e-6
    assert res["timings_ms"]["total"] < 2000  # objectif de la fiche : < 2 s
    for leg in res["legs"]:
        assert leg["steps"][0]["type"] == "depart" and leg["steps"][-1]["type"] == "arrive"
        assert len(leg["geometry"]) >= 2
    # Les heures d'arrivée sont croissantes.
    offsets = [s["arrival_offset_s"] for s in res["stops"]]
    assert offsets == sorted(offsets)


def test_winter_factor_slows_down(graph):
    stops = [StopInput(46.10, -64.70), StopInput(46.06, -64.82)]
    e = InternalEngine(graph)
    base = optimize_tour(e, LatLon(46.088, -64.778), stops, OptimizeOptions(with_geometry=False))
    ice = optimize_tour(e, LatLon(46.088, -64.778), stops, OptimizeOptions(conditions_factor=1.5, with_geometry=False))
    assert ice["summary"]["drive_time_s"] == pytest.approx(base["summary"]["drive_time_s"] * 1.5)


# ------------------------------------------------------------ géocodage
def test_geocoder_real_addresses_and_bilingual_names():
    from app.geocoding import LocalGeocoder, street_key

    assert street_key("St. George Street") == street_key("rue St-George") == "saint george"
    assert street_key("Main St") == street_key("Rue Main") == "main"
    rows = [
        ["650", "St. George Street", "Moncton", 46.0900, -64.7900],
        ["660", "St. George Street", "Moncton", 46.0910, -64.7920],
        ["653", "St. George Street", "Moncton", 46.0895, -64.7905],
        ["120A", "Rue Champlain", "Dieppe", 46.0950, -64.7300],
    ]
    geo = LocalGeocoder(None, rows)
    exact = geo.search("653 rue st george")[0]
    assert (exact.lat, exact.lon, exact.source) == (46.0895, -64.7905, "adresse")
    assert exact.label == "653 St. George Street, Moncton"
    # 654 : pair, entre 650 et 660 du même côté de la rue → interpolé au 40 %.
    mid = geo.search("654 St George Street, Moncton")[0]
    assert mid.source == "adresse interpolée"
    assert mid.lat == pytest.approx(46.0904) and mid.lon == pytest.approx(-64.7908)
    assert geo.search("120a champlain")[0].label == "120A Rue Champlain, Dieppe"
    # Numéro trop loin des numéros connus : pas d'invention de position.
    assert all(s.source != "adresse" for s in geo.search("9999 st george"))
