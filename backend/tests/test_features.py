"""Authentification, circulation, répartition multi-livreurs et notifications push."""

import random

import pytest

from app.realtime import normalize_phone
from app.routing.demo_graph import build_demo_graph
from app.routing.engine import InternalEngine, LatLon
from app.routing.graph import hour_factor
from app.routing.shortest_path import astar, dijkstra
from app.routing.tsp import Problem
from app.routing.vrp import solve_vrp
from app.security import create_token, decode_token, hash_password, TokenError, verify_password
from app.traffic import TrafficManager, parse_tomtom
from conftest import DELIVERIES, START, signup


# ------------------------------------------------------------ sécurité
def test_password_hash_and_tokens():
    h = hash_password("secret123")
    assert verify_password("secret123", h) and not verify_password("autre", h)
    tok = create_token(b"k", "7", "driver")
    assert decode_token(b"k", tok)["sub"] == "7"
    with pytest.raises(TokenError):
        decode_token(b"autre-cle", tok)
    with pytest.raises(TokenError):
        decode_token(b"k", create_token(b"k", "7", "driver", ttl_s=-1))


def test_roles_and_isolation(client, boss):
    auth_boss, user = boss
    assert user["role"] == "dispatcher"  # premier compte
    # Inscription libre : livreur uniquement.
    r = client.post("/api/auth/register", json={"name": "X", "email": "x@x.ca", "password": "motdepasse123", "role": "dispatcher"})
    assert r.status_code == 403
    a, _ = signup(client, "a@livreur.ca")
    b, _ = signup(client, "b@livreur.ca")
    assert client.post("/api/auth/login", json={"email": "a@livreur.ca", "password": "mauvais"}).status_code == 401
    assert client.post("/api/auth/login", json={"email": "A@Livreur.ca", "password": "motdepasse123"}).status_code == 200

    tid = client.post("/api/tours", json={"start": START, "deliveries": DELIVERIES[:1]}, headers=a).json()["id"]
    assert client.get(f"/api/tours/{tid}", headers=b).status_code == 404      # autre livreur
    assert client.get(f"/api/tours/{tid}", headers=auth_boss).status_code == 200  # répartiteur
    assert client.get("/api/users", headers=a).status_code == 403
    assert len(client.get("/api/users?role=driver", headers=auth_boss).json()) == 2


def test_push_token_and_assignment_notification(client, auth, services):
    drv, user = signup(client, "d@livreur.ca")
    me = client.patch("/api/auth/me", json={"push_token": "ExponentPushToken[abc]"}, headers=drv).json()
    assert me["has_push"]
    r = client.post("/api/tours", json={"start": START, "deliveries": DELIVERIES[:2], "driver_id": user["id"]}, headers=auth)
    assert r.status_code == 201 and r.json()["driver_name"] == "d"
    pushes = [q for q in services.requests if q.url.host == "exp.host"]
    assert len(pushes) == 1 and b"ExponentPushToken[abc]" in pushes[0].content
    # Le livreur voit la tournée qu'on lui a assignée.
    assert [t["id"] for t in client.get("/api/tours", headers=drv).json()] == [r.json()["id"]]


def test_phone_normalization():
    assert normalize_phone("(506) 555-0101") == "+15065550101"
    assert normalize_phone("1-506-555-0101") == "+15065550101"
    assert normalize_phone("+33 6 12 34 56 78") == "+33612345678"
    assert normalize_phone("123") is None


# ------------------------------------------------------------ circulation
def test_rush_hour_profile():
    assert hour_factor("primary", 8) > hour_factor("residential", 8) > 1.0
    assert hour_factor("primary", 3) == 1.0


def test_traffic_report_changes_route():
    g = build_demo_graph()
    tm = TrafficManager(g)
    a, _ = g.nearest_node(46.0860, -64.83)
    b, _ = g.nearest_node(46.0860, -64.72)
    free = astar(g, a, b, "car@3")
    # On ferme la rue au milieu du trajet libre.
    mid = free.nodes[len(free.nodes) // 2]
    tm.report(g.lat[mid], g.lon[mid], "closed", radius_m=60)
    assert tm.edge_levels and g.traffic_version == 1
    jam = astar(g, a, b, "car@3")
    assert mid not in jam.nodes
    assert jam.cost >= free.cost
    assert dijkstra(g, a, b, "car@3").cost == pytest.approx(jam.cost)  # A* reste exact
    # Le calcul « à vide » (sans @heure) ignore la circulation.
    assert astar(g, a, b, "car").cost == pytest.approx(free.cost)
    gj = tm.geojson()
    assert gj["features"] and gj["features"][0]["properties"]["level"] == "closed"
    tm.remove(gj["incidents"][0]["id"])
    assert astar(g, a, b, "car@3").cost == pytest.approx(free.cost)


def test_parse_tomtom_payload():
    payload = {"incidents": [
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[-64.78, 46.08], [-64.77, 46.081]]},
         "properties": {"id": "x1", "iconCategory": 6, "magnitudeOfDelay": 3, "events": [{"description": "Bouchon"}],
                        "from": "Rue Main", "to": "Rue Botsford", "endTime": "2030-01-01T10:00:00Z"}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-64.79, 46.09]},
         "properties": {"id": "x2", "iconCategory": 8, "magnitudeOfDelay": 4}},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [-64.79, 46.09]},
         "properties": {"id": "x3", "iconCategory": 1, "magnitudeOfDelay": 0}},
    ]}
    inc = parse_tomtom(payload)
    assert [i.level for i in inc] == ["heavy", "closed"]
    assert inc[0].coords[0] == (46.08, -64.78) and "Rue Main" in inc[0].description


def test_traffic_api(client, auth):
    r = client.post("/api/traffic/reports", json={"lat": 46.086, "lon": -64.78, "level": "heavy"}, headers=auth)
    assert r.status_code == 201
    gj = client.get("/api/traffic", headers=auth).json()
    assert gj["features"] and gj["incidents"][0]["level"] == "heavy"
    assert client.delete(f"/api/traffic/reports/{r.json()['id']}", headers=auth).status_code == 204
    assert client.get("/api/traffic", headers=auth).json()["features"] == []


# ------------------------------------------------------------ répartition
@pytest.mark.parametrize("method", ["ortools", "sweep"])
def test_vrp_splits_and_balances(method):
    if method == "ortools":
        pytest.importorskip("ortools")
    g = build_demo_graph()
    eng = InternalEngine(g)
    rnd = random.Random(5)
    pts = [LatLon(46.088, -64.778)] + [LatLon(rnd.uniform(46.05, 46.12), rnd.uniform(-64.86, -64.65)) for _ in range(18)]
    T, _ = eng.table(pts, "car")
    p = Problem(T, service=[0] + [180] * 18)
    sol = solve_vrp(p, 3, [(x.lat, x.lon) for x in pts], method)
    assert sorted(i for r in sol.routes for i in r) == list(range(1, 19))
    assert sum(1 for r in sol.routes if r) == 3
    # Équilibre : la plus longue tournée ne dépasse pas 2 fois la plus courte.
    assert max(sol.totals) < 2 * min(sol.totals)
    # Et c'est nettement plus court qu'un seul livreur pour tout faire.
    single = solve_vrp(p, 1, [(x.lat, x.lon) for x in pts], method)
    assert sol.makespan < 0.7 * single.makespan


def test_dispatch_api(client, auth, services):
    drivers = []
    for name in ("ana", "ben"):
        h, u = signup(client, f"{name}@livreur.ca", headers=auth)
        client.patch("/api/auth/me", json={"push_token": f"ExponentPushToken[{name}]"}, headers=h)
        drivers.append((h, u))
    r = client.post("/api/dispatch", headers=auth, json={
        "name": "Lundi", "start": START, "deliveries": DELIVERIES * 2,
        "driver_ids": [u["id"] for _, u in drivers],
    })
    assert r.status_code == 201, r.text
    body = r.json()
    assert len(body["tours"]) == 2
    assert sum(len(t["deliveries"]) for t in body["tours"]) == 10
    for t in body["tours"]:
        assert t["status"] == "planned" and t["plan"]["legs"]
        assert sorted(d["optimized_rank"] for d in t["deliveries"]) == list(range(1, len(t["deliveries"]) + 1))
    # Chaque livreur reçoit une notification push et ne voit que sa tournée.
    assert len([q for q in services.requests if q.url.host == "exp.host"]) == 2
    mine = client.get("/api/tours", headers=drivers[0][0]).json()
    assert len(mine) == 1 and mine[0]["user_id"] == drivers[0][1]["id"]
    assert client.post("/api/dispatch", headers=drivers[0][0], json={
        "start": START, "deliveries": DELIVERIES, "driver_ids": [1]}).status_code == 403
    assert len(client.get(f"/api/dispatch/{body['id']}", headers=auth).json()["tours"]) == 2
