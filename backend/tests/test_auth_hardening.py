"""R006-R008 : MFA administrateur, sessions actives et authentification durcie."""

from typing import Any

import httpx
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import totp_code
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
