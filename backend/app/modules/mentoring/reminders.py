"""Rappels de la veille : rendez-vous confirmés et devoirs à terminer le lendemain.

Chaque heure, le worker passe en revue les personnes concernées. À 18 h dans leur fuseau, chacune
reçoit un seul message qui réunit ce qui l'attend le lendemain. Dans l'application toujours ; par
e-mail si la préférence `mentoring` l'autorise.
"""

import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.modules.identity.models import User, UserStatus
from app.modules.learning.service import local_day, user_zone
from app.modules.mentoring.appointments import AGENDA_LINKS
from app.modules.mentoring.links import OPEN_STATUSES, full_name
from app.modules.mentoring.models import (
    Appointment,
    AppointmentStatus,
    Assignment,
    MentoringReminder,
    MentoringSide,
    Mentorship,
    MentorshipStatus,
)
from app.modules.notifications.models import NotificationKind
from app.modules.notifications.service import Notifier

REMINDER_HOUR = 18


async def send_mentoring_reminders(db: AsyncSession, notifier: Notifier, now: datetime) -> int:
    """Envoie les rappels dus à cet instant. Idempotent : relancé dans la même heure, il n'envoie rien."""
    lines: dict[tuple[uuid.UUID, MentoringSide], list[str]] = defaultdict(list)
    people: dict[uuid.UUID, User] = {}

    def is_due(user: User) -> bool:
        return (
            user.status is UserStatus.ACTIVE
            and user.anonymized_at is None
            and now.astimezone(user_zone(user)).hour == REMINDER_HOUR
        )

    def tomorrow(user: User) -> date:
        return local_day(user, now) + timedelta(days=1)

    def add(user: User, side: MentoringSide, line: str) -> None:
        people[user.id] = user
        lines[user.id, side].append(line)

    Tutor, Learner = aliased(User), aliased(User)
    # De 18 h à la fin du lendemain : 31 h au plus, changement d'heure compris.
    meetings = await db.execute(
        select(Appointment, Tutor, Learner)
        .join(Mentorship, Mentorship.id == Appointment.mentorship_id)
        .join(Tutor, Tutor.id == Mentorship.tutor_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
        .where(
            Mentorship.status == MentorshipStatus.ACTIVE,
            Appointment.status == AppointmentStatus.CONFIRMED,
            Appointment.starts_at > now,
            Appointment.starts_at < now + timedelta(hours=31),
        )
        .order_by(Appointment.starts_at, Appointment.id)
    )
    for meeting, tutor, learner in meetings.all():
        for reader, other, side in (
            (tutor, learner, MentoringSide.TUTOR),
            (learner, tutor, MentoringSide.LEARNER),
        ):
            if is_due(reader) and local_day(reader, meeting.starts_at) == tomorrow(reader):
                hour = f"{meeting.starts_at.astimezone(user_zone(reader)):%H:%M}"
                add(reader, side, f"{hour} : « {meeting.title} » avec {full_name(other)}.")

    # Le jour du lendemain diffère d'un fuseau à l'autre : bornes larges, puis contrôle par personne.
    tasks = await db.execute(
        select(Assignment, Learner)
        .join(Mentorship, Mentorship.id == Assignment.mentorship_id)
        .join(Learner, Learner.id == Mentorship.learner_id)
        .where(
            Mentorship.status == MentorshipStatus.ACTIVE,
            Assignment.status.in_(OPEN_STATUSES),
            Assignment.due_on.between(now.date(), now.date() + timedelta(days=2)),
        )
        .order_by(Assignment.created_at, Assignment.id)
    )
    for task, learner in tasks.all():
        if is_due(learner) and task.due_on == tomorrow(learner):
            add(learner, MentoringSide.LEARNER, f"À terminer : « {task.title} ».")

    sent = 0
    for (user_id, side), items in lines.items():
        user = people[user_id]
        inserted = await db.scalar(
            insert(MentoringReminder)
            .values(user_id=user_id, local_day=local_day(user, now))
            .on_conflict_do_nothing()
            .returning(MentoringReminder.user_id)
        )
        if inserted is None:
            continue  # déjà rappelé aujourd'hui
        await notifier.send(
            user,
            kind=NotificationKind.INFO,
            title="Demain dans votre accompagnement",
            message=" ".join(items),
            link=AGENDA_LINKS[side],
            email="mentoring",
            email_body="\n".join(items),
        )
        sent += 1
    return sent
