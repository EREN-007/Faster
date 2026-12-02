"""Temps réel et notifications.

* ``Hub`` : diffusion WebSocket (positions, statuts) aux abonnés d'une tournée et au
  tableau de bord du répartiteur.
* ``Notifier`` : envoi réel des notifications.

  - **SMS au client** (Twilio : ``TWILIO_ACCOUNT_SID``, ``TWILIO_AUTH_TOKEN``,
    ``TWILIO_FROM``) : « Votre livreur arrive dans 5 minutes » + lien de suivi.
  - **Push au livreur** (Expo Push, qui relaie vers Firebase Cloud Messaging et APNs ;
    ``EXPO_ACCESS_TOKEN`` facultatif) : nouvelle tournée assignée, recalcul.

  Sans configuration, les messages sont journalisés et marqués ``skipped`` : le
  reste de l'application fonctionne normalement.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections import defaultdict
from dataclasses import dataclass

import httpx
from fastapi import WebSocket

log = logging.getLogger("livraison.realtime")

ALL_TOURS = 0  # canal du tableau de bord : reçoit les messages de toutes les tournées


class Hub:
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
        targets = set(self.watchers.get(tour_id, ())) | set(self.watchers.get(ALL_TOURS, ()))
        dead = []
        for ws in targets:
            if ws is exclude:
                continue
            try:
                await ws.send_json({**message, "tour_id": tour_id})
            except Exception:  # connexion fermée
                dead.append(ws)
        for ws in dead:
            for key in (tour_id, ALL_TOURS):
                await self.leave(key, ws)


def normalize_phone(phone: str, default_country: str = "1") -> str | None:
    """Numéro au format E.164 (+15065550101). Les numéros du N.-B. ont 10 chiffres."""
    if not phone:
        return None
    plus = phone.strip().startswith("+")
    digits = re.sub(r"\D", "", phone)
    if plus and 8 <= len(digits) <= 15:
        return "+" + digits
    if len(digits) == 10:
        return f"+{default_country}{digits}"
    if len(digits) == 11 and digits.startswith(default_country):
        return "+" + digits
    return None


@dataclass
class SendResult:
    channel: str       # sms | push | log
    status: str        # sent | failed | skipped
    detail: str = ""


class TwilioSms:
    def __init__(self, sid: str, token: str, sender: str, client: httpx.AsyncClient | None = None) -> None:
        self.sid, self.token, self.sender = sid, token, sender
        self.client = client or httpx.AsyncClient(timeout=10.0)

    async def send(self, to: str, body: str) -> SendResult:
        r = await self.client.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{self.sid}/Messages.json",
            data={"To": to, "From": self.sender, "Body": body},
            auth=(self.sid, self.token),
        )
        if r.status_code >= 400:
            return SendResult("sms", "failed", f"{r.status_code} {r.text[:200]}")
        return SendResult("sms", "sent", r.json().get("sid", ""))


class ExpoPush:
    URL = "https://exp.host/--/api/v2/push/send"

    def __init__(self, access_token: str | None = None, client: httpx.AsyncClient | None = None) -> None:
        self.access_token = access_token
        self.client = client or httpx.AsyncClient(timeout=10.0)

    async def send(self, push_token: str, title: str, body: str, data: dict | None = None) -> SendResult:
        headers = {"Accept": "application/json"}
        if self.access_token:
            headers["Authorization"] = f"Bearer {self.access_token}"
        r = await self.client.post(
            self.URL,
            json={"to": push_token, "title": title, "body": body, "data": data or {}, "sound": "default", "priority": "high"},
            headers=headers,
        )
        if r.status_code >= 400:
            return SendResult("push", "failed", f"{r.status_code} {r.text[:200]}")
        ticket = (r.json().get("data") or {})
        if isinstance(ticket, list):
            ticket = ticket[0] if ticket else {}
        if ticket.get("status") == "error":
            return SendResult("push", "failed", ticket.get("message", ""))
        return SendResult("push", "sent", ticket.get("id", ""))


class Notifier:
    def __init__(self, hub: Hub, sms: TwilioSms | None = None, push: ExpoPush | None = None,
                 public_url: str = "") -> None:
        self.hub = hub
        self.sms = sms
        self.push = push
        self.public_url = public_url.rstrip("/")
        self.sent: list[dict] = []  # historique en mémoire (aussi enregistré en base par l'appelant)

    @staticmethod
    def eta_text(minutes: int, track_url: str = "") -> str:
        s = "s" if minutes > 1 else ""
        text = f"Votre livreur arrive dans {minutes} minute{s}. / Your driver will arrive in {minutes} minute{s}."
        return f"{text} {track_url}".strip()

    async def customer_eta(self, tour_id: int, delivery_id: int, phone: str, minutes: int, track_path: str = "") -> SendResult:
        url = f"{self.public_url}{track_path}" if self.public_url and track_path else ""
        text = self.eta_text(minutes, url)
        to = normalize_phone(phone)
        if self.sms is None or to is None:
            res = SendResult("log", "skipped", "Twilio non configuré" if self.sms is None else "numéro invalide")
            log.info("Notification client (livraison %s, %s) : %s", delivery_id, phone or "sans tél.", text)
        else:
            try:
                res = await self.sms.send(to, text)
            except httpx.HTTPError as exc:
                res = SendResult("sms", "failed", str(exc))
        msg = {"type": "notification", "delivery_id": delivery_id, "phone": phone, "text": text,
               "channel": res.channel, "status": res.status}
        self.sent.append(msg)
        await self.hub.broadcast(tour_id, msg)
        return res

    async def driver(self, push_token: str | None, title: str, body: str, data: dict | None = None) -> SendResult:
        if self.push is None or not push_token:
            log.info("Push livreur (%s) : %s — %s", "sans jeton" if not push_token else "Expo non configuré", title, body)
            return SendResult("log", "skipped", "pas de jeton push" if not push_token else "push désactivé")
        try:
            return await self.push.send(push_token, title, body, data)
        except httpx.HTTPError as exc:
            return SendResult("push", "failed", str(exc))
