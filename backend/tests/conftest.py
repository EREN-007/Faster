import os

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.realtime import ExpoPush, Hub, Notifier, TwilioSms
from app.routing.demo_graph import build_demo_graph

START = {"lat": 46.0880, "lon": -64.7782, "label": "Hôtel de ville"}
DELIVERIES = [
    {"address": "CF Champlain", "lat": 46.0905, "lon": -64.7296, "customer_name": "Alice", "phone": "506-555-0101"},
    {"address": "Université de Moncton", "lat": 46.1044, "lon": -64.7863, "customer_name": "Bruno"},
    {"address": "Riverview", "lat": 46.0614, "lon": -64.8064, "customer_name": "Chloé", "priority": 2},
    {"address": "Aéroport", "lat": 46.1122, "lon": -64.6786},
    {"address": "Parc Centennial", "lat": 46.0868, "lon": -64.8058},
]


class FakeServices:
    """Remplace Twilio et Expo : enregistre les requêtes au lieu de les envoyer."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if "twilio" in request.url.host:
            return httpx.Response(201, json={"sid": "SM123"})
        return httpx.Response(200, json={"data": {"status": "ok", "id": "ticket-1"}})


@pytest.fixture(scope="session")
def demo_graph():
    return build_demo_graph()


@pytest.fixture()
def services():
    return FakeServices()


@pytest.fixture()
def client(tmp_path, demo_graph, services):
    demo_graph.set_traffic({})
    transport = httpx.MockTransport(services.handler)
    ac = httpx.AsyncClient(transport=transport)
    notifier = Notifier(Hub(), TwilioSms("AC1", "tok", "+15065550000", ac), ExpoPush(None, ac), "https://tournee.test")
    # TEST_DATABASE_URL=postgresql://… pour lancer les mêmes tests contre PostgreSQL.
    url = os.getenv("TEST_DATABASE_URL") or f"sqlite:///{tmp_path / 't.db'}"
    if not url.startswith("sqlite"):
        from app import db
        db.Base.metadata.drop_all(db.make_engine(url))
    app = create_app(graph=demo_graph, database_url=url, secret=b"test-secret",
                     notifier=notifier)
    with TestClient(app) as c:
        yield c


def signup(client, email, role="driver", name=None, headers=None):
    r = client.post("/api/auth/register", json={"name": name or email.split("@")[0], "email": email,
                                                 "password": "motdepasse123", "role": role}, headers=headers or {})
    assert r.status_code == 201, r.text
    body = r.json()
    return {"Authorization": f"Bearer {body['token']}"}, body["user"]


@pytest.fixture()
def boss(client):
    """Premier compte = répartiteur."""
    return signup(client, "boss@example.ca")


@pytest.fixture()
def auth(boss):
    return boss[0]
