"""Temps réel : diffusion des positions par WebSocket et notifications client."""

from __future__ import annotations

import asyncio
import logging
from collections import defaultdict

from fastapi import WebSocket

log = logging.getLogger("livraison.realtime")


class Hub:
    """Abonnés par tournée (répartiteur, page de suivi client)."""

    def __init__(self) -> None:
        self.watchers: dict[int, set[WebSocket]] = defaultdict(set)
        self.lock = asyncio.Lock()

    async def join(self, tour_id: int, ws: WebSocket) -> None:
        async with self.lock:
            self.watchers[tour_id].add(ws)

    async def leave(self, tour_id: int, ws: WebSocket) -> None:
        async with self.lock:
            self.watchers[tour_id].discard(ws)

    async def broadcast(self, tour_id: int, message: dict, exclude: WebSocket | None = None) -> None:
        dead = []
        for ws in list(self.watchers.get(tour_id, ())):
            if ws is exclude:
                continue
            try:
                await ws.send_json(message)
            except Exception:  # connexion fermée
                dead.append(ws)
        for ws in dead:
            await self.leave(tour_id, ws)


class Notifier:
    """Envoie « Votre livreur arrive dans X minutes ».

    Le prototype journalise le message et le diffuse aux abonnés WebSocket. En
    production, brancher ici Firebase Cloud Messaging ou un SMS (Twilio).
    """

    def __init__(self, hub: Hub) -> None:
        self.hub = hub
        self.sent: list[dict] = []

    async def notify_customer(self, tour_id: int, delivery_id: int, phone: str, minutes: int, lang: str = "fr") -> None:
        text = (
            f"Votre livreur arrive dans {minutes} minute{'s' if minutes > 1 else ''}."
            if lang == "fr"
            else f"Your driver will arrive in {minutes} minute{'s' if minutes > 1 else ''}."
        )
        msg = {"type": "notification", "delivery_id": delivery_id, "phone": phone, "text": text}
        self.sent.append(msg)
        log.info("Notification client (livraison %s, %s) : %s", delivery_id, phone or "sans tél.", text)
        await self.hub.broadcast(tour_id, msg)
