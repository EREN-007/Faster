import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.routing.demo_graph import build_demo_graph

START = {"lat": 46.0880, "lon": -64.7782, "label": "Hôtel de ville"}
DELIVERIES = [
    {"address": "CF Champlain", "lat": 46.0905, "lon": -64.7296, "customer_name": "Alice", "phone": "506-555-0101"},
    {"address": "Université de Moncton", "lat": 46.1044, "lon": -64.7863, "customer_name": "Bruno"},
    {"address": "Riverview", "lat": 46.0614, "lon": -64.8064, "customer_name": "Chloé", "priority": 2},
    {"address": "Aéroport", "lat": 46.1122, "lon": -64.6786},
    {"address": "Parc Centennial", "lat": 46.0868, "lon": -64.8058},
]


@pytest.fixture()
def client(tmp_path):
    app = create_app(graph=build_demo_graph(), database_url=f"sqlite:///{tmp_path / 't.db'}")
    with TestClient(app) as c:
        yield c


def test_health(client):
    r = client.get("/api/health").json()
    assert r["status"] == "ok" and r["nodes"] > 500


def test_geocode(client):
    r = client.get("/api/geocode", params={"q": "champlain"}).json()
    assert r and any("Champlain" in s["label"] for s in r)
    r = client.get("/api/geocode", params={"q": "46.1, -64.8"}).json()
    assert r[0]["lat"] == pytest.approx(46.1)
    r = client.get("/api/geocode", params={"q": "120 rue main"}).json()
    assert r and r[0]["label"].startswith("120 ")


def test_stateless_optimize(client):
    r = client.post("/api/optimize", json={"start": START, "deliveries": DELIVERIES, "options": {"return_to_start": True}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert sorted(body["order"]) == list(range(5))
    assert len(body["legs"]) == 6


def test_out_of_area_is_rejected(client):
    far = {"address": "Halifax", "lat": 44.65, "lon": -63.57}
    r = client.post("/api/optimize", json={"start": START, "deliveries": [far]})
    assert r.status_code == 422
    assert "hors de la zone" in r.json()["detail"]


def test_tour_lifecycle(client):
    r = client.post("/api/tours", json={"name": "Matin", "start": START, "deliveries": DELIVERIES, "return_to_start": True})
    assert r.status_code == 201
    tour = r.json()
    tid = tour["id"]

    tour = client.post(f"/api/tours/{tid}/optimize", json={"winter": "snow"}).json()
    assert tour["status"] == "planned"
    ranks = sorted(d["optimized_rank"] for d in tour["deliveries"])
    assert ranks == [1, 2, 3, 4, 5]
    assert tour["plan"]["delivery_ids"]

    first_id = tour["plan"]["delivery_ids"][0]
    r = client.patch(f"/api/deliveries/{first_id}", json={"status": "delivered", "proof": {"code": "4821"}})
    assert r.json()["status"] == "delivered" and r.json()["proof"] == {"code": "4821"}

    tour = client.post(f"/api/tours/{tid}/reroute", json={"lat": 46.095, "lon": -64.75}).json()
    assert len(tour["plan"]["delivery_ids"]) == 4
    assert first_id not in tour["plan"]["delivery_ids"]
    assert tour["plan"]["stops"][0]["rank"] == 2

    assert client.get("/api/tours").json()[0]["id"] == tid
    assert client.post(f"/api/tours/{tid}/finish").json()["status"] == "done"


def test_websocket_positions_and_notification(client):
    tid = client.post("/api/tours", json={"start": START, "deliveries": DELIVERIES[:2]}).json()["id"]
    client.post(f"/api/tours/{tid}/optimize", json={})
    tour = client.get(f"/api/tours/{tid}").json()
    nxt = next(d for d in tour["deliveries"] if d["optimized_rank"] == 1)
    with client.websocket_connect(f"/ws/tours/{tid}") as watcher, client.websocket_connect(f"/ws/tours/{tid}") as driver:
        # Le livreur est presque devant la porte → notification « arrive dans 1 minute ».
        driver.send_json({"type": "position", "lat": nxt["lat"] + 0.0005, "lon": nxt["lon"], "speed": 8, "heading": 90})
        msgs = [watcher.receive_json(), watcher.receive_json()]
    kinds = {m["type"] for m in msgs}
    assert kinds == {"position", "notification"}
    note = next(m for m in msgs if m["type"] == "notification")
    assert "arrive dans" in note["text"]
    assert len(client.get(f"/api/tours/{tid}/positions").json()) == 1
