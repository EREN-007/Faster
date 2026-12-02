"""Authentification : mots de passe (scrypt) et jetons JWT HS256.

Implémentation sans dépendance externe. Pour déléguer à Auth0, Clerk ou Supabase
Auth, il suffit de remplacer ``decode_token`` par une vérification de leur JWT
(clé publique JWKS) et de faire correspondre le ``sub`` à un utilisateur local.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path

TOKEN_TTL_S = 30 * 24 * 3600  # 30 jours : un livreur ne se reconnecte pas chaque matin


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def load_secret(path: Path) -> bytes:
    """``JWT_SECRET`` si défini, sinon une clé générée une fois et gardée sur disque."""
    env = os.getenv("JWT_SECRET")
    if env:
        return env.encode()
    try:
        return path.read_bytes()
    except FileNotFoundError:
        key = secrets.token_bytes(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(key)
        os.chmod(path, 0o600)
        return key


# ------------------------------------------------------------ mots de passe
def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${_b64(salt)}${_b64(h)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, salt, h = stored.split("$")
    except ValueError:
        return False
    if algo != "scrypt":
        return False
    calc = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=2**14, r=8, p=1, dklen=32)
    return hmac.compare_digest(calc, _unb64(h))


# ------------------------------------------------------------------ JWT
class TokenError(ValueError):
    pass


def create_token(secret: bytes, sub: str, role: str, ttl_s: int = TOKEN_TTL_S, **extra) -> str:
    header = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    now = int(time.time())
    payload = _b64(json.dumps({"sub": sub, "role": role, "iat": now, "exp": now + ttl_s, **extra}).encode())
    sig = hmac.new(secret, f"{header}.{payload}".encode(), hashlib.sha256).digest()
    return f"{header}.{payload}.{_b64(sig)}"


def decode_token(secret: bytes, token: str) -> dict:
    try:
        header, payload, sig = token.split(".")
    except ValueError as exc:
        raise TokenError("Jeton mal formé") from exc
    expected = hmac.new(secret, f"{header}.{payload}".encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expected, _unb64(sig)):
        raise TokenError("Signature invalide")
    if json.loads(_unb64(header)).get("alg") != "HS256":
        raise TokenError("Algorithme refusé")
    data = json.loads(_unb64(payload))
    if data.get("exp", 0) < time.time():
        raise TokenError("Jeton expiré")
    return data


# --------------------------------------------- lien de suivi pour le client
def track_token(secret: bytes, tour_id: int) -> str:
    """Jeton court, non expirant, qui donne un accès en lecture au suivi d'une tournée."""
    return _b64(hmac.new(secret, f"track:{tour_id}".encode(), hashlib.sha256).digest()[:12])


def check_track_token(secret: bytes, tour_id: int, token: str) -> bool:
    return hmac.compare_digest(track_token(secret, tour_id), token or "")
