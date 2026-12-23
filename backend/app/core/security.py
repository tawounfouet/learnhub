"""Mots de passe (Argon2id), jetons aléatoires et jetons CSRF."""

import base64
import hashlib
import hmac
import secrets
import struct
import time
from functools import lru_cache
from importlib import resources
from urllib.parse import quote

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from starlette.concurrency import run_in_threadpool

from app.core.config import get_settings

PASSWORD_MIN_LENGTH = 12
PASSWORD_MAX_LENGTH = 128

# Paramètres par défaut d'argon2-cffi : Argon2id, conformes aux recommandations OWASP.
_hasher = PasswordHasher()

# Empreinte factice : la vérification prend le même temps qu'un compte existe ou non.
_DUMMY_HASH = _hasher.hash("compte-inexistant-pour-egaliser-le-temps")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


# Argon2id prend environ 100 ms de calcul : appelé directement dans une route asynchrone, il
# bloquerait toutes les autres requêtes du processus pendant ce temps. argon2-cffi libère le GIL,
# le calcul part donc sur un fil du pool d'AnyIO.
async def hash_password_async(password: str) -> str:
    return await run_in_threadpool(hash_password, password)


async def verify_password_async(password_hash: str | None, password: str) -> bool:
    return await run_in_threadpool(verify_password, password_hash, password)


def needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


@lru_cache
def _common_passwords() -> frozenset[str]:
    text = resources.files("app.core").joinpath("common_passwords.txt").read_text(encoding="utf-8")
    return frozenset(line.strip().lower() for line in text.splitlines() if line.strip())


def password_problem(password: str, *, personal: tuple[str, ...] = ()) -> str | None:
    """Renvoie la raison du refus d'un mot de passe, ou `None` s'il est acceptable."""
    if len(password) < PASSWORD_MIN_LENGTH:
        return f"Le mot de passe doit contenir au moins {PASSWORD_MIN_LENGTH} caractères."
    if len(password) > PASSWORD_MAX_LENGTH:
        return f"Le mot de passe ne doit pas dépasser {PASSWORD_MAX_LENGTH} caractères."
    lowered = password.lower()
    if lowered in _common_passwords() or len(set(lowered)) < 4:
        return "Ce mot de passe est trop courant. Choisissez-en un autre."
    for value in personal:
        value = value.lower().strip()
        if len(value) >= 4 and value in lowered:
            return "Le mot de passe ne doit pas contenir votre nom ou votre adresse e-mail."
    return None


def new_token() -> str:
    """Jeton aléatoire de 256 bits, encodé pour une URL ou un cookie."""
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> bytes:
    """Seule l'empreinte des jetons est stockée en base."""
    return hashlib.sha256(token.encode()).digest()


def new_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def totp_code(secret: str, *, at: int | None = None) -> str:
    counter = (int(time.time()) if at is None else at) // 30
    padded = secret + "=" * ((8 - len(secret) % 8) % 8)
    key = base64.b32decode(padded, casefold=True)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{value:06d}"


def totp_matching_step(secret: str, candidate: str, *, at: int | None = None) -> int | None:
    """Pas de temps (compteur RFC 6238) du code accepté, ou None : sert à refuser un rejeu."""
    if len(candidate) != 6 or not candidate.isdigit():
        return None
    moment = int(time.time()) if at is None else at
    matched: int | None = None
    # Les trois fenêtres sont toujours calculées : pas d'écart de temps selon la position du code.
    for drift in (-30, 0, 30):
        if hmac.compare_digest(totp_code(secret, at=moment + drift), candidate):
            matched = (moment + drift) // 30
    return matched


def totp_matches(secret: str, candidate: str, *, at: int | None = None) -> bool:
    return totp_matching_step(secret, candidate, at=at) is not None


def totp_uri(secret: str, email: str) -> str:
    issuer = "LearnHub"
    return (
        f"otpauth://totp/{quote(issuer)}:{quote(email)}?secret={secret}"
        f"&issuer={quote(issuer)}&algorithm=SHA1&digits=6&period=30"
    )


def new_recovery_codes(count: int = 10) -> list[str]:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return [
        "".join(secrets.choice(alphabet) for _ in range(5))
        + "-"
        + "".join(secrets.choice(alphabet) for _ in range(5))
        for _ in range(count)
    ]


def recovery_code_hash(code: str) -> str:
    normalized = code.replace("-", "").replace(" ", "").upper()
    return hashlib.sha256(normalized.encode()).hexdigest()


def csrf_token_for(session_token_hash: bytes) -> str:
    """Jeton CSRF dérivé de la session : rien à stocker, invalide dès que la session change."""
    key = get_settings().secret_key.get_secret_value().encode()
    return hmac.new(key, b"csrf:" + session_token_hash, hashlib.sha256).hexdigest()


def csrf_matches(session_token_hash: bytes, candidate: str | None) -> bool:
    return candidate is not None and hmac.compare_digest(csrf_token_for(session_token_hash), candidate)
