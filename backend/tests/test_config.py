"""Réglages : valeurs vides du fichier .env, mot de passe des données de démonstration."""

import pytest
from pydantic import SecretStr

from app.core.config import Settings


def test_captcha_disabled_when_keys_are_missing_or_empty() -> None:
    assert not Settings(captcha_api_key=None, captcha_sitekey=None).captcha_enabled
    # `LH_CAPTCHA_API_KEY=` et `LH_CAPTCHA_SITEKEY=` laissés vides dans .env.
    assert not Settings(captcha_api_key=SecretStr(""), captcha_sitekey="").captcha_enabled
    assert not Settings(captcha_api_key=SecretStr("cle"), captcha_sitekey="").captcha_enabled


def test_captcha_enabled_with_both_keys() -> None:
    assert Settings(captcha_api_key=SecretStr("cle"), captcha_sitekey="site").captcha_enabled


def test_seed_password_read_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LH_SEED_PASSWORD", "mot-de-passe-de-test")
    settings = Settings()
    assert settings.seed_password is not None
    assert settings.seed_password.get_secret_value() == "mot-de-passe-de-test"


def test_preview_accepts_the_vercel_deployment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VERCEL_URL", "learnhub-preview-abc123.vercel.app")
    monkeypatch.setenv("VERCEL_BRANCH_URL", "learnhub-preview-git-pr-12.vercel.app")
    settings = Settings(environment="preview", allowed_origins=[])
    assert settings.allowed_origins == [
        "https://learnhub-preview-git-pr-12.vercel.app",
        "https://learnhub-preview-abc123.vercel.app",
    ]
    # Liens des e-mails : adresse stable de la branche.
    assert settings.frontend_url == "https://learnhub-preview-git-pr-12.vercel.app"
    assert settings.is_production_like
    assert settings.effective_tasks_mode == "inline"


def test_preview_keeps_an_explicit_frontend_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VERCEL_URL", "learnhub-preview-abc123.vercel.app")
    settings = Settings(environment="preview", frontend_url="https://apercu.learnhub.test")
    assert settings.frontend_url == "https://apercu.learnhub.test"


def test_vercel_variables_are_ignored_outside_preview(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VERCEL_URL", "learnhub-preview-abc123.vercel.app")
    settings = Settings(environment="staging", allowed_origins=["https://staging.learnhub.test"])
    assert settings.allowed_origins == ["https://staging.learnhub.test"]
    assert settings.effective_tasks_mode == "background"
    assert Settings(environment="staging", tasks_mode="inline").effective_tasks_mode == "inline"


def test_exposed_cookie_uses_host_prefix() -> None:
    assert Settings(environment="production").effective_cookie_name == "__Host-lh_session"
    assert Settings(environment="test").effective_cookie_name == "lh_session"


@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_openapi_and_docs_hidden_when_production_like(
    environment: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Le contrat et la documentation interactive ne sont servis qu'en développement et en test.
    import httpx

    from app import main

    async def status(env: str, path: str) -> int:
        monkeypatch.setattr(main, "get_settings", lambda: Settings(environment=env))
        transport = httpx.ASGITransport(app=main.create_app())
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as client:
            return (await client.get(path)).status_code

    assert await status(environment, "/api/v1/openapi.json") == 404
    assert await status(environment, "/api/v1/docs") == 404
    assert await status("development", "/api/v1/openapi.json") == 200
