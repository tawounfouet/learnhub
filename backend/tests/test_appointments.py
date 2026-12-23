"""Accompagnement, tranche 2 : rendez-vous, agenda et rappels de la veille."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.mail import MemoryMailer
from app.modules.identity.models import User
from app.modules.mentoring.appointments import MAX_UPCOMING
from app.modules.mentoring.models import Appointment, Assignment, MentoringReminder
from app.modules.notifications import jobs as notification_jobs
from tests.test_mentoring import (
    ADMIN,
    LEARNER,
    OTHER_LEARNER,
    OTHER_TUTOR,
    SEED_PASSWORD,
    TUTOR,
    Person,
    SignIn,
    _assign,
    _link,
    _titles,
    sign_in,
)

__all__ = ["sign_in"]  # fixture partagée avec la tranche 1

ROOM = "https://visio.example.org/salle"


def _soon(**delta: float) -> str:
    return (datetime.now(UTC) + timedelta(**(delta or {"days": 2}))).isoformat()


async def _propose(person: Person, link_id: str, **body: Any) -> dict[str, Any]:
    parent = "/instructor/mentees" if person.side == "tutor" else "/me/mentorships"
    data: dict[str, Any] = await person.ok(
        "POST",
        f"{parent}/{link_id}/appointments",
        201,
        json={"title": "Point projet", "startsAt": _soon(), **body},
    )
    return data


def _path(person: Person, appointment: dict[str, Any], action: str) -> str:
    prefix = "/instructor" if person.side == "tutor" else "/me"
    return f"{prefix}/appointments/{appointment['id']}/{action}"


async def _answer(person: Person, appointment: dict[str, Any], accepted: bool = True) -> dict[str, Any]:
    data: dict[str, Any] = await person.ok(
        "POST", _path(person, appointment, "answer"), json={"accepted": accepted}
    )
    return data


async def _pair(sign_in: SignIn) -> tuple[Person, Person, str]:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    tutor.side, learner.side = "tutor", "learner"
    return tutor, learner, await _link(tutor, learner)


# ---------- Parcours ----------


async def test_either_side_proposes_and_the_other_answers(sign_in: SignIn, mailer: MemoryMailer) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    for author, other in ((tutor, learner), (learner, tutor)):
        appointment = await _propose(author, link_id, durationMinutes=45)
        assert appointment["status"] == "proposed"
        assert appointment["proposedBy"] == author.side
        assert mailer.outbox[-1].subject == "Rendez-vous proposé"
        assert (await _titles(other))[0] == "Rendez-vous proposé"

        # L'auteur ne répond pas à sa propre proposition, l'autre ne la retire pas.
        own = await author.call("POST", _path(author, appointment, "answer"), json={"accepted": True})
        assert own.status_code == 409
        assert (await other.call("POST", _path(other, appointment, "cancel"))).status_code == 409

        assert (await _answer(other, appointment))["status"] == "confirmed"
        assert (await _titles(author))[0] == "Rendez-vous confirmé"
        again = await other.call("POST", _path(other, appointment, "answer"), json={"accepted": False})
        assert again.status_code == 409

        cancelled = await other.ok("POST", _path(other, appointment, "cancel"))
        assert cancelled["status"] == "cancelled"
        assert (await _titles(author))[0] == "Rendez-vous annulé"
        assert (await author.call("POST", _path(author, appointment, "cancel"))).status_code == 409

    declined = await _propose(tutor, link_id)
    assert (await _answer(learner, declined, accepted=False))["status"] == "declined"
    withdrawn = await _propose(learner, link_id)
    assert (await learner.ok("POST", _path(learner, withdrawn, "cancel")))["status"] == "cancelled"


async def test_meeting_url_can_be_added_later(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    appointment = await _propose(learner, link_id)
    assert appointment["meetingUrl"] is None
    path = _path(tutor, appointment, "meeting-url")
    assert (await tutor.ok("PUT", path, json={"meetingUrl": ROOM}))["meetingUrl"] == ROOM
    assert (await _titles(learner))[0] == "Lien de visio modifié"
    count = len(await _titles(learner))
    await tutor.ok("PUT", path, json={"meetingUrl": ROOM})  # inchangé : personne n'est dérangé
    assert len(await _titles(learner)) == count
    for bad in ("http://visio.example.org", "javascript:alert(1)"):
        assert (await tutor.call("PUT", path, json={"meetingUrl": bad})).status_code == 422
    assert (await tutor.call("PUT", path, json={})).status_code == 422

    # Encore possible pendant le rendez-vous, plus après.
    async def start(minutes_ago: int) -> None:
        await db.execute(
            update(Appointment).values(starts_at=datetime.now(UTC) - timedelta(minutes=minutes_ago))
        )
        await db.commit()

    await start(10)
    assert (await tutor.ok("PUT", path, json={"meetingUrl": None}))["meetingUrl"] is None
    await start(40)
    assert (await tutor.call("PUT", path, json={"meetingUrl": ROOM})).status_code == 409


@pytest.mark.parametrize(
    "body",
    [
        {"title": "ab"},
        {"startsAt": "2026-01-01T10:00:00Z"},
        {"startsAt": "2026-12-30T10:00:00"},  # sans fuseau
        {"startsAt": (datetime.now(UTC) + timedelta(days=200)).isoformat()},
        {"durationMinutes": 5},
        {"durationMinutes": 200},
        {"meetingUrl": "http://visio.example.org"},
    ],
)
async def test_invalid_appointments(sign_in: SignIn, body: dict[str, Any]) -> None:
    tutor, _, link_id = await _pair(sign_in)
    response = await tutor.call(
        "POST",
        f"/instructor/mentees/{link_id}/appointments",
        json={"title": "Point projet", "startsAt": _soon(), **body},
    )
    assert response.status_code == 422


async def test_past_appointments_no_longer_change(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    appointment = await _propose(tutor, link_id)
    await db.execute(update(Appointment).values(starts_at=datetime.now(UTC) - timedelta(minutes=1)))
    await db.commit()
    late = await learner.call("POST", _path(learner, appointment, "answer"), json={"accepted": True})
    assert late.status_code == 409
    assert (await tutor.call("POST", _path(tutor, appointment, "cancel"))).status_code == 409


async def test_agenda_is_chronological_filtered_and_paginated(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    now = datetime.now(UTC)
    db.add_all(
        Appointment(
            mentorship_id=uuid.UUID(link_id),
            proposed_by="tutor",
            title=f"Séance {i}",
            starts_at=now + timedelta(hours=i - 5),
            duration_minutes=30,
        )
        for i in range(60)
    )
    await db.commit()
    first = await learner.ok("GET", "/me/appointments")
    second = await learner.ok("GET", "/me/appointments", params={"cursor": first["nextCursor"]})
    titles = [a["title"] for a in first["items"] + second["items"]]
    assert titles == [f"Séance {i}" for i in range(60)]
    assert second["nextCursor"] is None
    upcoming = await tutor.ok("GET", "/instructor/appointments", params={"from": now.isoformat()})
    assert upcoming["items"][0]["title"] == "Séance 5"


# ---------- Accès ----------


async def test_nobody_else_reaches_an_appointment(sign_in: SignIn) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    appointment = await _propose(tutor, link_id)
    body = {"title": "Intrusion", "startsAt": _soon()}
    for email, side in ((OTHER_TUTOR, "tutor"), (OTHER_LEARNER, "learner"), (ADMIN, "tutor")):
        other = await sign_in(email)
        other.side = side
        parent = "/instructor/mentees" if side == "tutor" else "/me/mentorships"
        prefix = "/instructor" if side == "tutor" else "/me"
        assert (await other.ok("GET", f"{prefix}/appointments"))["items"] == []
        responses = [
            await other.call("POST", f"{parent}/{link_id}/appointments", json=body),
            await other.call("POST", _path(other, appointment, "answer"), json={"accepted": True}),
            await other.call("POST", _path(other, appointment, "cancel")),
            await other.call("PUT", _path(other, appointment, "meeting-url"), json={"meetingUrl": ROOM}),
        ]
        assert [r.status_code for r in responses] == [404] * 4
    # Les routes du tuteur ne servent pas à l'élève, ni l'inverse.
    assert (await learner.call("GET", "/instructor/appointments")).status_code == 403
    crossed = await tutor.call(
        "POST", f"/me/appointments/{appointment['id']}/answer", json={"accepted": True}
    )
    assert crossed.status_code == 404


async def test_pending_link_has_no_appointment(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link = await tutor.ok("POST", "/instructor/mentees", 201, json={"learnerId": learner.id})
    path = f"/instructor/mentees/{link['id']}/appointments"
    response = await tutor.call("POST", path, json={"title": "Trop tôt", "startsAt": _soon()})
    assert response.status_code == 409


async def test_upcoming_appointments_are_capped(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    db.add_all(
        Appointment(
            mentorship_id=uuid.UUID(link_id),
            proposed_by="tutor",
            title="Séance",
            starts_at=datetime.now(UTC) + timedelta(days=i + 1),
            duration_minutes=30,
        )
        for i in range(MAX_UPCOMING - 1)
    )
    await db.commit()
    body = {"title": "Dernière place", "startsAt": _soon()}
    responses = await asyncio.gather(
        tutor.call("POST", f"/instructor/mentees/{link_id}/appointments", json=body),
        learner.call("POST", f"/me/mentorships/{link_id}/appointments", json=body),
    )
    assert sorted(r.status_code for r in responses) == [201, 409]


async def test_simultaneous_answers_keep_one_result(sign_in: SignIn) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    appointment = await _propose(tutor, link_id)
    path = _path(learner, appointment, "answer")
    responses = await asyncio.gather(
        *(learner.call("POST", path, json={"accepted": accepted}) for accepted in (True, False))
    )
    assert sorted(r.status_code for r in responses) == [200, 409]


# ---------- Fin du lien, comptes ----------


async def test_ending_the_link_cancels_upcoming_appointments(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    past, upcoming = await _propose(tutor, link_id), await _propose(tutor, link_id)
    for appointment in (past, upcoming):
        await _answer(learner, appointment)
    await db.execute(
        update(Appointment)
        .where(Appointment.id == uuid.UUID(past["id"]))
        .values(starts_at=datetime.now(UTC) - timedelta(days=1))
    )
    await db.commit()
    await tutor.ok("POST", f"/instructor/mentees/{link_id}/end", 204)
    kept = (await learner.ok("GET", "/me/appointments"))["items"]
    assert [a["status"] for a in kept] == ["confirmed", "cancelled"]
    assert (await tutor.ok("GET", "/instructor/appointments"))["items"] == []
    path = _path(learner, upcoming, "meeting-url")
    assert (await learner.call("PUT", path, json={"meetingUrl": ROOM})).status_code == 409


async def test_role_change_cancels_and_deletion_erases(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, link_id = await _pair(sign_in)
    await _propose(tutor, link_id, meetingUrl=ROOM)
    [export] = (await learner.ok("GET", "/me/export"))["mentorships"]
    assert export["appointments"][0]["meetingUrl"] == ROOM
    admin = await sign_in(ADMIN)
    await admin.ok("PATCH", f"/admin/users/{tutor.id}", json={"role": "learner"})
    [appointment] = (await learner.ok("GET", "/me/appointments"))["items"]
    assert appointment["status"] == "cancelled"
    await learner.ok("DELETE", "/me", 204, json={"password": SEED_PASSWORD})
    assert await db.scalar(select(func.count()).select_from(Appointment)) == 0


async def test_backoffice_hides_title_and_link(sign_in: SignIn) -> None:
    tutor, _, link_id = await _pair(sign_in)
    appointment = await _propose(tutor, link_id, title="secret-objet", meetingUrl=f"{ROOM}/secret-salle")
    admin = await sign_in(ADMIN)
    for path in ("appointment/list", f"appointment/details/{appointment['id']}"):
        page = await admin.client.get(f"/api/internal/db/{path}")
        assert page.status_code == 200
        assert appointment["id"][:8] in page.text
        assert "secret-" not in page.text


# ---------- Rappels de la veille ----------


async def test_reminder_the_day_before_at_18h_local(
    sign_in: SignIn, db: AsyncSession, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notification_jobs, "get_mailer", lambda: mailer)
    tutor, learner, link_id = await _pair(sign_in)
    paris, montreal = ZoneInfo("Europe/Paris"), ZoneInfo("America/Montreal")
    await db.execute(update(User).where(User.id == uuid.UUID(learner.id)).values(timezone=str(montreal)))
    await db.commit()
    today = (datetime.now(paris) + timedelta(days=3)).date()
    tomorrow = today + timedelta(days=1)

    def at(day: Any, hour: int, zone: ZoneInfo) -> datetime:
        return datetime(day.year, day.month, day.day, hour, 30, tzinfo=zone)

    confirmed = await _propose(
        tutor, link_id, title="Point projet", startsAt=at(tomorrow, 16, paris).isoformat()
    )
    await _answer(learner, confirmed)
    await _propose(tutor, link_id, title="Sans réponse", startsAt=at(tomorrow, 17, paris).isoformat())
    after = await _propose(
        tutor, link_id, title="Surlendemain", startsAt=at(tomorrow + timedelta(days=1), 9, paris).isoformat()
    )
    await _answer(learner, after)
    await _assign(tutor, link_id, title="Exercice du jour", dueOn=tomorrow.isoformat())
    done = await _assign(tutor, link_id, title="Déjà coché", kind="check", dueOn=tomorrow.isoformat())
    await learner.ok("PUT", f"/me/assignments/{done['id']}/completion", json={"completed": True})
    mailer.outbox.clear()

    run = notification_jobs.run_mentoring_reminders
    assert await run(at(today, 17, paris)) == 0
    assert await run(at(today, 18, paris)) == 1  # le tuteur ; il est midi pour l'élève
    assert await run(at(today, 18, paris)) == 0  # déjà envoyé
    assert await run(at(today, 18, montreal)) == 1

    to_tutor, to_learner = mailer.outbox
    assert "16:30 : « Point projet » avec" in to_tutor.text
    assert "Exercice" not in to_tutor.text
    hour = f"{at(tomorrow, 16, paris).astimezone(montreal):%H:%M}"
    assert f"{hour} : « Point projet » avec" in to_learner.text
    assert "À terminer : « Exercice du jour »." in to_learner.text
    for absent in ("Sans réponse", "Surlendemain", "Déjà coché"):
        assert absent not in to_tutor.text + to_learner.text
    assert await db.scalar(select(func.count()).select_from(MentoringReminder)) == 2


async def test_reminder_respects_the_preference_and_the_end_of_the_link(
    sign_in: SignIn, db: AsyncSession, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(notification_jobs, "get_mailer", lambda: mailer)
    tutor, learner, link_id = await _pair(sign_in)
    zone = ZoneInfo("Europe/Paris")
    evening = datetime.now(zone).replace(hour=18, minute=4) + timedelta(days=3)
    await _assign(tutor, link_id, dueOn=(evening + timedelta(days=1)).date().isoformat())
    prefs = {
        "courseUpdates": True,
        "learningReminders": True,
        "mentoring": False,
        "promotions": False,
        "newsletter": False,
    }
    await learner.ok("PUT", "/me/preferences", json=prefs)
    mailer.outbox.clear()
    assert await notification_jobs.run_mentoring_reminders(evening) == 1
    assert mailer.outbox == []
    assert (await _titles(learner))[0] == "Demain dans votre accompagnement"

    await db.execute(update(Assignment).values(due_on=(evening + timedelta(days=2)).date()))
    await db.commit()
    await tutor.ok("POST", f"/instructor/mentees/{link_id}/end", 204)
    assert await notification_jobs.run_mentoring_reminders(evening + timedelta(days=1)) == 0
