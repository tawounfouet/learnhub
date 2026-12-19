"""Jalon J4, lot 2 : achat des cours payants (Stripe Checkout), webhook idempotent, remboursements."""

import hashlib
import hmac
import json
import secrets
import time
import uuid
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import payments as payments_module
from app.core.config import get_settings
from app.core.payments import CheckoutRequest, PaymentGateway, StripeGateway
from app.modules.admin.models import AuditLog
from app.modules.catalog.models import Course
from app.modules.community.models import CourseReview
from app.modules.identity.models import User
from app.modules.learning.models import Certificate, Enrollment, EnrollmentStatus
from app.modules.notifications.models import Notification
from app.modules.payments.models import Payment, PaymentStatus
from app.modules.payments.service import purge_pending
from app.scripts.seed import seed_database
from tests.helpers import csrf, login

SEED_PASSWORD = "Pw-" + secrets.token_urlsafe(16)
LEARNER = "marie.dupont@example.com"
INSTRUCTOR = "jean.martin@example.com"
ADMIN = "camille.laurent@example.com"
PAID = "ml-fondamentaux"
FREE = "python-data-science"


@pytest.fixture
async def seeded(db: AsyncSession) -> None:
    await seed_database(db, SEED_PASSWORD)
    await db.commit()


@pytest.fixture
def webhook_secret(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """Secret de signature des webhooks, généré pour le test (la passerelle reste simulée)."""
    secret = "whsec_" + secrets.token_hex(16)
    monkeypatch.setenv("LH_STRIPE_WEBHOOK_SECRET", secret)
    get_settings.cache_clear()
    yield secret
    get_settings.cache_clear()


class FakeStripe(PaymentGateway):
    """Passerelle « Stripe » sans réseau : enregistre les appels, ne rembourse qu'au webhook."""

    def __init__(self) -> None:
        self.refunds: list[tuple[str, str]] = []

    async def refund(self, payment_intent_id: str, *, reference: str, reason: str) -> None:
        self.refunds.append((payment_intent_id, reason))


@pytest.fixture
def fake_stripe(monkeypatch: pytest.MonkeyPatch) -> FakeStripe:
    fake = FakeStripe()
    monkeypatch.setattr(payments_module, "_gateway", lambda: fake)
    return fake


async def _as(client: httpx.AsyncClient, email: str) -> dict[str, str]:
    client.cookies.clear()
    response = await login(client, email, SEED_PASSWORD)
    assert response.status_code == 200, response.text
    return csrf(response.json())


async def _course(db: AsyncSession, slug: str) -> Course:
    course = await db.scalar(select(Course).where(Course.slug == slug))
    assert course is not None
    return course


async def _user(db: AsyncSession, email: str) -> User:
    user = await db.scalar(select(User).where(User.email == email))
    assert user is not None
    return user


def _signed(
    secret: str, event: dict[str, Any], *, timestamp: int | None = None
) -> tuple[bytes, dict[str, str]]:
    payload = json.dumps(event).encode()
    moment = timestamp or int(time.time())
    digest = hmac.new(secret.encode(), f"{moment}.".encode() + payload, hashlib.sha256).hexdigest()
    return payload, {"Stripe-Signature": f"t={moment},v1={digest}", "Content-Type": "application/json"}


def _event(kind: str, obj: dict[str, Any]) -> dict[str, Any]:
    return {"id": f"evt_{secrets.token_hex(8)}", "type": kind, "data": {"object": obj}}


async def _post_event(client: httpx.AsyncClient, secret: str, event: dict[str, Any]) -> httpx.Response:
    payload, headers = _signed(secret, event)
    client.cookies.clear()
    return await client.post("/api/v1/webhooks/stripe", content=payload, headers=headers)


async def _checkout(client: httpx.AsyncClient, db: AsyncSession, slug: str = PAID) -> dict[str, Any]:
    headers = await _as(client, LEARNER)
    course = await _course(db, slug)
    response = await client.post(
        f"/api/v1/courses/{course.id}/checkout", json={"withdrawalWaiver": True}, headers=headers
    )
    assert response.status_code == 201, response.text
    data: dict[str, Any] = response.json()
    return data


@pytest.mark.usefixtures("seeded")
async def test_checkout_rules(client: httpx.AsyncClient, db: AsyncSession) -> None:
    headers = await _as(client, LEARNER)
    paid, free = await _course(db, PAID), await _course(db, FREE)

    response = await client.post(f"/api/v1/courses/{paid.id}/checkout", json={}, headers=headers)
    assert response.status_code == 422
    assert response.json()["code"] == "withdrawal_waiver_required"
    response = await client.post(
        f"/api/v1/courses/{free.id}/checkout", json={"withdrawalWaiver": True}, headers=headers
    )
    assert response.status_code == 422
    response = await client.post(
        f"/api/v1/courses/{uuid.uuid4()}/checkout", json={"withdrawalWaiver": True}, headers=headers
    )
    assert response.status_code == 404

    # Ouverture du paiement : une ligne en attente, aucune inscription.
    data = await _checkout(client, db)
    assert data["checkoutUrl"] == f"/api/v1/dev/checkout/{data['sessionId']}"
    payment = await db.scalar(select(Payment).where(Payment.stripe_session_id == data["sessionId"]))
    assert payment is not None
    assert payment.status is PaymentStatus.PENDING
    assert payment.amount_cents == paid.price_cents
    assert payment.withdrawal_waived_at is not None
    learner = await _user(db, LEARNER)
    assert (
        await db.scalar(
            select(Enrollment).where(Enrollment.user_id == learner.id, Enrollment.course_id == paid.id)
        )
        is None
    )


@pytest.mark.usefixtures("seeded")
async def test_simulated_payment_enrolls_once(client: httpx.AsyncClient, db: AsyncSession) -> None:
    data = await _checkout(client, db)
    response = await client.get(data["checkoutUrl"], follow_redirects=False)
    assert response.status_code == 303
    assert response.headers["location"] == f"/courses/{PAID}?checkout=success"
    # Rejouer la validation ne crée rien de plus.
    assert (await client.get(data["checkoutUrl"], follow_redirects=False)).status_code == 303

    learner, course = await _user(db, LEARNER), await _course(db, PAID)
    payment = await db.scalar(select(Payment).where(Payment.stripe_session_id == data["sessionId"]))
    assert payment is not None
    await db.refresh(payment)
    assert payment.status is PaymentStatus.PAID
    assert payment.tax_cents == round(payment.amount_cents * 20 / 120)
    assert payment.country == "FR"
    enrollment = await db.scalar(
        select(Enrollment).where(Enrollment.user_id == learner.id, Enrollment.course_id == course.id)
    )
    assert enrollment is not None
    assert enrollment.status is EnrollmentStatus.ACTIVE
    titles = list(await db.scalars(select(Notification.title).where(Notification.user_id == learner.id)))
    assert titles.count("Paiement confirmé") == 1

    # Déjà inscrit : plus de paiement possible ; le cours est accessible.
    headers = await _as(client, LEARNER)
    response = await client.post(
        f"/api/v1/courses/{course.id}/checkout", json={"withdrawalWaiver": True}, headers=headers
    )
    assert response.status_code == 409
    detail = (await client.get(f"/api/v1/courses/{PAID}")).json()
    assert detail["enrollment"]["status"] == "active"

    # Revenu du formateur : achat compté hors taxes.
    await _as(client, INSTRUCTOR)
    courses = (await client.get("/api/v1/instructor/courses")).json()
    ml = next(c for c in courses if c["course"]["slug"] == PAID)
    seeded = int(
        await db.scalar(
            select(func.sum(Payment.amount_cents - Payment.tax_cents)).where(
                Payment.course_id == course.id, Payment.status == PaymentStatus.PAID
            )
        )
        or 0
    )
    assert ml["revenueCents"] == seeded


@pytest.mark.usefixtures("seeded")
async def test_webhook_signature_and_idempotence(
    client: httpx.AsyncClient, db: AsyncSession, webhook_secret: str
) -> None:
    data = await _checkout(client, db)
    session = {
        "id": data["sessionId"],
        "object": "checkout.session",
        "payment_status": "paid",
        "amount_total": 5900,
        "currency": "eur",
        "total_details": {"amount_tax": 983},
        "customer_details": {"address": {"country": "BE"}},
        "payment_intent": "pi_" + secrets.token_hex(8),
    }
    event = _event("checkout.session.completed", session)

    # Signature absente, fausse ou trop ancienne : refusée, rien n'est traité.
    payload, headers = _signed(webhook_secret, event)
    client.cookies.clear()
    assert (await client.post("/api/v1/webhooks/stripe", content=payload)).status_code == 400
    bad = {**headers, "Stripe-Signature": headers["Stripe-Signature"][:-4] + "0000"}
    assert (await client.post("/api/v1/webhooks/stripe", content=payload, headers=bad)).status_code == 400
    payload, old = _signed(webhook_secret, event, timestamp=int(time.time()) - 3600)
    response = await client.post("/api/v1/webhooks/stripe", content=payload, headers=old)
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_signature"

    # Paiement asynchrone pas encore réglé : ignoré.
    unpaid = _event("checkout.session.completed", {**session, "payment_status": "unpaid"})
    assert (await _post_event(client, webhook_secret, unpaid)).status_code == 200
    payment = await db.scalar(select(Payment).where(Payment.stripe_session_id == data["sessionId"]))
    assert payment is not None
    assert payment.status is PaymentStatus.PENDING

    for _ in range(2):  # Stripe peut livrer un événement plusieurs fois
        response = await _post_event(client, webhook_secret, event)
        assert response.status_code == 200, response.text
    await db.refresh(payment)
    assert (payment.status, payment.amount_cents, payment.tax_cents, payment.country) == (
        PaymentStatus.PAID,
        5900,
        983,
        "BE",
    )
    assert payment.stripe_payment_intent_id == session["payment_intent"]
    learner = await _user(db, LEARNER)
    count = await db.scalar(
        select(func.count()).where(
            Notification.user_id == learner.id, Notification.title == "Paiement confirmé"
        )
    )
    assert count == 1


@pytest.mark.usefixtures("seeded")
async def test_webhook_recovers_missing_row_and_expired_sessions(
    client: httpx.AsyncClient, db: AsyncSession, webhook_secret: str
) -> None:
    learner, course = await _user(db, LEARNER), await _course(db, PAID)
    payment_id = uuid.uuid4()
    session = {
        "id": "cs_test_" + secrets.token_hex(8),
        "payment_status": "paid",
        "amount_total": 4900,
        "currency": "eur",
        "created": int(time.time()) - 60,
        "metadata": {"payment_id": str(payment_id), "user_id": str(learner.id), "course_id": str(course.id)},
        "payment_intent": "pi_" + secrets.token_hex(8),
    }
    response = await _post_event(client, webhook_secret, _event("checkout.session.completed", session))
    assert response.status_code == 200
    payment = await db.get(Payment, payment_id)
    assert payment is not None
    assert payment.status is PaymentStatus.PAID

    # Session abandonnée : la ligne en attente disparaît à l'expiration.
    await db.execute(delete(Enrollment).where(Enrollment.user_id == learner.id))
    await db.commit()
    data = await _checkout(client, db)
    expired = _event("checkout.session.expired", {"id": data["sessionId"]})
    assert (await _post_event(client, webhook_secret, expired)).status_code == 200
    assert await db.scalar(select(Payment).where(Payment.stripe_session_id == data["sessionId"])) is None

    # Les sessions jamais conclues sont purgées après 48 h.
    data = await _checkout(client, db)
    await db.execute(
        update(Payment)
        .where(Payment.stripe_session_id == data["sessionId"])
        .values(created_at=func.now() - func.make_interval(0, 0, 0, 3))
    )
    assert await purge_pending(db) == 1


async def _buy(client: httpx.AsyncClient, db: AsyncSession) -> Payment:
    data = await _checkout(client, db)
    assert (await client.get(data["checkoutUrl"], follow_redirects=False)).status_code == 303
    payment = await db.scalar(select(Payment).where(Payment.stripe_session_id == data["sessionId"]))
    assert payment is not None
    await db.refresh(payment)
    return payment


async def _review_and_certificate(client: httpx.AsyncClient, db: AsyncSession) -> None:
    headers = await _as(client, LEARNER)
    course = await _course(db, PAID)
    response = await client.put(
        f"/api/v1/courses/{course.id}/reviews/me",
        json={"rating": 1, "body": "Pas pour moi."},
        headers=headers,
    )
    assert response.status_code in (200, 201), response.text
    learner = await _user(db, LEARNER)
    db.add(Certificate(user_id=learner.id, course_id=course.id, number=990001, code="LH-TEST-990001"))
    await db.commit()


@pytest.mark.usefixtures("seeded")
async def test_admin_refund_revokes_access(client: httpx.AsyncClient, db: AsyncSession) -> None:
    payment = await _buy(client, db)
    await _review_and_certificate(client, db)
    course = await _course(db, PAID)
    await db.refresh(course)
    reviews_before = course.review_count

    # Liste des paiements : réservée aux admins, filtres et recherche.
    await _as(client, INSTRUCTOR)
    assert (await client.get("/api/v1/admin/payments")).status_code == 403
    headers = await _as(client, ADMIN)
    page = (await client.get("/api/v1/admin/payments", params={"q": "Dupont"})).json()
    [item] = [p for p in page["items"] if p["id"] == str(payment.id)]
    assert item["status"] == "paid"
    assert item["user"]["email"] == LEARNER
    assert item["course"]["slug"] == PAID
    seeded = (await client.get("/api/v1/admin/payments", params={"status": "paid"})).json()["items"]
    assert len(seeded) == 31  # 3 cours payants × 10 achats de démonstration, plus celui-ci
    assert seeded[0]["id"] == str(payment.id)  # le plus récent d'abord

    response = await client.post(
        f"/api/v1/admin/payments/{payment.id}/refund", json={"reason": "x"}, headers=headers
    )
    assert response.status_code == 422
    response = await client.post(
        f"/api/v1/admin/payments/{payment.id}/refund",
        json={"reason": "Demande de l'apprenant"},
        headers=headers,
    )
    assert response.status_code == 202, response.text
    assert response.json()["status"] == "refunded"  # passerelle simulée : effet immédiat
    response = await client.post(
        f"/api/v1/admin/payments/{payment.id}/refund",
        json={"reason": "Demande de l'apprenant"},
        headers=headers,
    )
    assert response.status_code == 409

    learner = await _user(db, LEARNER)
    enrollment = await db.scalar(
        select(Enrollment).where(Enrollment.user_id == learner.id, Enrollment.course_id == course.id)
    )
    assert enrollment is not None
    await db.refresh(enrollment)
    assert enrollment.status is EnrollmentStatus.REVOKED
    certificate = await db.scalar(select(Certificate).where(Certificate.code == "LH-TEST-990001"))
    assert certificate is not None
    assert certificate.revoked_at is not None
    review = await db.scalar(
        select(CourseReview).where(CourseReview.user_id == learner.id, CourseReview.course_id == course.id)
    )
    assert review is not None
    assert review.hidden_reason == "Cours remboursé"
    await db.refresh(course)
    assert course.review_count == reviews_before - 1
    actions = set(await db.scalars(select(AuditLog.action).where(AuditLog.target_id == payment.id)))
    assert actions == {"payment.refund", "payment.refunded"}
    log = (await client.get("/api/v1/admin/audit-log", params={"targetType": "payment"})).json()["items"]
    assert {e["action"] for e in log} == {"payment.refund", "payment.refunded"}
    assert log[0]["targetLabel"] == f"Achat de « {course.title} » par Marie Dupont"
    refunded = (await client.get("/api/v1/admin/payments", params={"status": "refunded"})).json()["items"]
    assert [p["id"] for p in refunded] == [str(payment.id)]

    # L'apprenant perd l'accès ; il peut racheter le cours.
    await _as(client, LEARNER)
    detail = (await client.get(f"/api/v1/courses/{PAID}")).json()
    assert detail["enrollment"] is None or detail["enrollment"]["status"] == "revoked"
    # Droit d'accès : l'achat et son remboursement figurent dans l'export.
    exported = (await client.get("/api/v1/me/export")).json()["payments"]
    assert [p["status"] for p in exported] == ["refunded"]
    assert exported[0]["withdrawalWaivedAt"]
    again = await _buy(client, db)
    await db.refresh(enrollment)
    assert again.status is PaymentStatus.PAID
    assert str(enrollment.status) == "active"


@pytest.mark.usefixtures("seeded")
async def test_stripe_refund_waits_for_webhook(
    client: httpx.AsyncClient, db: AsyncSession, webhook_secret: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    payment = await _buy(client, db)  # passerelle simulée pour l'achat
    fake = FakeStripe()
    monkeypatch.setattr(payments_module, "_gateway", lambda: fake)

    headers = await _as(client, ADMIN)
    response = await client.post(
        f"/api/v1/admin/payments/{payment.id}/refund", json={"reason": "Geste commercial"}, headers=headers
    )
    assert response.status_code == 202
    body = response.json()
    assert body["status"] == "paid"
    assert body["refundRequestedAt"] is not None
    assert fake.refunds == [(payment.stripe_payment_intent_id, "Geste commercial")]
    # Demande déjà en cours : pas de second appel à Stripe.
    response = await client.post(
        f"/api/v1/admin/payments/{payment.id}/refund", json={"reason": "Geste commercial"}, headers=headers
    )
    assert response.status_code == 409

    charge = {"id": "ch_1", "payment_intent": payment.stripe_payment_intent_id, "refunded": False}
    assert (await _post_event(client, webhook_secret, _event("charge.refunded", charge))).status_code == 200
    await db.refresh(payment)
    assert payment.status is PaymentStatus.PAID  # remboursement partiel : ignoré
    for _ in range(2):
        event = _event("charge.refunded", {**charge, "refunded": True})
        assert (await _post_event(client, webhook_secret, event)).status_code == 200
    await db.refresh(payment)
    assert str(payment.status) == "refunded"
    assert payment.refunded_at is not None
    learner = await _user(db, LEARNER)
    count = await db.scalar(
        select(func.count()).where(
            Notification.user_id == learner.id, Notification.title == "Remboursement effectué"
        )
    )
    assert count == 1


async def test_payments_disabled_without_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LH_ENVIRONMENT", "preview")
    monkeypatch.setenv("LH_SECRET_KEY", "a-preview-secret-with-at-least-32-chars")
    monkeypatch.setenv("LH_OUTBOX_ENCRYPTION_KEY", "an-outbox-key-for-tests-with-32-chars")
    monkeypatch.setenv("LH_MFA_ENCRYPTION_KEY", "a-mfa-key-for-tests-with-at-least-32-chars")
    get_settings.cache_clear()
    payments_module._gateway.cache_clear()
    try:
        assert get_settings().payments_mode == "disabled"
        with pytest.raises(Exception, match="pas configuré"):
            payments_module.get_gateway()
    finally:
        get_settings.cache_clear()
        payments_module._gateway.cache_clear()


async def test_stripe_checkout_parameters(monkeypatch: pytest.MonkeyPatch) -> None:
    gateway = StripeGateway("sk_test_factice")
    calls: list[tuple[dict[str, Any], dict[str, Any]]] = []

    class Session:
        id = "cs_test_1"
        url = "https://checkout.stripe.com/c/pay/cs_test_1"

    def create(params: dict[str, Any], options: dict[str, Any]) -> Session:
        calls.append((params, options))
        return Session()

    monkeypatch.setattr(gateway.client.v1.checkout.sessions, "create", create)
    session = await gateway.create_checkout(
        CheckoutRequest(
            reference="p-1",
            user_id="u-1",
            course_id="c-1",
            email="marie@example.com",
            title="Cours",
            amount_cents=4900,
            currency="EUR",
            tax_code="txcd_10000000",
            success_url="https://learnhub.example/courses/cours?checkout=success",
            cancel_url="https://learnhub.example/courses/cours?checkout=cancelled",
        )
    )
    assert session.url.startswith("https://checkout.stripe.com/")
    [(params, options)] = calls
    price = params["line_items"][0]["price_data"]
    assert price["tax_behavior"] == "inclusive"
    assert price["unit_amount"] == 4900
    assert price["currency"] == "eur"
    assert params["automatic_tax"] == {"enabled": True}
    assert params["metadata"] == {"payment_id": "p-1", "user_id": "u-1", "course_id": "c-1"}
    assert params["payment_intent_data"]["metadata"]["payment_id"] == "p-1"
    assert options == {"idempotency_key": "checkout-p-1"}
