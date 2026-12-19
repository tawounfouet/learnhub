"""RATE-01..05 : limites partagées entre instances et nettoyage des fenêtres expirées."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.rate_limit import RateLimiter, cleanup_expired_buckets, client_ip
from app.core.rate_limit_models import RateLimitBucket


async def test_two_instances_share_the_same_counter(db: AsyncSession) -> None:
    first = RateLimiter()
    second = RateLimiter()
    await first.hit("login:203.0.113.1", limit=2, window_s=120)
    await second.hit("login:203.0.113.1", limit=2, window_s=120)
    with pytest.raises(ApiError) as error:
        await first.hit("login:203.0.113.1", limit=2, window_s=120)
    assert error.value.status == 429
    assert error.value.headers is not None
    assert int(error.value.headers["Retry-After"]) > 0
    row = (await db.scalars(select(RateLimitBucket))).one()
    assert row.hits == 3
    assert "203.0.113.1" not in row.key_hash


async def test_concurrent_attempts_cannot_exceed_limit() -> None:
    async def attempt(i: int) -> bool:
        try:
            await RateLimiter().hit("register:198.51.100.1", limit=5, window_s=120)
            return True
        except ApiError as exc:
            if exc.status != 429:
                raise
            return False

    accepted = await asyncio.gather(*(attempt(i) for i in range(12)))
    assert accepted.count(True) == 5
    assert accepted.count(False) == 7


async def test_expired_bucket_resets_count(db: AsyncSession) -> None:
    limiter = RateLimiter()
    await limiter.hit("forgot:sample", limit=1, window_s=60)
    bucket = (await db.scalars(select(RateLimitBucket))).one()
    bucket.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db.commit()
    await limiter.hit("forgot:sample", limit=1, window_s=60)
    await db.refresh(bucket)
    assert bucket.hits == 1
    assert bucket.expires_at > datetime.now(UTC)


async def test_cleanup_deletes_expired_not_active(db: AsyncSession) -> None:
    limiter = RateLimiter()
    await limiter.hit("clean:old", limit=2, window_s=60)
    await limiter.hit("clean:young", limit=2, window_s=60)
    buckets = (await db.scalars(select(RateLimitBucket).order_by(RateLimitBucket.key_hash))).all()
    buckets[0].expires_at = datetime.now(UTC) - timedelta(days=2)
    await db.commit()
    assert await cleanup_expired_buckets() == 1
    remaining = (await db.scalars(select(RateLimitBucket))).all()
    assert len(remaining) == 1


def _request(peer: str, forwarded: str) -> Request:
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(b"x-forwarded-for", forwarded.encode())],
            "client": (peer, 443),
        }
    )


def test_forwarded_ip_is_ignored_from_untrusted_peer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.core.rate_limit.get_settings", lambda: Settings(trusted_proxy_cidrs=[]))
    assert client_ip(_request("203.0.113.10", "198.51.100.7")) == "203.0.113.10"


def test_forwarded_ip_uses_first_untrusted_hop(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "app.core.rate_limit.get_settings",
        lambda: Settings(trusted_proxy_cidrs=["10.0.0.0/8", "192.0.2.0/24"]),
    )
    request = _request("10.0.0.4", "198.51.100.7, 192.0.2.8")
    assert client_ip(request) == "198.51.100.7"
