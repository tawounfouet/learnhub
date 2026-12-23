"""Compte : /me, préférences, export, suppression, protections CSRF."""

import asyncio
import hashlib
import uuid
from datetime import timedelta

import httpx
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_sessionmaker
from app.core.errors import ApiError
from app.core.ids import new_id
from app.modules.identity import service
from app.modules.identity.models import User, UserRole, UserSession
from tests.helpers import PASSWORD, csrf, login, register, register_body


async def test_unauthenticated_requests_get_a_problem_document(client: httpx.AsyncClient) -> None:
    response = await client.get("/api/v1/me")

    assert response.status_code == 401
    assert response.headers["content-type"] == "application/problem+json"
    body = response.json()
    assert body["code"] == "unauthenticated"
    assert body["type"].endswith("/unauthenticated")
    assert body["status"] == 401


async def test_writes_require_the_csrf_token(client: httpx.AsyncClient) -> None:
    me = await register(client)

    missing = await client.patch("/api/v1/me", json={"bio": "Bonjour"})
    wrong = await client.patch("/api/v1/me", json={"bio": "Bonjour"}, headers={"X-CSRF-Token": "0" * 64})
    ok = await client.patch("/api/v1/me", json={"bio": "Bonjour"}, headers=csrf(me))

    assert missing.status_code == wrong.status_code == 403
    assert missing.json()["code"] == "csrf_failed"
    assert ok.status_code == 200


async def test_csrf_token_changes_with_the_session(client: httpx.AsyncClient) -> None:
    first = await register(client)
    client.cookies.clear()
    second = (await login(client)).json()

    assert first["csrfToken"] != second["csrfToken"]
    stale = await client.patch("/api/v1/me", json={"bio": "x"}, headers=csrf(first))
    assert stale.status_code == 403


async def test_cross_origin_writes_are_refused(client: httpx.AsyncClient) -> None:
    evil = await client.post(
        "/api/v1/auth/register", json=register_body(), headers={"Origin": "https://evil.example"}
    )
    allowed = await client.post(
        "/api/v1/auth/register", json=register_body(), headers={"Origin": "https://app.learnhub.test"}
    )

    assert evil.status_code == 403
    assert evil.json()["code"] == "csrf_failed"
    assert allowed.status_code == 202


async def test_update_profile(client: httpx.AsyncClient) -> None:
    me = await register(client)
    response = await client.patch(
        "/api/v1/me",
        json={
            "firstName": " Marie-Claire ",
            "bio": "Data engineer.",
            "location": "Lyon",
            "interests": ["Python", "SQL"],
            "timezone": "America/Montreal",
        },
        headers=csrf(me),
    )

    assert response.status_code == 200
    updated = response.json()
    assert updated["firstName"] == "Marie-Claire"
    assert updated["lastName"] == "Dupont"
    assert updated["interests"] == ["Python", "SQL"]
    assert updated["timezone"] == "America/Montreal"


async def test_update_profile_rejects_invalid_values(client: httpx.AsyncClient) -> None:
    me = await register(client)

    for body in (
        {"timezone": "Nowhere/City"},
        {"firstName": None},
        {"interests": [f"sujet {i}" for i in range(11)]},
        {"role": "admin"},  # le rôle ne se change jamais par ce biais
    ):
        response = await client.patch("/api/v1/me", json=body, headers=csrf(me))
        assert response.status_code == 422, body

    assert (await client.get("/api/v1/me")).json()["role"] == "learner"


async def test_update_preferences(client: httpx.AsyncClient) -> None:
    me = await register(client)
    prefs = {"courseUpdates": False, "learningReminders": True, "promotions": True, "newsletter": False}

    response = await client.put("/api/v1/me/preferences", json=prefs, headers=csrf(me))

    assert response.status_code == 200
    # `mentoring` absent de la requête : la valeur par défaut est conservée.
    expected = {**prefs, "mentoring": True}
    assert response.json()["preferences"] == expected
    assert (await client.get("/api/v1/me")).json()["preferences"] == expected


async def test_export_contains_profile_and_sessions(client: httpx.AsyncClient) -> None:
    await register(client)
    client.cookies.clear()
    await login(client)

    export = (await client.get("/api/v1/me/export")).json()

    assert export["profile"]["email"] == "marie.dupont@example.com"
    assert "csrfToken" not in export["profile"]
    assert len(export["sessions"]) == 2
    assert [s["current"] for s in export["sessions"]] == [True, False]


async def test_delete_account_anonymizes_and_frees_the_email(
    client: httpx.AsyncClient, db: AsyncSession
) -> None:
    me = await register(client)

    wrong = await client.request(
        "DELETE", "/api/v1/me", json={"password": "pas-le-bon-mdp-1"}, headers=csrf(me)
    )
    assert wrong.status_code == 403  # la session reste valide
    assert wrong.json()["code"] == "invalid_password"
    assert (await client.get("/api/v1/me")).status_code == 200

    deleted = await client.request("DELETE", "/api/v1/me", json={"password": PASSWORD}, headers=csrf(me))
    assert deleted.status_code == 204

    user = await db.scalar(select(User))
    assert user is not None
    assert user.first_name == "Utilisateur"
    assert user.email.endswith("@anonyme.invalid")
    assert user.password_hash is None
    assert user.anonymized_at is not None

    client.cookies.clear()
    assert (await login(client)).status_code == 401
    assert (await client.post("/api/v1/auth/register", json=register_body())).status_code == 202


async def test_last_admin_cannot_delete_their_account(client: httpx.AsyncClient, db: AsyncSession) -> None:
    me = await register(client)
    await db.execute(update(User).values(role=UserRole.ADMIN))
    await db.commit()

    response = await client.request("DELETE", "/api/v1/me", json={"password": PASSWORD}, headers=csrf(me))

    assert response.status_code == 409
    assert response.json()["code"] == "last_admin"


async def test_health(client: httpx.AsyncClient) -> None:
    response = await client.get("/api/v1/health")
    assert response.json() == {"status": "ok"}


async def test_export_contains_all_101_plus_sessions(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await register(client)
    user = await db.scalar(select(User).where(User.email == "marie.dupont@example.com"))
    assert user is not None
    now = service.utcnow()
    db.add_all(
        [
            UserSession(
                user_id=user.id,
                token_hash=hashlib.sha256(str(i).encode()).digest(),
                remember=False,
                created_at=now,
                last_seen_at=now,
                expires_at=now + timedelta(hours=1),
            )
            for i in range(120)
        ]
    )
    await db.commit()
    response = await client.get("/api/v1/me/export")
    assert response.status_code == 200
    assert len(response.json()["sessions"]) == 121


async def test_simultaneous_admin_deletions_keep_one_admin(db: AsyncSession) -> None:
    # Deux transactions indépendantes permettent de reproduire la course.
    first, second = new_id(), new_id()
    db.add_all(
        [
            User(
                id=first,
                email="first-admin@example.com",
                first_name="A",
                last_name="Admin",
                role=UserRole.ADMIN,
            ),
            User(
                id=second,
                email="second-admin@example.com",
                first_name="B",
                last_name="Admin",
                role=UserRole.ADMIN,
            ),
        ]
    )
    await db.commit()

    async def delete_admin(user_id: uuid.UUID) -> int:
        async with get_sessionmaker()() as session, session.begin():
            user = await session.get(User, user_id)
            assert user is not None
            try:
                await service.ensure_not_last_admin(session, user)
            except ApiError as exc:
                return exc.status
            await service.anonymize(session, user)
        return 204

    results = await asyncio.gather(delete_admin(first), delete_admin(second))
    assert sorted(results) == [204, 409]
    remaining = (
        await db.scalars(select(User).where(User.role == UserRole.ADMIN, User.anonymized_at.is_(None)))
    ).all()
    assert len(remaining) == 1
