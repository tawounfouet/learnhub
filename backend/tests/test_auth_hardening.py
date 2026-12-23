"""R006-R008 : MFA administrateur, sessions actives et authentification durcie."""

import time
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import totp_code
from app.modules.identity import router
from app.modules.identity.models import User, UserRole, UserSession
from tests.helpers import PASSWORD, csrf, login, register


async def _pending_admin(client: httpx.AsyncClient, db: AsyncSession) -> tuple[dict[str, Any], User]:
    await register(client)
    await db.execute(update(User).values(role=UserRole.ADMIN))
    await db.commit()
    client.cookies.clear()
    response = await client.post(
        "/api/v1/auth/login",
        json={"email": "marie.dupont@example.com", "password": PASSWORD},
    )
    assert response.status_code == 200
    me = response.json()
    assert me["mfaEnrollmentRequired"] is True
    user = (await db.scalars(select(User))).one()
    return me, user


async def test_admin_mfa_enrollment_is_mandatory_and_secret_is_encrypted(
    client: httpx.AsyncClient, db: AsyncSession
) -> None:
    me, user = await _pending_admin(client, db)
    assert (await client.get("/api/v1/admin/users")).status_code == 403

    enrollment = await client.post("/api/v1/auth/mfa/enroll", headers=csrf(me))
    assert enrollment.status_code == 200
    secret = enrollment.json()["secret"]
    assert enrollment.json()["provisioningUri"].startswith("otpauth://totp/")
    await db.refresh(user)
    assert user.mfa_pending_secret_encrypted is not None
    assert secret.encode() not in user.mfa_pending_secret_encrypted

    invalid = await client.post("/api/v1/auth/mfa/enroll/confirm", json={"code": "000000"}, headers=csrf(me))
    assert invalid.status_code == 422
    confirmed = await client.post(
        "/api/v1/auth/mfa/enroll/confirm",
        json={"code": totp_code(secret)},
        headers=csrf(me),
    )
    assert confirmed.status_code == 200
    body = confirmed.json()
    assert len(body["recoveryCodes"]) == 10
    assert body["me"]["mfaEnabled"] is True
    assert body["me"]["mfaRequired"] is False
    assert (await client.get("/api/v1/admin/users")).status_code == 200


async def _enrolled_admin(client: httpx.AsyncClient, db: AsyncSession) -> tuple[str, dict[str, Any]]:
    me, _ = await _pending_admin(client, db)
    secret = (await client.post("/api/v1/auth/mfa/enroll", headers=csrf(me))).json()["secret"]
    confirmed = await client.post(
        "/api/v1/auth/mfa/enroll/confirm", json={"code": totp_code(secret)}, headers=csrf(me)
    )
    assert confirmed.status_code == 200
    return secret, confirmed.json()["me"]


async def _login_pending(client: httpx.AsyncClient) -> dict[str, Any]:
    pending = await client.post(
        "/api/v1/auth/login", json={"email": "marie.dupont@example.com", "password": PASSWORD}
    )
    assert pending.json()["mfaRequired"] is True
    return dict(pending.json())


async def test_totp_code_cannot_be_replayed(client: httpx.AsyncClient, db: AsyncSession) -> None:
    secret, current = await _enrolled_admin(client, db)
    now = int(time.time())
    # Le code d'activation est consommé : il ne valide pas une nouvelle session.
    await client.post("/api/v1/auth/logout", headers=csrf(current))
    pending = await _login_pending(client)
    replayed = await client.post(
        "/api/v1/auth/mfa/verify", json={"code": totp_code(secret, at=now)}, headers=csrf(pending)
    )
    assert replayed.status_code == 422
    # Le pas suivant (dérive tolérée) est accepté une fois, puis refusé à son tour.
    following = totp_code(secret, at=now + 30)
    verified = await client.post("/api/v1/auth/mfa/verify", json={"code": following}, headers=csrf(pending))
    assert verified.status_code == 200
    await client.post("/api/v1/auth/logout", headers=csrf(verified.json()))
    pending = await _login_pending(client)
    again = await client.post("/api/v1/auth/mfa/verify", json={"code": following}, headers=csrf(pending))
    assert again.status_code == 422


async def test_mfa_attempts_are_limited_per_account_across_sessions(
    client: httpx.AsyncClient, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, current = await _enrolled_admin(client, db)
    # 4 essais : la confirmation d'activation en a déjà consommé un.
    monkeypatch.setattr(router, "MFA_USER_LIMIT", 4)
    await client.post("/api/v1/auth/logout", headers=csrf(current))
    statuses = []
    for _ in range(4):
        # Une nouvelle session à chaque essai : la limite par session ne suffit plus.
        client.cookies.clear()
        pending = await _login_pending(client)
        attempt = await client.post("/api/v1/auth/mfa/verify", json={"code": "000000"}, headers=csrf(pending))
        statuses.append(attempt.status_code)
    assert statuses == [422, 422, 422, 429]


async def test_backoffice_refuses_admin_session_without_mfa(
    client: httpx.AsyncClient, db: AsyncSession
) -> None:
    await _pending_admin(client, db)
    assert (await client.get("/api/v1/admin/users")).status_code == 403
    for path in ("/api/internal/db/", "/api/internal/db/user/list"):
        response = await client.get(path, follow_redirects=False)
        assert response.status_code == 302
        assert "/login" in response.headers["location"]


async def test_admin_recovery_code_is_single_use(client: httpx.AsyncClient, db: AsyncSession) -> None:
    me, _ = await _pending_admin(client, db)
    enrollment = await client.post("/api/v1/auth/mfa/enroll", headers=csrf(me))
    secret = enrollment.json()["secret"]
    confirmed = await client.post(
        "/api/v1/auth/mfa/enroll/confirm",
        json={"code": totp_code(secret)},
        headers=csrf(me),
    )
    recovery = confirmed.json()["recoveryCodes"][0]
    current = confirmed.json()["me"]
    await client.post("/api/v1/auth/logout", headers=csrf(current))

    pending = await client.post(
        "/api/v1/auth/login", json={"email": "marie.dupont@example.com", "password": PASSWORD}
    )
    assert pending.json()["mfaRequired"] is True
    verified = await client.post(
        "/api/v1/auth/mfa/verify", json={"code": recovery}, headers=csrf(pending.json())
    )
    assert verified.status_code == 200
    await client.post("/api/v1/auth/logout", headers=csrf(verified.json()))

    pending = await client.post(
        "/api/v1/auth/login", json={"email": "marie.dupont@example.com", "password": PASSWORD}
    )
    reused = await client.post(
        "/api/v1/auth/mfa/verify", json={"code": recovery}, headers=csrf(pending.json())
    )
    assert reused.status_code == 422


async def test_active_sessions_can_be_listed_and_revoked(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await register(client)
    assert (await login(client)).status_code == 200
    sessions = (await client.get("/api/v1/me/sessions")).json()
    assert len(sessions) == 2
    assert sum(item["current"] for item in sessions) == 1
    other = next(item for item in sessions if not item["current"])
    me = (await client.get("/api/v1/me")).json()
    assert (await client.delete(f"/api/v1/me/sessions/{other['id']}", headers=csrf(me))).status_code == 204
    assert len((await client.get("/api/v1/me/sessions")).json()) == 1

    assert (await login(client)).status_code == 200
    me = (await client.get("/api/v1/me")).json()
    assert (await client.delete("/api/v1/me/sessions", headers=csrf(me))).status_code == 204
    remaining = (await client.get("/api/v1/me/sessions")).json()
    assert len(remaining) == 1
    assert remaining[0]["current"] is True
    assert (
        await db.scalar(select(func.count()).select_from(UserSession).where(UserSession.revoked_at.is_(None)))
        == 1
    )

    current = remaining[0]
    response = await client.delete(f"/api/v1/me/sessions/{current['id']}", headers=csrf(me))
    assert response.status_code == 204
    assert (await client.get("/api/v1/me")).status_code == 401


async def test_connected_password_change_keeps_current_session_only(
    client: httpx.AsyncClient, db: AsyncSession
) -> None:
    await register(client)
    assert (await login(client)).status_code == 200
    me = (await client.get("/api/v1/me")).json()
    new_password = "Nouveau-secret-solide-2027!"
    changed = await client.put(
        "/api/v1/me/password",
        json={"currentPassword": PASSWORD, "newPassword": new_password},
        headers=csrf(me),
    )
    assert changed.status_code == 204
    assert (await client.get("/api/v1/me")).status_code == 200
    assert (
        await db.scalar(select(func.count()).select_from(UserSession).where(UserSession.revoked_at.is_(None)))
        == 1
    )

    client.cookies.clear()
    assert (await login(client)).status_code == 401
    assert (await login(client, password=new_password)).status_code == 200
