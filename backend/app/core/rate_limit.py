"""Limites de débit atomiques dans PostgreSQL, partagées entre tous les processus.

Pas de clé IP ou utilisateur brute en base : hachage SHA-256 du point d'entrée.
Chaque clé possède une fenêtre fixe à partir de la première tentative ; l'UPSERT
atomique empêche les dépassements concurrents. Le compteur est validé même si
l'action métier échoue.
"""

import hashlib
import ipaddress
import math
from datetime import UTC, datetime, timedelta

from fastapi import Request
from sqlalchemy import case, delete
from sqlalchemy.dialects.postgresql import insert

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.errors import ApiError
from app.core.rate_limit_models import RateLimitBucket


class RateLimiter:
    async def reset(self) -> None:
        """Réinitialisation explicite des quotas (à réserver aux tests)."""
        async with get_sessionmaker()() as db, db.begin():
            await db.execute(delete(RateLimitBucket))

    async def hit(self, key: str, limit: int, window_s: int) -> None:
        if not get_settings().rate_limit_enabled:
            return
        if limit < 1 or window_s < 1:
            raise ValueError("La limite et la fenêtre doivent être positives.")

        now = datetime.now(UTC)
        expires_at = now + timedelta(seconds=window_s)
        digest = hashlib.sha256(key.encode()).hexdigest()
        insert_stmt = insert(RateLimitBucket).values(
            key_hash=digest, hits=1, expires_at=expires_at, updated_at=now
        )
        expired = RateLimitBucket.expires_at <= now
        stmt = insert_stmt.on_conflict_do_update(
            index_elements=[RateLimitBucket.key_hash],
            set_={
                "hits": case((expired, 1), else_=RateLimitBucket.hits + 1),
                "expires_at": case((expired, expires_at), else_=RateLimitBucket.expires_at),
                "updated_at": now,
            },
        ).returning(RateLimitBucket.hits, RateLimitBucket.expires_at)

        async with get_sessionmaker()() as db, db.begin():
            result = (await db.execute(stmt)).one()
            count, window_end = result

        # Lever l'erreur APRES le commit : les tentatives bloquées comptent aussi.
        if count > limit:
            seconds = max(1, math.ceil((window_end - now).total_seconds()))
            raise ApiError(
                "rate_limited",
                429,
                "Trop de tentatives. Réessayez dans quelques instants.",
                headers={"Retry-After": str(seconds)},
            )


async def cleanup_expired_buckets(*, retention: timedelta = timedelta(hours=1)) -> int:
    """Nettoyage périodique hors de la requête ; les enregistrements sont déjà périmés."""
    cutoff = datetime.now(UTC) - retention
    async with get_sessionmaker()() as db, db.begin():
        stmt = (
            delete(RateLimitBucket)
            .where(RateLimitBucket.expires_at < cutoff)
            .returning(RateLimitBucket.key_hash)
        )
        return len((await db.scalars(stmt)).all())


limiter = RateLimiter()


def client_ip(request: Request) -> str:
    """IP du client, sans faire confiance à un en-tête fourni directement par Internet."""
    peer = request.client.host if request.client else "inconnu"
    try:
        peer_ip = ipaddress.ip_address(peer)
        trusted = [ipaddress.ip_network(cidr) for cidr in get_settings().trusted_proxy_cidrs]
    except ValueError:
        return peer
    if not any(peer_ip in network for network in trusted):
        return peer
    forwarded = request.headers.get("x-forwarded-for", "")
    candidates = [part.strip() for part in forwarded.split(",") if part.strip()]
    for candidate in reversed(candidates):
        try:
            address = ipaddress.ip_address(candidate)
        except ValueError:
            continue
        if not any(address in network for network in trusted):
            return str(address)
    return peer
