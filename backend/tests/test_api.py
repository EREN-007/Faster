import pytest

from conftest import DELIVERIES, START, signup


def test_health(client):
    r = client.get("/api/health").json()
    assert r["status"] == "ok" and r["nodes"] > 500 and r["sms"] and r["push"]


def test_geocode(client, auth):
    assert client.get("/api/geocode", params={"q": "champlain"}).status_code == 401
    r = client.get("/api/geocode", params={"q": "champlain"}, headers=auth).json()
    assert r and any("Champlain" in s["label"] for s in r)
    r = client.get("/api/geocode", params={"q": "46.1, -64.8"}, headers=auth).json()
    assert r[0]["lat"] == pytest.approx(46.1)
    r = client.get("/api/geocode", params={"q": "120 rue main"}, headers=auth).json()
    assert r and "120" in r[0]["label"] and "non répertorié" in r[0]["label"]  # pas de faux numéro


def test_stateless_optimize(client, auth):
    r = client.post("/api/optimize", headers=auth,
                    json={"start": START, "deliveries": DELIVERIES, "options": {"return_to_start": True}})
    assert r.status_code == 200, r.text
    body = r.json()
    assert sorted(body["order"]) == list(range(5))
    assert len(body["legs"]) == 6


def test_out_of_area_is_rejected(client, auth):
    far = {"address": "Halifax", "lat": 44.65, "lon": -63.57}
    r = client.post("/api/optimize", json={"start": START, "deliveries": [far]}, headers=auth)
    assert r.status_code == 422
    assert "hors de la zone" in r.json()["detail"]


def test_tour_lifecycle(client, auth):
    r = client.post("/api/tours", headers=auth,
                    json={"name": "Matin", "start": START, "deliveries": DELIVERIES, "return_to_start": True})
    assert r.status_code == 201
    tid = r.json()["id"]

    tour = client.post(f"/api/tours/{tid}/optimize", json={"winter": "snow"}, headers=auth).json()
    assert tour["status"] == "planned"
    assert sorted(d["optimized_rank"] for d in tour["deliveries"]) == [1, 2, 3, 4, 5]

    first_id = tour["plan"]["delivery_ids"][0]
    r = client.patch(f"/api/deliveries/{first_id}", json={"status": "delivered", "proof": {"code": "4821"}}, headers=auth)
    assert r.json()["status"] == "delivered" and r.json()["proof"] == {"code": "4821"}

    tour = client.post(f"/api/tours/{tid}/reroute", json={"lat": 46.095, "lon": -64.75}, headers=auth).json()
    assert len(tour["plan"]["delivery_ids"]) == 4
    assert first_id not in tour["plan"]["delivery_ids"]
    assert tour["plan"]["stops"][0]["rank"] == 2

    assert client.get("/api/tours", headers=auth).json()[0]["id"] == tid
    assert client.post(f"/api/tours/{tid}/finish", headers=auth).json()["status"] == "done"


def test_websocket_positions_and_sms(client, auth, services):
    tour = client.post("/api/tours", json={"start": START, "deliveries": DELIVERIES[:2]}, headers=auth).json()
    tid = tour["id"]
    client.post(f"/api/tours/{tid}/optimize", json={}, headers=auth)
    tour = client.get(f"/api/tours/{tid}", headers=auth).json()
    nxt = next(d for d in tour["deliveries"] if d["optimized_rank"] == 1)
    token = auth["Authorization"][7:]
    track = f"/ws/tours/{tid}?t={tour['track_token']}"
    with client.websocket_connect(track) as watcher, client.websocket_connect(f"/ws/tours/{tid}?token={token}") as driver:
        driver.send_json({"type": "position", "lat": nxt["lat"] + 0.0005, "lon": nxt["lon"], "speed": 8, "heading": 90})
        msgs = [watcher.receive_json(), watcher.receive_json()]
    kinds = {m["type"] for m in msgs}
    assert kinds == {"position", "notification"}
    note = next(m for m in msgs if m["type"] == "notification")
    assert "arrive dans" in note["text"]
    if nxt["phone"]:
        # Le SMS est réellement envoyé à Twilio, au format E.164, avec le lien de suivi.
        sms = [r for r in services.requests if "twilio" in r.url.host]
        assert sms and b"To=%2B15065550101" in sms[0].content
        assert b"tournee.test" in sms[0].content
        assert note["status"] == "sent"
    log = client.get(f"/api/tours/{tid}/notifications", headers=auth).json()
    assert len(log) == 1
    assert len(client.get(f"/api/tours/{tid}/positions", headers=auth).json()) == 1


def test_public_tracking_hides_personal_data(client, auth):
    tour = client.post("/api/tours", json={"start": START, "deliveries": DELIVERIES[:1]}, headers=auth).json()
    r = client.get(f"/api/track/{tour['id']}", params={"t": tour["track_token"]})
    assert r.status_code == 200
    d = r.json()["deliveries"][0]
    assert d["phone"] == "" and d["customer_name"] == ""
    assert client.get(f"/api/track/{tour['id']}", params={"t": "faux"}).status_code == 404
    # Un jeton de suivi ne permet pas d'envoyer des positions ni de lire la tournée complète.
    assert client.get(f"/api/tours/{tour['id']}").status_code == 401
