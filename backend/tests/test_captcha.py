"""LFS-RM-001 : CAPTCHA fail-closed et configuration obligatoire en environnement exposé."""

from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.captcha import verify_captcha
from app.core.config import get_settings
from app.core.errors import ApiError
from app.modules.identity.models import User


@pytest.fixture
def captcha_configured(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("LH_CAPTCHA_API_KEY", "cle-de-test")
    monkeypatch.setenv("LH_CAPTCHA_SITEKEY", "site-de-test")
    # Les environnements exposés exigent aussi la clé distincte de l'outbox.
    monkeypatch.setenv(
        "LH_OUTBOX_ENCRYPTION_KEY",
        "outbox-test-encryption-key-at-least-32-characters",
    )
    monkeypatch.setenv("LH_MFA_ENCRYPTION_KEY", "mfa-test-encryption-key-at-least-32-characters")
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


REAL_ASYNC_CLIENT = httpx.AsyncClient


def _mock_provider(monkeypatch: pytest.MonkeyPatch, result: httpx.Response | Exception) -> None:
    def fake_client(**kwargs: Any) -> httpx.AsyncClient:
        def handler(request: httpx.Request) -> httpx.Response:
            assert request.headers["X-API-Key"] == "cle-de-test"
            if isinstance(result, Exception):
                raise result
            return result

        return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr("app.core.captcha.httpx.AsyncClient", fake_client)


def test_production_requires_captcha_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LH_ENVIRONMENT", "production")
    monkeypatch.setenv("LH_SECRET_KEY", "a-production-secret-with-at-least-32-chars")
    monkeypatch.delenv("LH_CAPTCHA_API_KEY", raising=False)
    monkeypatch.delenv("LH_CAPTCHA_SITEKEY", raising=False)
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="LH_CAPTCHA_API_KEY"):
            get_settings()
    finally:
        get_settings.cache_clear()


def test_staging_requires_captcha_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LH_ENVIRONMENT", "staging")
    monkeypatch.setenv("LH_SECRET_KEY", "a-staging-secret-with-at-least-32-chars")
    monkeypatch.delenv("LH_CAPTCHA_API_KEY", raising=False)
    monkeypatch.delenv("LH_CAPTCHA_SITEKEY", raising=False)
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="LH_CAPTCHA_API_KEY"):
            get_settings()
    finally:
        get_settings.cache_clear()


async def test_preview_runs_without_captcha(monkeypatch: pytest.MonkeyPatch) -> None:
    """Aperçus Vercel : réservés à l'équipe, sans CAPTCHA ; la clé de l'outbox reste exigée."""
    monkeypatch.setenv("LH_ENVIRONMENT", "preview")
    monkeypatch.setenv("LH_SECRET_KEY", "a-preview-secret-with-at-least-32-chars")
    monkeypatch.delenv("LH_CAPTCHA_API_KEY", raising=False)
    monkeypatch.delenv("LH_CAPTCHA_SITEKEY", raising=False)
    monkeypatch.delenv("LH_OUTBOX_ENCRYPTION_KEY", raising=False)
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="LH_OUTBOX_ENCRYPTION_KEY"):
            get_settings()
        monkeypatch.setenv("LH_OUTBOX_ENCRYPTION_KEY", "an-outbox-key-for-tests-with-32-chars")
        monkeypatch.setenv("LH_MFA_ENCRYPTION_KEY", "a-mfa-key-for-tests-with-at-least-32-chars")
        get_settings.cache_clear()
        assert not get_settings().captcha_required
        await verify_captcha(None)
    finally:
        get_settings.cache_clear()


@pytest.mark.usefixtures("captcha_configured")
@pytest.mark.parametrize("env", ["staging", "production"])
def test_exposed_environment_can_boot_with_keys(monkeypatch: pytest.MonkeyPatch, env: str) -> None:
    monkeypatch.setenv("LH_ENVIRONMENT", env)
    monkeypatch.setenv("LH_SECRET_KEY", "a-production-secret-with-at-least-32-chars")
    get_settings.cache_clear()
    try:
        # Le stockage des fichiers (R2) est lui aussi obligatoire en recette et en production.
        with pytest.raises(RuntimeError, match="LH_S3_ENDPOINT"):
            get_settings()
        monkeypatch.setenv("LH_S3_ENDPOINT", "https://compte.r2.cloudflarestorage.com")
        monkeypatch.setenv("LH_S3_ACCESS_KEY", "cle-de-test")
        monkeypatch.setenv("LH_S3_SECRET_KEY", "secret-de-test")
        get_settings.cache_clear()
        # Les paiements (Stripe) aussi.
        with pytest.raises(RuntimeError, match="LH_STRIPE_SECRET_KEY"):
            get_settings()
        monkeypatch.setenv(
            "LH_STRIPE_SECRET_KEY", "sk_live_factice" if env == "production" else "sk_test_factice"
        )
        monkeypatch.setenv("LH_STRIPE_WEBHOOK_SECRET", "whsec_factice")
        get_settings.cache_clear()
        assert get_settings().captcha_enabled
        assert get_settings().storage_enabled
        assert get_settings().payments_mode == "stripe"
    finally:
        get_settings.cache_clear()


@pytest.mark.usefixtures("captcha_configured")
async def test_valid_and_invalid_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_provider(monkeypatch, httpx.Response(200, json={"success": True}))
    await verify_captcha("valid-token")
    _mock_provider(monkeypatch, httpx.Response(200, json={"success": False}))
    with pytest.raises(ApiError) as error:
        await verify_captcha("invalid-token")
    assert error.value.status == 422


@pytest.mark.usefixtures("captcha_configured")
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(503),
        httpx.Response(429),
        httpx.Response(200, text="ceci n'est pas du JSON"),
        httpx.Response(200, json={"unexpected": True}),
        httpx.ConnectError("DNS unavailable"),
        httpx.ReadTimeout("Provider timeout"),
    ],
)
async def test_provider_failure_never_bypasses_captcha(
    monkeypatch: pytest.MonkeyPatch, response: httpx.Response | Exception
) -> None:
    _mock_provider(monkeypatch, response)
    with pytest.raises(ApiError) as error:
        await verify_captcha("token")
    assert error.value.status == 503
    assert error.value.code == "captcha_unavailable"
    assert error.value.headers == {"Retry-After": "30"}


@pytest.mark.usefixtures("captcha_configured")
async def test_registration_is_not_saved_if_provider_fails(
    monkeypatch: pytest.MonkeyPatch, client: httpx.AsyncClient, db: AsyncSession
) -> None:
    _mock_provider(monkeypatch, httpx.Response(503))
    response = await client.post(
        "/api/v1/auth/register",
        json={
            "firstName": "Marie",
            "lastName": "Test",
            "email": "marie-captcha@example.com",
            "password": "un-mot-de-passe-vraiment-solide-2026",
            "captchaToken": "token",
        },
    )
    assert response.status_code == 503
    assert response.json()["code"] == "captcha_unavailable"
    assert await db.scalar(select(User).where(User.email == "marie-captcha@example.com")) is None


async def test_development_without_captcha_is_explicitly_allowed() -> None:
    assert not get_settings().captcha_enabled
    await verify_captcha(None)


def test_live_stripe_key_refused_outside_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LH_STRIPE_SECRET_KEY", "sk_live_factice")
    monkeypatch.setenv("LH_STRIPE_WEBHOOK_SECRET", "whsec_factice")
    get_settings.cache_clear()
    try:
        with pytest.raises(RuntimeError, match="clé de test"):
            get_settings()
    finally:
        get_settings.cache_clear()


async def test_public_captcha_config(monkeypatch: pytest.MonkeyPatch, client: httpx.AsyncClient) -> None:
    # Sans clés : aucun widget à afficher.
    response = await client.get("/api/v1/auth/captcha")
    assert response.status_code == 200
    assert response.json() == {"sitekey": None, "endpoint": "global"}
    # Clés présentes : la clé de site (publique) est exposée, jamais la clé d'API.
    monkeypatch.setenv("LH_CAPTCHA_API_KEY", "cle-de-test")
    monkeypatch.setenv("LH_CAPTCHA_SITEKEY", "site-de-test")
    monkeypatch.setenv("LH_CAPTCHA_VERIFY_URL", "https://eu.frcapi.com/api/v2/captcha/siteverify")
    get_settings.cache_clear()
    try:
        response = await client.get("/api/v1/auth/captcha")
    finally:
        get_settings.cache_clear()
    assert response.json() == {"sitekey": "site-de-test", "endpoint": "eu"}
    assert "cle-de-test" not in response.text
