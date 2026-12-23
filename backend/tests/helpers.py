"""Aides communes aux tests de l'API."""

import asyncio
import re
import secrets
import time
from typing import Any

import httpx

from app.core.mail import MemoryMailer
from app.core.security import totp_code

# Généré à chaque session de tests : aucun mot de passe en clair dans le dépôt.
PASSWORD = "Pw-" + secrets.token_urlsafe(16)
_MFA_SECRETS: dict[str, str] = {}
_MFA_LAST_STEP: dict[str, int] = {}


def register_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "firstName": "Marie",
        "lastName": "Dupont",
        "email": "marie.dupont@example.com",
        "password": PASSWORD,
        "timezone": "Europe/Paris",
    }
    body.update(overrides)
    return body


async def register(client: httpx.AsyncClient, **overrides: Any) -> dict[str, Any]:
    response = await client.post("/api/v1/auth/register", json=register_body(**overrides))
    assert response.status_code == 202, response.text
    login_response = await login(
        client,
        email=str(overrides.get("email", "marie.dupont@example.com")).lower(),
        password=str(overrides.get("password", PASSWORD)),
    )
    assert login_response.status_code == 200, login_response.text
    data: dict[str, Any] = login_response.json()
    return data


async def _fresh_totp(email: str, secret: str) -> str:
    """Code TOTP jamais présenté pour ce compte : l'API refuse le rejeu d'un pas déjà consommé."""
    last = _MFA_LAST_STEP.get(email)
    now = int(time.time())
    for at in (now, now + 30):  # la dérive d'un pas en avant est tolérée par l'API
        if last is None or at // 30 > last:
            _MFA_LAST_STEP[email] = at // 30
            return totp_code(secret, at=at)
    await asyncio.sleep(30 - now % 30 + 0.1)
    return await _fresh_totp(email, secret)


async def login(
    client: httpx.AsyncClient, email: str = "marie.dupont@example.com", password: str = PASSWORD, **extra: Any
) -> httpx.Response:
    normalized = email.lower()
    response = await client.post("/api/v1/auth/login", json={"email": email, "password": password, **extra})
    if response.status_code != 200:
        return response
    me = response.json()
    if me.get("mfaEnrollmentRequired"):
        headers = csrf(me)
        enrollment = await client.post("/api/v1/auth/mfa/enroll", headers=headers)
        assert enrollment.status_code == 200, enrollment.text
        secret = enrollment.json()["secret"]
        _MFA_SECRETS[normalized] = secret
        _MFA_LAST_STEP.pop(normalized, None)
        confirmed = await client.post(
            "/api/v1/auth/mfa/enroll/confirm",
            json={"code": await _fresh_totp(normalized, secret)},
            headers=headers,
        )
        assert confirmed.status_code == 200, confirmed.text
        return await client.get("/api/v1/me")
    if me.get("mfaRequired"):
        secret = _MFA_SECRETS[normalized]
        verified = await client.post(
            "/api/v1/auth/mfa/verify", json={"code": await _fresh_totp(normalized, secret)}, headers=csrf(me)
        )
        assert verified.status_code == 200, verified.text
        return verified
    return response


def last_token(mailer: MemoryMailer) -> str:
    match = re.search(r"token=([\w-]+)", mailer.outbox[-1].text)
    assert match, mailer.outbox[-1].text
    return match.group(1)


def csrf(me: dict[str, Any]) -> dict[str, str]:
    return {"X-CSRF-Token": me["csrfToken"]}
