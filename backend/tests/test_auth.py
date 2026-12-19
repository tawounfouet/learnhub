"""Inscription, vérification d'e-mail, connexion, déconnexion, mot de passe oublié."""

import secrets
import threading
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.mail import MemoryMailer
from app.core.rate_limit import limiter
from app.modules.identity.models import EmailToken, User, UserSession, UserStatus
from app.modules.identity.service import utcnow
from tests.helpers import PASSWORD, csrf, last_token, login, register, register_body

# ---------- Inscription ----------


async def test_register_accepts_without_session_and_sends_verification(
    client: httpx.AsyncClient, mailer: MemoryMailer
) -> None:
    response = await client.post(
        "/api/v1/auth/register", json=register_body(email="Marie.Dupont@Example.com")
    )

    assert response.status_code == 202
    assert response.json() == {"accepted": True}
    assert "set-cookie" not in response.headers

    assert len(mailer.outbox) == 1
    assert mailer.outbox[0].to == "marie.dupont@example.com"
    assert "/verify-email?token=" in mailer.outbox[0].text

    assert (await client.get("/api/v1/me")).status_code == 401
    logged = await login(client, email="marie.dupont@example.com")
    assert logged.status_code == 200
    assert logged.json()["role"] == "learner"


async def test_register_does_not_reveal_duplicate_email(client: httpx.AsyncClient) -> None:
    await register(client)
    client.cookies.clear()
    response = await client.post(
        "/api/v1/auth/register", json=register_body(email="MARIE.DUPONT@example.com")
    )

    assert response.status_code == 202
    assert response.json() == {"accepted": True}
    assert "set-cookie" not in response.headers


async def test_register_rejects_weak_passwords(client: httpx.AsyncClient) -> None:
    cases = {
        "court123": "au moins 12",
        "motdepasse123": "trop courant",
        "aaaaaaaaaaaaaaa": "trop courant",
        "Dupont-est-la-2027": "votre nom",
    }
    for password, message in cases.items():
        response = await client.post("/api/v1/auth/register", json=register_body(password=password))
        assert response.status_code == 422, password
        body = response.json()
        assert body["code"] == "validation_error"
        assert body["errors"][0]["field"] == "password"
        assert message in body["detail"], (password, body["detail"])


async def test_register_validates_fields(client: httpx.AsyncClient) -> None:
    response = await client.post(
        "/api/v1/auth/register",
        json=register_body(email="pas-une-adresse", timezone="Mars/Olympus", firstName="  "),
    )

    assert response.status_code == 422
    fields = {error["field"] for error in response.json()["errors"]}
    assert fields == {"email", "timezone", "firstName"}


async def test_register_is_rate_limited_per_ip(client: httpx.AsyncClient) -> None:
    for i in range(5):
        await register(client, email=f"user{i}@example.com")
    response = await client.post("/api/v1/auth/register", json=register_body(email="user9@example.com"))

    assert response.status_code == 429
    assert int(response.headers["retry-after"]) > 0


# ---------- Vérification d'e-mail ----------


async def test_verify_email_with_token_from_email(client: httpx.AsyncClient, mailer: MemoryMailer) -> None:
    await register(client)
    token = last_token(mailer)

    assert (await client.post("/api/v1/auth/verify-email", json={"token": token})).status_code == 204
    assert (await client.get("/api/v1/me")).json()["emailVerified"] is True

    reused = await client.post("/api/v1/auth/verify-email", json={"token": token})
    assert reused.status_code == 422
    assert "déjà été utilisé" in reused.json()["detail"]


async def test_verify_email_rejects_expired_and_unknown_tokens(
    client: httpx.AsyncClient, mailer: MemoryMailer, db: AsyncSession
) -> None:
    await register(client)
    token = last_token(mailer)
    await db.execute(update(EmailToken).values(expires_at=utcnow() - timedelta(minutes=1)))
    await db.commit()

    assert (await client.post("/api/v1/auth/verify-email", json={"token": token})).status_code == 422
    unknown = await client.post("/api/v1/auth/verify-email", json={"token": "x" * 43})
    assert unknown.status_code == 422


async def test_resend_verification_invalidates_previous_link(
    client: httpx.AsyncClient, mailer: MemoryMailer
) -> None:
    me = await register(client)
    first = last_token(mailer)

    assert (await client.post("/api/v1/auth/verify-email/resend", headers=csrf(me))).status_code == 202
    second = last_token(mailer)
    assert second != first

    assert (await client.post("/api/v1/auth/verify-email", json={"token": first})).status_code == 422
    assert (await client.post("/api/v1/auth/verify-email", json={"token": second})).status_code == 204
    already = await client.post("/api/v1/auth/verify-email/resend", headers=csrf(me))
    assert already.status_code == 409


# ---------- Connexion ----------


async def test_login_and_logout(client: httpx.AsyncClient) -> None:
    await register(client)
    client.cookies.clear()
    assert (await client.get("/api/v1/me")).status_code == 401

    response = await login(client, email="MARIE.dupont@example.com")
    assert response.status_code == 200
    me = response.json()
    assert (await client.get("/api/v1/me")).status_code == 200

    logout = await client.post("/api/v1/auth/logout", headers=csrf(me))
    assert logout.status_code == 204
    assert 'lh_session=""' in logout.headers["set-cookie"]
    client.cookies.clear()
    assert (await client.get("/api/v1/me")).status_code == 401


async def test_logout_revokes_the_session_server_side(client: httpx.AsyncClient) -> None:
    """Un cookie volé ne sert plus à rien après la déconnexion."""
    me = await register(client)
    stolen = client.cookies["lh_session"]
    await client.post("/api/v1/auth/logout", headers=csrf(me))

    client.cookies.set("lh_session", stolen, domain="testserver")
    assert (await client.get("/api/v1/me")).status_code == 401


async def test_remember_me_sets_a_persistent_cookie(client: httpx.AsyncClient) -> None:
    await register(client)
    response = await login(client, rememberMe=True)

    assert "Max-Age=2592000" in response.headers["set-cookie"]


async def test_login_rejects_wrong_password_and_unknown_email_identically(client: httpx.AsyncClient) -> None:
    await register(client)
    wrong = await login(client, password="Mauvais-mot-de-passe-99")
    unknown = await login(client, email="inconnu@example.com")

    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    assert wrong.json()["code"] == "invalid_credentials"


async def test_failed_logins_lock_the_account(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await register(client)
    await limiter.reset()  # l'inscription se termine désormais par une connexion séparée dans l'aide de test
    for _ in range(9):
        assert (await login(client, password="Mauvais-mot-de-passe-99")).status_code == 401
    assert await db.scalar(select(User.failed_logins)) == 9  # enregistré malgré l'échec

    assert (await login(client, password="Mauvais-mot-de-passe-99")).status_code == 401
    await limiter.reset()  # isole le verrouillage du compte de la limite par IP

    locked = await login(client)  # même avec le bon mot de passe
    assert locked.status_code == 429
    assert int(locked.headers["retry-after"]) > 800


async def test_login_is_rate_limited_per_ip(client: httpx.AsyncClient) -> None:
    for _ in range(10):
        await login(client, email="personne@example.com")
    assert (await login(client, email="personne@example.com")).status_code == 429


async def test_suspended_account_cannot_log_in_or_use_its_session(
    client: httpx.AsyncClient, db: AsyncSession
) -> None:
    await register(client)
    await db.execute(update(User).values(status=UserStatus.SUSPENDED))
    await db.commit()

    assert (await client.get("/api/v1/me")).json()["code"] == "account_suspended"
    response = await login(client)
    assert response.status_code == 401
    assert response.json()["code"] == "account_suspended"


async def test_idle_session_expires(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await register(client)
    await db.execute(update(UserSession).values(last_seen_at=utcnow() - timedelta(hours=13)))
    await db.commit()

    assert (await client.get("/api/v1/me")).status_code == 401


async def test_remembered_session_survives_a_long_pause(client: httpx.AsyncClient, db: AsyncSession) -> None:
    await register(client)
    client.cookies.clear()
    await login(client, rememberMe=True)
    await db.execute(update(UserSession).values(last_seen_at=utcnow() - timedelta(days=3)))
    await db.commit()

    assert (await client.get("/api/v1/me")).status_code == 200


# ---------- Mot de passe oublié ----------


async def test_forgot_password_does_not_reveal_accounts(
    client: httpx.AsyncClient, mailer: MemoryMailer
) -> None:
    await register(client)
    mailer.outbox.clear()

    unknown = await client.post("/api/v1/auth/password/forgot", json={"email": "inconnu@example.com"})
    known = await client.post("/api/v1/auth/password/forgot", json={"email": "marie.dupont@example.com"})

    assert unknown.status_code == known.status_code == 202
    assert [m.to for m in mailer.outbox] == ["marie.dupont@example.com"]


async def test_password_reset_changes_password_and_closes_sessions(
    client: httpx.AsyncClient, mailer: MemoryMailer
) -> None:
    await register(client)
    old_cookie = client.cookies["lh_session"]
    await client.post("/api/v1/auth/password/forgot", json={"email": "marie.dupont@example.com"})
    token = last_token(mailer)

    new_password = "Pw-" + secrets.token_urlsafe(16)
    response = await client.post(
        "/api/v1/auth/password/reset", json={"token": token, "password": new_password}
    )
    assert response.status_code == 204
    assert mailer.outbox[-1].subject == "Votre mot de passe a été modifié"

    client.cookies.set("lh_session", old_cookie, domain="testserver")
    assert (await client.get("/api/v1/me")).status_code == 401
    assert (await login(client)).status_code == 401
    relogged = await login(client, password=new_password)
    assert relogged.status_code == 200
    assert relogged.json()["emailVerified"] is True  # le lien reçu prouve l'adresse

    again = await client.post("/api/v1/auth/password/reset", json={"token": token, "password": new_password})
    assert again.status_code == 422


async def test_password_reset_applies_password_rules(client: httpx.AsyncClient, mailer: MemoryMailer) -> None:
    await register(client)
    await client.post("/api/v1/auth/password/forgot", json={"email": "marie.dupont@example.com"})
    response = await client.post(
        "/api/v1/auth/password/reset", json={"token": last_token(mailer), "password": "court"}
    )

    assert response.status_code == 422
    assert response.json()["errors"][0]["field"] == "password"
    assert (await login(client, password=PASSWORD)).status_code == 200  # rien n'a changé


async def test_password_hashing_runs_off_the_event_loop(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Argon2id (~100 ms) ne doit pas bloquer les autres requêtes du processus : calcul hors de la
    # boucle d'événements, sur un fil du pool.
    from app.core import security

    threads: list[str] = []
    for name in ("hash_password", "verify_password"):
        original = getattr(security, name)

        def spy(*args: str | None, _original: Any = original) -> Any:
            threads.append(threading.current_thread().name)
            return _original(*args)

        monkeypatch.setattr(security, name, spy)

    await register(client)
    client.cookies.clear()
    assert (await login(client)).status_code == 200
    # Hachage à l'inscription, connexion de l'aide `register`, puis reconnexion explicite.
    assert len(threads) == 3
    assert threading.main_thread().name not in threads
