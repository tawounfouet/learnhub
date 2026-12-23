"""Accompagnement, tranche 3 : messagerie, signalement et modération."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.mail import MemoryMailer
from app.modules.admin.models import AuditLog
from app.modules.identity.models import User, UserRole
from app.modules.mentoring.messages import EMAIL_QUIET, PAGE_SIZE
from app.modules.mentoring.models import MentoringSide, Mentorship, MentorshipMessage, MessageReport
from tests.test_mentoring import (
    ADMIN,
    LEARNER,
    OTHER_LEARNER,
    OTHER_TUTOR,
    SEED_PASSWORD,
    TUTOR,
    Person,
    SignIn,
    _link,
    _titles,
    sign_in,
)

__all__ = ["sign_in"]  # fixture partagée avec la tranche 1


def _root(person: Person) -> str:
    return "/instructor" if person.side == "tutor" else "/me"


async def _pair(sign_in: SignIn) -> tuple[Person, Person, str]:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    tutor.side, learner.side = "tutor", "learner"
    return tutor, learner, await _link(tutor, learner)


async def _send(person: Person, link_id: str, body: str) -> dict[str, Any]:
    data: dict[str, Any] = await person.ok(
        "POST", f"{_root(person)}/conversations/{link_id}/messages", 201, json={"body": body}
    )
    return data


async def _read(person: Person, link_id: str, message: dict[str, Any]) -> None:
    await person.ok(
        "PUT", f"{_root(person)}/conversations/{link_id}/read", 204, json={"messageId": message["id"]}
    )


async def _messages(person: Person, link_id: str) -> list[dict[str, Any]]:
    page = await person.ok("GET", f"{_root(person)}/conversations/{link_id}/messages")
    items: list[dict[str, Any]] = page["items"]
    return items


async def _conversation(person: Person) -> dict[str, Any]:
    [conversation] = await person.ok("GET", f"{_root(person)}/conversations")
    data: dict[str, Any] = conversation
    return data


async def _report(person: Person, message: dict[str, Any], status: int = 204) -> None:
    await person.ok(
        "POST",
        f"{_root(person)}/messages/{message['id']}/report",
        status,
        json={"reason": "Propos déplacés"},
    )


# ---------- Conversation ----------


async def test_exchange_unread_and_notifications(
    sign_in: SignIn, mailer: MemoryMailer, db: AsyncSession
) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    assert (await _conversation(learner))["lastMessage"] is None

    first = await _send(tutor, link_id, "  Bonjour, prêt pour jeudi ?  ")
    assert (first["body"], first["sender"]) == ("Bonjour, prêt pour jeudi ?", "tutor")
    assert mailer.outbox[-1].subject == "Nouveau message"
    assert "prêt pour jeudi" not in mailer.outbox[-1].text  # le texte ne quitte pas LearnHub
    assert f"/mentoring/messages/{link_id}" in mailer.outbox[-1].text
    sent = len(mailer.outbox)
    second = await _send(tutor, link_id, "Pensez à votre fichier.")
    # Un seul avis tant que l'élève n'a pas lu.
    assert (await _titles(learner)).count("Nouveau message") == 1
    assert len(mailer.outbox) == sent

    conversation = await _conversation(learner)
    assert conversation["unreadCount"] == 2
    assert conversation["lastMessage"]["id"] == second["id"]
    assert (await _conversation(tutor))["unreadCount"] == 0

    await _read(learner, link_id, first)
    assert (await _conversation(learner))["unreadCount"] == 1
    assert "Nouveau message" in await _titles(learner)  # il en reste un à lire
    await _read(learner, link_id, second)
    await _read(learner, link_id, first)  # ne revient pas en arrière
    assert (await _conversation(learner))["unreadCount"] == 0
    assert "Nouveau message" not in await _titles(learner)

    # Échange suivi : avis dans l'application, sans nouvel e-mail.
    await _send(tutor, link_id, "À jeudi.")
    assert "Nouveau message" in await _titles(learner)
    assert len(mailer.outbox) == sent
    last = (await _messages(learner, link_id))[0]
    await _read(learner, link_id, last)
    await db.execute(
        update(MentorshipMessage).values(created_at=MentorshipMessage.created_at - EMAIL_QUIET * 2)
    )
    await db.commit()
    await _send(tutor, link_id, "Une dernière chose.")
    assert len(mailer.outbox) == sent + 1

    await _send(learner, link_id, "Merci !")
    assert mailer.outbox[-1].subject == "Nouveau message"
    assert f"/studio/mentoring/messages/{link_id}" in mailer.outbox[-1].text
    assert [m["sender"] for m in await _messages(tutor, link_id)][:2] == ["learner", "tutor"]


async def test_unread_message_after_a_quick_read_is_emailed_later(
    sign_in: SignIn, mailer: MemoryMailer, db: AsyncSession
) -> None:
    tutor, learner, link_id = await _pair(sign_in)

    async def wait() -> None:
        """Vieillit les messages et la lecture d'autant."""
        gap = EMAIL_QUIET * 2
        await db.execute(update(MentorshipMessage).values(created_at=MentorshipMessage.created_at - gap))
        await db.execute(update(Mentorship).values(learner_read_at=Mentorship.learner_read_at - gap))
        await db.commit()

    first = await _send(tutor, link_id, "Bonjour")
    sent = len(mailer.outbox)
    await _read(learner, link_id, first)
    await _send(tutor, link_id, "Une question")  # échange suivi : pas d'e-mail
    assert len(mailer.outbox) == sent
    await wait()
    await _send(tutor, link_id, "Vous avez vu ma question ?")  # jamais lue ni signalée par e-mail
    assert len(mailer.outbox) == sent + 1
    await wait()
    await _send(tutor, link_id, "Je relance")  # un e-mail est déjà parti pour ces messages
    assert len(mailer.outbox) == sent + 1


async def test_pagination_and_limits(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, _, link_id = await _pair(sign_in)
    path = f"/instructor/conversations/{link_id}/messages"
    for bad in ("", "   ", "x" * 2001):
        assert (await tutor.call("POST", path, json={"body": bad})).status_code == 422
    start = datetime.now(UTC) - timedelta(days=1)
    db.add_all(
        MentorshipMessage(
            mentorship_id=uuid.UUID(link_id),
            sender=MentoringSide.TUTOR,
            body=f"Message {n}",
            created_at=start + timedelta(seconds=n // 2),  # dates égales deux à deux
        )
        for n in range(PAGE_SIZE + 5)
    )
    await db.commit()
    page = await tutor.ok("GET", path)
    rest = await tutor.ok("GET", path, params={"cursor": page["nextCursor"]})
    assert (len(page["items"]), len(rest["items"]), rest["nextCursor"]) == (PAGE_SIZE, 5, None)
    assert len({m["id"] for m in page["items"] + rest["items"]}) == PAGE_SIZE + 5


async def test_only_the_pair_has_access(sign_in: SignIn) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    message = await _send(tutor, link_id, "Entre nous")
    other_tutor, other_learner, admin = (
        await sign_in(OTHER_TUTOR),
        await sign_in(OTHER_LEARNER),
        await sign_in(ADMIN),
    )
    for person, root in (
        (other_tutor, "/instructor"),
        (admin, "/instructor"),
        (other_learner, "/me"),
        (admin, "/me"),
        (tutor, "/me"),
    ):
        conversation = f"{root}/conversations/{link_id}"
        for method, path, body in (
            ("GET", f"{conversation}/messages", None),
            ("POST", f"{conversation}/messages", {"body": "Bonjour"}),
            ("PUT", f"{conversation}/read", {"messageId": message["id"]}),
            ("DELETE", f"{root}/messages/{message['id']}", None),
            ("POST", f"{root}/messages/{message['id']}/report", {"reason": "Curiosité"}),
        ):
            response = await person.call(method, path, json=body)
            assert response.status_code == 404, (person.id, method, path)
        assert await person.ok("GET", f"{root}/conversations") == []
    assert (await learner.call("GET", "/instructor/conversations")).status_code == 403


async def test_pending_link_has_no_conversation(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link = await tutor.ok("POST", "/instructor/mentees", 201, json={"learnerId": learner.id})
    assert await tutor.ok("GET", "/instructor/conversations") == []
    path = f"/instructor/conversations/{link['id']}/messages"
    assert (await tutor.call("POST", path, json={"body": "Bonjour"})).status_code == 404


async def test_ended_link_is_read_only_for_the_learner(sign_in: SignIn) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    await _send(tutor, link_id, "Bonne continuation")
    mine = await _send(learner, link_id, "Merci pour tout")
    await tutor.ok("POST", f"/instructor/mentees/{link_id}/end", 204)
    assert await tutor.ok("GET", "/instructor/conversations") == []
    assert (await tutor.call("GET", f"/instructor/conversations/{link_id}/messages")).status_code == 404
    assert (await _conversation(learner))["status"] == "ended"
    assert len(await _messages(learner, link_id)) == 2
    refused = await learner.call("POST", f"/me/conversations/{link_id}/messages", json={"body": "Encore"})
    assert refused.status_code == 409
    await learner.ok("DELETE", f"/me/messages/{mine['id']}", 204)


async def test_author_deletes_a_message(sign_in: SignIn) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    message = await _send(tutor, link_id, "Envoyé trop vite")
    path = f"/me/messages/{message['id']}"
    assert (await learner.call("DELETE", path)).status_code == 409
    for _ in range(2):  # idempotent
        await tutor.ok("DELETE", f"/instructor/messages/{message['id']}", 204)
    [seen] = await _messages(learner, link_id)
    assert (seen["body"], seen["removedBy"]) == ("", "author")
    assert (await _conversation(learner))["unreadCount"] == 0
    await _report(learner, message, 409)
    [export] = (await learner.ok("GET", "/me/export"))["mentorships"]
    assert export["messages"] == []


# ---------- Signalement ----------


async def test_report_opens_one_message_to_an_admin(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    admin = await sign_in(ADMIN)
    await _send(tutor, link_id, "Un message ordinaire")
    message = await _send(tutor, link_id, "Un message blessant")
    await _report(tutor, message, 409)
    await _report(learner, message)
    await _report(learner, message, 409)
    assert (await _titles(admin))[0] == "Message signalé"
    assert (await _messages(learner, link_id))[0]["reported"] is True
    assert (await _messages(tutor, link_id))[0]["reported"] is False  # l'auteur n'est pas prévenu

    listing = await admin.call("GET", "/admin/message-reports")
    assert "blessant" not in listing.text
    [report] = listing.json()["items"]
    assert (report["author"]["id"], report["reporter"]["id"]) == (tutor.id, learner.id)
    path = f"/admin/message-reports/{report['id']}"
    for person in (tutor, learner):
        assert (await person.call("GET", "/admin/message-reports")).status_code == 403
        assert (await person.call("POST", f"{path}/open")).status_code == 403

    # L'auteur supprime son message : la modération garde le texte signalé.
    await tutor.ok("DELETE", f"/instructor/messages/{message['id']}", 204)
    opened = await admin.ok("POST", f"{path}/open")
    assert (opened["messageBody"], opened["messageRemovedBy"]) == ("Un message blessant", "author")
    assert "ordinaire" not in str(opened)
    assert await db.scalar(select(func.count()).where(AuditLog.action == "message.view")) == 1
    log = await admin.ok("GET", "/admin/audit-log", params={"targetType": "message_report"})
    assert log["items"][0]["targetLabel"].startswith("Message de Jean")
    assert "blessant" not in str(log)


async def test_admin_decisions(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    admin = await sign_in(ADMIN)
    messages = [await _send(learner, link_id, f"Message {n}") for n in range(2)]
    for message in messages:
        await _report(tutor, message)
    reports = (await admin.ok("GET", "/admin/message-reports"))["items"]
    assert len(reports) == 2
    for report, decision in zip(reports, ("removed", "dismissed"), strict=True):
        path = f"/admin/message-reports/{report['id']}/resolve"
        assert (await admin.call("POST", path, json={"decision": "open"})).status_code == 422
        assert (await admin.ok("POST", path, json={"decision": decision}))["status"] == decision
        assert (await admin.call("POST", path, json={"decision": "removed"})).status_code == 409
        assert (await _titles(tutor))[0] == "Signalement traité"
    assert (await _titles(learner)).count("Message retiré") == 1
    kept, removed = await _messages(learner, link_id)
    assert (kept["body"], removed["body"], removed["removedBy"]) == ("Message 1", "", "moderation")
    assert (await admin.ok("GET", "/admin/message-reports"))["items"] == []
    resolved = await admin.ok("GET", "/admin/message-reports", params={"state": "resolved"})
    assert [r["status"] for r in resolved["items"]] == ["dismissed", "removed"]
    actions = set(await db.scalars(select(AuditLog.action).where(AuditLog.target_type == "message_report")))
    assert actions == {"message.remove", "message.dismiss"}
    missing = await admin.call("POST", f"/admin/message-reports/{uuid.uuid4()}/open")
    assert missing.status_code == 404


async def test_admin_cannot_judge_their_own_conversation(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    message = await _send(tutor, link_id, "Un message")
    await _report(learner, message)
    await db.execute(update(User).where(User.email == TUTOR).values(role=UserRole.ADMIN))
    await db.commit()
    report_id = await db.scalar(select(MessageReport.id))
    path = f"/admin/message-reports/{report_id}"
    assert (await tutor.call("POST", f"{path}/open")).status_code == 409
    assert (await tutor.call("POST", f"{path}/resolve", json={"decision": "dismissed"})).status_code == 409


# ---------- RGPD ----------


async def test_export_and_erasure(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    message = await _send(tutor, link_id, "Bonjour")
    await _send(learner, link_id, "Bonjour à vous")
    await _report(learner, message)
    [export] = (await tutor.ok("GET", "/me/export"))["mentorships"]
    assert [(m["sender"], m["body"]) for m in export["messages"]] == [
        ("tutor", "Bonjour"),
        ("learner", "Bonjour à vous"),
    ]
    await learner.ok("DELETE", "/me", 204, json={"password": SEED_PASSWORD})
    for model in (MentorshipMessage, MessageReport):
        assert await db.scalar(select(func.count()).select_from(model)) == 0
