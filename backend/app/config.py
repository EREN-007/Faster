"""Configuration par variables d'environnement."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    # "internal" (Dijkstra/A* en Python) ou "osrm"
    routing_engine: str = os.getenv("ROUTING_ENGINE", "internal")
    osrm_url: str = os.getenv("OSRM_URL", "http://localhost:5000")
    # Graphe OSM produit par scripts/build_moncton_graph.py ; sinon graphe de démo.
    # Vraie carte du Grand Moncton (OSM), versionnée dans le dépôt ; sinon graphe de démo.
    graph_path: Path = Path(os.getenv("GRAPH_PATH", str(BASE_DIR / "data" / "moncton.graph.json.gz")))
    addresses_path: Path = Path(os.getenv("ADDRESSES_PATH", str(BASE_DIR / "data" / "moncton.addresses.json.gz")))
    database_url: str = os.getenv("DATABASE_URL", f"sqlite:///{BASE_DIR / 'data' / 'livraison.db'}")
    # "local" (hors ligne) ou "nominatim"
    geocoder: str = os.getenv("GEOCODER", "local")
    nominatim_url: str = os.getenv("NOMINATIM_URL", "https://nominatim.openstreetmap.org")
    cors_origins: tuple[str, ...] = tuple(
        o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()
    )
    # Notification « votre livreur arrive dans X minutes »
    notify_minutes: float = float(os.getenv("NOTIFY_MINUTES", "5"))
    max_deliveries: int = int(os.getenv("MAX_DELIVERIES", "50"))
    timezone: str = os.getenv("TZ_NAME", "America/Moncton")
    # Authentification
    jwt_secret_path: Path = Path(os.getenv("JWT_SECRET_PATH", str(BASE_DIR / "data" / ".jwt_secret")))
    allow_signup: bool = os.getenv("ALLOW_SIGNUP", "1") == "1"  # inscription libre des livreurs
    # Circulation en temps réel
    tomtom_api_key: str = os.getenv("TOMTOM_API_KEY", "")
    traffic_refresh_s: float = float(os.getenv("TRAFFIC_REFRESH_S", "120"))
    # Notifications
    public_url: str = os.getenv("PUBLIC_URL", "")  # ex. https://tournee.example.ca (lien de suivi par SMS)
    twilio_sid: str = os.getenv("TWILIO_ACCOUNT_SID", "")
    twilio_token: str = os.getenv("TWILIO_AUTH_TOKEN", "")
    twilio_from: str = os.getenv("TWILIO_FROM", "")
    push_enabled: bool = os.getenv("PUSH_ENABLED", "1") == "1"
    expo_access_token: str = os.getenv("EXPO_ACCESS_TOKEN", "")


settings = Settings()
