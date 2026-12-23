"""Accompagnement, tranche 1 : lien tuteur-élève, devoirs, rendus, corrections et droits d'accès."""

import asyncio
import secrets
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ids import new_id
from app.core.mail import MemoryMailer
from app.main import app
from app.modules.admin.models import AuditLog
from app.modules.catalog.models import Course, Lesson
from app.modules.identity.models import User, UserStatus
from app.modules.learning.models import Enrollment, EnrollmentStatus, LessonProgress
from app.modules.mentoring.lifecycle import RETENTION
from app.modules.mentoring.links import MAX_OPEN_LINKS, is_overdue
from app.modules.mentoring.models import (
    Assignment,
    AssignmentKind,
    AssignmentStatus,
    AssignmentSubmission,
    Mentorship,
    MentorshipStatus,
)
from app.modules.notifications import jobs as notification_jobs
from app.scripts.seed import seed_database
from tests.helpers import csrf, login

API = "/api/v1"
SEED_PASSWORD = "Pw-" + secrets.token_urlsafe(16)
TUTOR = "jean.martin@example.com"
OTHER_TUTOR = "anne.richard@example.com"
LEARNER = "apprenant.demo01@example.com"
OTHER_LEARNER = "apprenant.demo02@example.com"
OUTSIDER = "marie.dupont@example.com"  # inscrite à aucun cours de Jean
ADMIN = "camille.laurent@example.com"


class Person:
    """Un navigateur par personne : cookies et jeton CSRF séparés."""

    side = ""  # « tutor » ou « learner », renseigné par les tests des rendez-vous

    def __init__(self, client: httpx.AsyncClient, me: dict[str, Any]) -> None:
        self.client = client
        self.id = me["id"]
        self.headers = csrf(me)

    async def call(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        return await self.client.request(method, API + path, headers=self.headers, **kwargs)

    async def ok(self, method: str, path: str, status: int = 200, **kwargs: Any) -> Any:
        response = await self.call(method, path, **kwargs)
        assert response.status_code == status, response.text
        return response.json() if response.content else None


SignIn = Callable[[str], Awaitable[Person]]


@pytest.fixture
async def sign_in(db: AsyncSession, mailer: MemoryMailer) -> AsyncIterator[SignIn]:
    await seed_database(db, SEED_PASSWORD)
    await db.commit()
    clients: list[httpx.AsyncClient] = []

    async def connect(email: str) -> Person:
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
        clients.append(client)
        response = await login(client, email, SEED_PASSWORD)
        assert response.status_code == 200, response.text
        return Person(client, response.json())

    yield connect
    for client in clients:
        await client.aclose()
    app.dependency_overrides.clear()


async def _link(tutor: Person, learner: Person) -> str:
    link = await tutor.ok("POST", "/instructor/mentees", 201, json={"learnerId": learner.id})
    await learner.ok("POST", f"/me/mentorships/{link['id']}/accept", json={"adultConfirmed": True})
    return str(link["id"])


async def _assign(tutor: Person, link_id: str, **body: Any) -> dict[str, Any]:
    data: dict[str, Any] = await tutor.ok(
        "POST",
        f"/instructor/mentees/{link_id}/assignments",
        201,
        json={"title": "Nettoyer le fichier", **body},
    )
    return data


async def _titles(person: Person) -> list[str]:
    return [n["title"] for n in (await person.ok("GET", "/me/notifications"))["items"]]


# ---------- Parcours ----------


async def test_full_journey_with_a_resubmission(sign_in: SignIn, mailer: MemoryMailer) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)

    link = await tutor.ok(
        "POST", "/instructor/mentees", 201, json={"learnerId": learner.id, "goal": "Changer de métier"}
    )
    assert link["status"] == "pending"
    assert len(link["courses"]) == 2  # les deux cours de Jean, et eux seuls
    assert "email" not in link["learner"]
    assert mailer.outbox[-1].subject == "Proposition d'accompagnement"
    assert "« Accompagnement »" in mailer.outbox[-1].text  # préférence à désactiver

    # Pas de devoir avant l'accord ; attestation de majorité obligatoire.
    path = f"/instructor/mentees/{link['id']}/assignments"
    assert (await tutor.call("POST", path, json={"title": "Trop tôt"})).status_code == 409
    accept = f"/me/mentorships/{link['id']}/accept"
    refused = await learner.call("POST", accept, json={})
    assert refused.status_code == 422
    assert refused.json()["errors"][0]["field"] == "adultConfirmed"
    accepted = await learner.ok("POST", accept, json={"adultConfirmed": True})
    assert accepted["status"] == "active"
    assert (await learner.call("POST", accept, json={"adultConfirmed": True})).status_code == 409

    due = (date.today() + timedelta(days=3)).isoformat()
    task = await _assign(tutor, link["id"], instructions="Repérez les doublons.", dueOn=due)
    assert (task["status"], task["overdue"], task["dueOn"]) == ("todo", False, due)

    mine = f"/me/assignments/{task['id']}"
    given = f"/instructor/assignments/{task['id']}"
    first = await learner.ok("POST", f"{mine}/submissions", 201, json={"body": "Version 1"})
    assert first["status"] == "submitted"
    assert (await learner.call("POST", f"{mine}/submissions", json={"body": "Encore"})).status_code == 409
    [mentee] = await tutor.ok("GET", "/instructor/mentees")
    assert mentee["assignments"] == {"open": 0, "toReview": 1, "overdue": 0}

    # Une reprise exige une explication.
    review = {"decision": "changes_requested", "feedback": " "}
    assert (await tutor.call("POST", f"{given}/review", json=review)).status_code == 422
    review["feedback"] = "Traitez aussi les dates."
    assert (await tutor.ok("POST", f"{given}/review", json=review))["status"] == "changes_requested"
    await learner.ok(
        "POST", f"{mine}/submissions", 201, json={"body": "Version 2", "link": "https://example.com/v2"}
    )
    done = await tutor.ok("POST", f"{given}/review", json={"decision": "approved"})
    assert done["status"] == "done"
    assert [(s["body"], s["decision"], s["feedback"]) for s in done["submissions"]] == [
        ("Version 1", "changes_requested", "Traitez aussi les dates."),
        ("Version 2", "approved", ""),
    ]
    assert (await tutor.call("POST", f"{given}/review", json={"decision": "approved"})).status_code == 409

    assert (await _titles(learner))[:4] == [
        "Travail validé",
        "Travail à reprendre",
        "Nouveau devoir",
        "Proposition d'accompagnement",
    ]
    assert (await _titles(tutor))[:3] == ["Travail rendu", "Travail rendu", "Accompagnement accepté"]
    # Le contenu rendu ne part jamais par e-mail.
    assert all("Version" not in mail.text for mail in mailer.outbox)


async def test_checkbox_assignment_does_not_touch_the_lesson(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    lesson = await db.scalar(
        select(Lesson).join(Course, Course.id == Lesson.course_id).where(Course.slug == "python-data-science")
    )
    assert lesson is not None
    before = await db.scalar(select(func.count()).select_from(LessonProgress))
    task = await _assign(tutor, link_id, kind="check", lessonId=str(lesson.id))
    assert task["lesson"] == {"id": str(lesson.id), "title": lesson.title}
    assert task["course"]["slug"] == "python-data-science"  # déduit de la leçon

    path = f"/me/assignments/{task['id']}"
    assert (await learner.call("POST", f"{path}/submissions", json={"body": "?"})).status_code == 409
    for _ in range(2):  # idempotent
        assert (await learner.ok("PUT", f"{path}/completion", json={"completed": True}))["status"] == "done"
    assert (await learner.ok("PUT", f"{path}/completion", json={"completed": False}))["status"] == "todo"
    await db.rollback()
    assert await db.scalar(select(func.count()).select_from(LessonProgress)) == before

    work = await _assign(tutor, link_id)
    refused = await learner.call("PUT", f"/me/assignments/{work['id']}/completion", json={"completed": True})
    assert refused.status_code == 409


async def test_edit_delete_and_filters(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    due = (date.today() + timedelta(days=5)).isoformat()
    task = await _assign(tutor, link_id, instructions="Avant", dueOn=due)
    path = f"/instructor/assignments/{task['id']}"

    changed = await tutor.ok("PATCH", path, json={"title": "Nouveau titre"})
    assert (changed["title"], changed["instructions"], changed["dueOn"]) == ("Nouveau titre", "Avant", due)
    assert (await tutor.ok("PATCH", path, json={"dueOn": None}))["dueOn"] is None
    past = (date.today() - timedelta(days=3)).isoformat()
    assert (await tutor.call("PATCH", path, json={"dueOn": past})).status_code == 422

    other = await _assign(tutor, link_id, title="À supprimer")
    await tutor.ok("DELETE", f"/instructor/assignments/{other['id']}", 204)
    assert (await learner.call("GET", f"/me/assignments/{other['id']}")).status_code == 404

    await learner.ok("POST", f"/me/assignments/{task['id']}/submissions", 201, json={"body": "Fait"})
    assert (await tutor.call("PATCH", path, json={"title": "Trop tard"})).status_code == 409
    assert (await tutor.call("DELETE", path)).status_code == 409

    query = [("status", "todo"), ("status", "changes_requested")]
    assert (await learner.ok("GET", "/me/assignments", params=query))["items"] == []
    listed = await tutor.ok(
        "GET", "/instructor/assignments", params={"status": "submitted", "mentorshipId": link_id}
    )
    assert [a["id"] for a in listed["items"]] == [task["id"]]
    unknown = {"mentorshipId": str(uuid.uuid4())}
    assert (await tutor.ok("GET", "/instructor/assignments", params=unknown))["items"] == []


async def test_assignments_are_paginated(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = uuid.UUID(await _link(tutor, learner))
    now = datetime.now(UTC)
    db.add_all(  # même date pour tous : l'identifiant départage
        Assignment(mentorship_id=link_id, kind=AssignmentKind.CHECK, title=f"Devoir {i}", created_at=now)
        for i in range(53)
    )
    await db.commit()
    first = await learner.ok("GET", "/me/assignments")
    second = await learner.ok("GET", "/me/assignments", params={"cursor": first["nextCursor"]})
    assert (len(first["items"]), len(second["items"]), second["nextCursor"]) == (50, 3, None)
    assert len({a["id"] for a in first["items"] + second["items"]}) == 53


@pytest.mark.parametrize(
    "body",
    [
        {"title": "ab"},
        {"title": "Consignes trop longues", "instructions": "x" * 5001},
        {"title": "Échéance passée", "dueOn": "2020-01-01"},
        {"title": "Leçon inconnue", "lessonId": str(uuid.uuid4())},
    ],
)
async def test_invalid_assignments(sign_in: SignIn, body: dict[str, Any]) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    response = await tutor.call("POST", f"/instructor/mentees/{link_id}/assignments", json=body)
    assert response.status_code == 422, response.text


async def test_submission_link_must_be_https(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    task = await _assign(tutor, await _link(tutor, learner))
    for link in ("http://example.com", "javascript:alert(1)", "https://a b"):
        response = await learner.call(
            "POST", f"/me/assignments/{task['id']}/submissions", json={"body": "Voici", "link": link}
        )
        assert response.status_code == 422, link


# ---------- Étanchéité ----------


async def test_nobody_else_reaches_a_link(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    task = await _assign(tutor, link_id)
    await learner.ok("POST", f"/me/assignments/{task['id']}/submissions", 201, json={"body": "Privé"})

    tutor_routes: list[tuple[str, str, Any]] = [
        ("POST", f"/instructor/mentees/{link_id}/end", None),
        ("POST", f"/instructor/mentees/{link_id}/assignments", {"title": "Intrusion"}),
        ("GET", f"/instructor/assignments/{task['id']}", None),
        ("PATCH", f"/instructor/assignments/{task['id']}", {"title": "Intrusion"}),
        ("DELETE", f"/instructor/assignments/{task['id']}", None),
        ("POST", f"/instructor/assignments/{task['id']}/review", {"decision": "approved"}),
    ]
    learner_routes: list[tuple[str, str, Any]] = [
        ("POST", f"/me/mentorships/{link_id}/accept", {"adultConfirmed": True}),
        ("POST", f"/me/mentorships/{link_id}/end", None),
        ("GET", f"/me/assignments/{task['id']}", None),
        ("POST", f"/me/assignments/{task['id']}/submissions", {"body": "Intrusion"}),
        ("PUT", f"/me/assignments/{task['id']}/completion", {"completed": True}),
    ]
    other_learner = await sign_in(OTHER_LEARNER)
    intruders = {"tutor": await sign_in(OTHER_TUTOR), "admin": await sign_in(ADMIN), "learner": other_learner}
    for name, person in intruders.items():
        for method, path, body in tutor_routes:
            response = await person.call(method, path, json=body)
            assert response.status_code == (403 if name == "learner" else 404), (name, method, path)
        for method, path, body in learner_routes:
            assert (await person.call(method, path, json=body)).status_code == 404, (name, method, path)
        assert (await person.ok("GET", "/me/assignments"))["items"] == []
        assert await person.ok("GET", "/me/mentorships") == []
    for person in (intruders["tutor"], intruders["admin"]):
        assert await person.ok("GET", "/instructor/mentees") == []
        assert (await person.ok("GET", "/instructor/assignments"))["items"] == []

    # Chaque côté du lien garde son rôle : le tuteur ne rend pas, l'élève ne corrige pas.
    for method, path, body in learner_routes:
        assert (await tutor.call(method, path, json=body)).status_code == 404, path
    for method, path, body in tutor_routes:
        assert (await learner.call(method, path, json=body)).status_code == 403, path

    # Sans session ni jeton CSRF.
    learner.client.cookies.clear()
    assert (await learner.call("GET", "/me/assignments")).status_code == 401
    tutor.headers = {}
    assert (await tutor.call("POST", f"/instructor/mentees/{link_id}/end")).status_code == 403


async def test_who_can_be_proposed(sign_in: SignIn, db: AsyncSession) -> None:
    tutor = await sign_in(TUTOR)
    outsider = await db.scalar(select(User.id).where(User.email == OUTSIDER))
    learner = await db.scalar(select(User).where(User.email == LEARNER))
    assert learner is not None

    async def propose(learner_id: Any) -> int:
        response = await tutor.call("POST", "/instructor/mentees", json={"learnerId": str(learner_id)})
        return response.status_code

    assert await propose(outsider) == 404
    assert await propose(uuid.uuid4()) == 404
    assert await propose(tutor.id) == 404

    learner.status = UserStatus.SUSPENDED
    await db.commit()
    assert await propose(learner.id) == 404
    learner.status = UserStatus.ACTIVE
    await db.execute(
        update(Enrollment).where(Enrollment.user_id == learner.id).values(status=EnrollmentStatus.REVOKED)
    )
    await db.commit()
    assert await propose(learner.id) == 404


async def test_linked_course_must_be_the_tutors_and_followed(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    path = f"/instructor/mentees/{link_id}/assignments"
    foreign = await db.scalar(select(Course.id).where(Course.instructor_id != uuid.UUID(tutor.id)).limit(1))
    own = await db.scalar(select(Course.id).where(Course.slug == "python-data-science"))
    body = {"title": "Devoir lié", "courseId": str(foreign)}
    assert (await tutor.call("POST", path, json=body)).status_code == 422

    body["courseId"] = str(own)
    assert (await tutor.call("POST", path, json=body)).status_code == 201
    # Remboursement : le cours ne se lie plus et disparaît de la progression ; le lien reste.
    await db.execute(
        update(Enrollment)
        .where(Enrollment.user_id == uuid.UUID(learner.id), Enrollment.course_id == own)
        .values(status=EnrollmentStatus.REVOKED)
    )
    await db.commit()
    assert (await tutor.call("POST", path, json=body)).status_code == 422
    [mentee] = await tutor.ok("GET", "/instructor/mentees")
    assert mentee["status"] == "active"
    assert str(own) not in {c["id"] for c in mentee["courses"]}


# ---------- Fin du lien ----------


async def test_ending_locks_the_tutor_out_and_keeps_the_learners_work(sign_in: SignIn) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    task = await _assign(tutor, link_id)
    await learner.ok("POST", f"/me/assignments/{task['id']}/submissions", 201, json={"body": "Mon travail"})
    for _ in range(2):  # idempotent
        await tutor.ok("POST", f"/instructor/mentees/{link_id}/end", 204)

    assert await tutor.ok("GET", "/instructor/mentees") == []
    assert (await tutor.ok("GET", "/instructor/assignments"))["items"] == []
    assert (await tutor.call("GET", f"/instructor/assignments/{task['id']}")).status_code == 404
    review = {"decision": "approved"}
    path = f"/instructor/assignments/{task['id']}/review"
    assert (await tutor.call("POST", path, json=review)).status_code == 404

    detail = await learner.ok("GET", f"/me/assignments/{task['id']}")
    assert detail["submissions"][0]["body"] == "Mon travail"
    response = await learner.call("POST", f"/me/assignments/{task['id']}/submissions", json={"body": "Suite"})
    assert response.status_code == 409
    [link] = await learner.ok("GET", "/me/mentorships")
    assert link["status"] == "ended"
    assert (await _titles(learner)).count("Accompagnement terminé") == 1

    # Fin décidée par le tuteur : il peut reproposer aussitôt.
    await tutor.ok("POST", "/instructor/mentees", 201, json={"learnerId": learner.id})


async def test_refusal_is_respected_for_30_days(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    body = {"learnerId": learner.id}
    link = await tutor.ok("POST", "/instructor/mentees", 201, json=body)
    assert (await tutor.call("POST", "/instructor/mentees", json=body)).status_code == 409  # déjà proposé
    await learner.ok("POST", f"/me/mentorships/{link['id']}/end", 204)
    assert (await _titles(tutor))[0] == "Proposition refusée"

    async def propose_after(days: int) -> int:
        await db.execute(
            update(Mentorship)
            .where(Mentorship.id == uuid.UUID(link["id"]))
            .values(ended_at=datetime.now(UTC) - timedelta(days=days))
        )
        await db.commit()
        return (await tutor.call("POST", "/instructor/mentees", json=body)).status_code

    assert await propose_after(29) == 409
    assert await propose_after(31) == 201


async def test_open_links_are_capped(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    people = [
        User(id=new_id(), email=f"eleve{i}@example.com", first_name="Élève", last_name=str(i))
        for i in range(MAX_OPEN_LINKS)
    ]
    db.add_all(people)
    await db.flush()
    db.add_all(Mentorship(tutor_id=uuid.UUID(tutor.id), learner_id=p.id) for p in people)
    await db.commit()
    response = await tutor.call("POST", "/instructor/mentees", json={"learnerId": learner.id})
    assert response.status_code == 409


# ---------- Concurrence ----------


async def test_simultaneous_actions_keep_one_result(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)

    async def race(person: Person, path: str, body: dict[str, Any]) -> list[int]:
        responses = await asyncio.gather(*(person.call("POST", path, json=body) for _ in range(4)))
        return sorted(r.status_code for r in responses)

    assert await race(tutor, "/instructor/mentees", {"learnerId": learner.id}) == [201, 409, 409, 409]
    [link] = await learner.ok("GET", "/me/mentorships")
    accept = f"/me/mentorships/{link['id']}/accept"
    assert await race(learner, accept, {"adultConfirmed": True}) == [200, 409, 409, 409]
    task = await _assign(tutor, link["id"])
    submit = f"/me/assignments/{task['id']}/submissions"
    assert await race(learner, submit, {"body": "Rendu"}) == [201, 409, 409, 409]
    review = f"/instructor/assignments/{task['id']}/review"
    assert await race(tutor, review, {"decision": "approved"}) == [200, 409, 409, 409]
    assert await db.scalar(select(func.count()).select_from(AssignmentSubmission)) == 1


async def test_database_refuses_two_open_links(sign_in: SignIn, db: AsyncSession) -> None:
    ids = [await db.scalar(select(User.id).where(User.email == email)) for email in (TUTOR, LEARNER)]
    db.add_all(Mentorship(tutor_id=ids[0], learner_id=ids[1]) for _ in range(2))
    with pytest.raises(IntegrityError, match="uq_mentorships_open"):
        await db.flush()


# ---------- Retard ----------


def test_overdue_follows_the_learners_day() -> None:
    now = datetime(2027, 1, 11, 2, 0, tzinfo=UTC)  # 11 janvier 3 h à Paris, 10 janvier 21 h à Montréal
    task = Assignment(due_on=date(2027, 1, 10), status=AssignmentStatus.TODO)
    assert is_overdue(task, User(timezone="Europe/Paris"), now)
    assert not is_overdue(task, User(timezone="America/Montreal"), now)
    task.due_on = date(2027, 1, 11)
    assert not is_overdue(task, User(timezone="Europe/Paris"), now)  # dû aujourd'hui
    task.due_on = date(2027, 1, 1)
    task.status = AssignmentStatus.SUBMITTED
    assert not is_overdue(task, User(timezone="Europe/Paris"), now)  # rendu : plus en retard


async def test_overdue_is_counted(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    task = await _assign(tutor, await _link(tutor, learner))
    await db.execute(update(Assignment).values(due_on=date.today() - timedelta(days=3)))
    await db.commit()
    [mentee] = await tutor.ok("GET", "/instructor/mentees")
    assert mentee["assignments"] == {"open": 1, "toReview": 0, "overdue": 1}
    assert (await learner.ok("GET", f"/me/assignments/{task['id']}"))["overdue"] is True


# ---------- Vie des comptes et des cours ----------


@pytest.mark.parametrize("changed", ["tutor", "learner"])
async def test_role_change_closes_links(sign_in: SignIn, db: AsyncSession, changed: str) -> None:
    tutor, learner, admin = await sign_in(TUTOR), await sign_in(LEARNER), await sign_in(ADMIN)
    await _link(tutor, learner)
    person, other, role = (
        (tutor, learner, "learner") if changed == "tutor" else (learner, tutor, "instructor")
    )
    await admin.ok("PATCH", f"/admin/users/{person.id}", json={"role": role})
    link = (await db.scalars(select(Mentorship))).one()
    assert (link.status, link.ended_by) == (MentorshipStatus.ENDED, None)
    assert (await _titles(other))[0] == "Accompagnement terminé"
    entry = await db.scalar(select(AuditLog).where(AuditLog.action == "user.role"))
    assert entry is not None
    assert entry.details["closed_mentorships"] == 1


async def test_suspension_keeps_the_link_and_lets_the_other_end_it(sign_in: SignIn) -> None:
    tutor, learner, admin = await sign_in(TUTOR), await sign_in(LEARNER), await sign_in(ADMIN)
    link_id = await _link(tutor, learner)
    await admin.ok("PATCH", f"/admin/users/{tutor.id}", json={"status": "suspended"})
    assert (await tutor.call("GET", "/instructor/mentees")).status_code == 401
    assert (await learner.ok("GET", "/me/mentorships"))[0]["status"] == "active"
    await learner.ok("POST", f"/me/mentorships/{link_id}/end", 204)


async def test_account_deletion_and_export(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, second = await sign_in(TUTOR), await sign_in(LEARNER), await sign_in(OTHER_LEARNER)
    for person in (learner, second):
        task = await _assign(tutor, await _link(tutor, person), instructions="Consigne")
        await person.ok(
            "POST", f"/me/assignments/{task['id']}/submissions", 201, json={"body": "Rendu privé"}
        )
        review = {"decision": "approved", "feedback": "Bravo"}
        await tutor.ok("POST", f"/instructor/assignments/{task['id']}/review", json=review)

    [mine] = (await learner.ok("GET", "/me/export"))["mentorships"]
    assert mine["role"] == "learner"
    assert mine["assignments"][0]["submissions"][0]["body"] == "Rendu privé"
    theirs = (await tutor.ok("GET", "/me/export"))["mentorships"]
    assert len(theirs) == 2
    assert theirs[0]["assignments"][0]["submissions"][0]["body"] is None  # appartient à l'élève
    assert theirs[0]["assignments"][0]["submissions"][0]["feedback"] == "Bravo"

    # Élève supprimé : son travail disparaît, celui des autres reste.
    await learner.ok("DELETE", "/me", 204, json={"password": SEED_PASSWORD})
    links = list(await db.scalars(select(Mentorship)))
    assert [str(link.learner_id) for link in links] == [second.id]
    assert await db.scalar(select(func.count()).select_from(AssignmentSubmission)) == 1

    # Tuteur supprimé : l'élève garde son travail, l'auteur est anonyme.
    await tutor.ok("DELETE", "/me", 204, json={"password": SEED_PASSWORD})
    [link] = await second.ok("GET", "/me/mentorships")
    assert (link["status"], link["tutor"]["lastName"]) == ("ended", "supprimé")
    [kept] = (await second.ok("GET", "/me/assignments"))["items"]
    assert kept["status"] == "done"


async def test_deleted_lesson_leaves_the_assignment(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    link_id = await _link(tutor, learner)
    lesson_id = await db.scalar(
        select(Lesson.id)
        .join(Course, Course.id == Lesson.course_id)
        .where(
            Course.slug == "python-data-science",
            Lesson.id.not_in(select(LessonProgress.lesson_id)),
        )
        .limit(1)
    )
    task = await _assign(tutor, link_id, lessonId=str(lesson_id))
    await db.execute(delete(Lesson).where(Lesson.id == lesson_id))
    await db.commit()
    detail = await learner.ok("GET", f"/me/assignments/{task['id']}")
    assert detail["lesson"] is None
    assert detail["course"] is not None


# ---------- Préférence et back-office ----------


async def test_mentoring_preference(sign_in: SignIn, db: AsyncSession, mailer: MemoryMailer) -> None:
    tutor, learner = await sign_in(TUTOR), await sign_in(LEARNER)
    old_front = {"courseUpdates": True, "learningReminders": True, "promotions": False, "newsletter": False}
    # Compte antérieur, sans la clé : active par défaut ; un front plus ancien ne la change pas.
    assert (await learner.ok("GET", "/me"))["preferences"]["mentoring"] is True
    off = await learner.ok("PUT", "/me/preferences", json={**old_front, "mentoring": False})
    assert off["preferences"]["mentoring"] is False
    kept = await learner.ok("PUT", "/me/preferences", json=old_front)
    assert kept["preferences"]["mentoring"] is False

    await tutor.ok("POST", "/instructor/mentees", 201, json={"learnerId": learner.id})
    assert mailer.outbox == []
    assert (await _titles(learner))[0] == "Proposition d'accompagnement"


async def test_backoffice_never_shows_the_exchanges(sign_in: SignIn) -> None:
    tutor, learner, admin = await sign_in(TUTOR), await sign_in(LEARNER), await sign_in(ADMIN)
    link = await tutor.ok(
        "POST", "/instructor/mentees", 201, json={"learnerId": learner.id, "goal": "secret-objectif"}
    )
    await learner.ok("POST", f"/me/mentorships/{link['id']}/accept", json={"adultConfirmed": True})
    task = await _assign(tutor, link["id"], title="secret-titre", instructions="secret-consigne")
    body = {"body": "secret-rendu", "link": "https://example.com/secret-lien"}
    detail = await learner.ok("POST", f"/me/assignments/{task['id']}/submissions", 201, json=body)
    review = {"decision": "approved", "feedback": "secret-retour"}
    await tutor.ok("POST", f"/instructor/assignments/{task['id']}/review", json=review)

    pages = {
        "mentorship": link["id"],
        "assignment": task["id"],
        "assignment-submission": detail["submissions"][0]["id"],
    }
    for identity, pk in pages.items():
        for path in (f"{identity}/list", f"{identity}/details/{pk}"):
            page = await admin.client.get(f"/api/internal/db/{path}")
            assert page.status_code == 200, path
            assert pk[:8] in page.text
            assert "secret-" not in page.text, path


async def test_ended_links_are_erased_after_12_months(sign_in: SignIn, db: AsyncSession) -> None:
    tutor, learner, other = await sign_in(TUTOR), await sign_in(LEARNER), await sign_in(OTHER_LEARNER)
    ended, active = await _link(tutor, learner), await _link(tutor, other)
    assignment = await _assign(tutor, ended)
    await learner.ok("POST", f"/me/assignments/{assignment['id']}/submissions", 201, json={"body": "Fait"})
    await _assign(tutor, active)
    await learner.ok("POST", f"/me/mentorships/{ended}/end", 204)
    ended_at = await db.scalar(select(Mentorship.ended_at).where(Mentorship.id == uuid.UUID(ended)))
    assert ended_at is not None

    async def cleanup(at: datetime) -> list[int]:
        await notification_jobs.nightly_cleanup.func(timestamp=int(at.timestamp()))
        return [
            await db.scalar(select(func.count()).select_from(model)) or 0
            for model in (Mentorship, Assignment, AssignmentSubmission)
        ]

    assert await cleanup(ended_at + RETENTION - timedelta(days=1)) == [2, 2, 1]
    assert await cleanup(ended_at + RETENTION + timedelta(days=1)) == [1, 1, 0]
