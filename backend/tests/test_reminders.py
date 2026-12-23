"""Jalon J2, clôture : rappels d'apprentissage (R14) et tâches planifiées du worker."""

import secrets
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.jobs import jobs, psycopg_conninfo
from app.core.mail import MemoryMailer
from app.modules.catalog.models import Course
from app.modules.identity.models import EmailToken, EmailTokenPurpose, User, UserSession
from app.modules.learning.models import ActivityDaily, Enrollment
from app.modules.notifications import jobs as notification_jobs
from app.modules.notifications.models import LearningReminder, Notification
from app.scripts.seed import seed_database

SEED_PASSWORD = "Pw-" + secrets.token_urlsafe(16)
LEARNER = "marie.dupont@example.com"
COURSE = "python-data-science"
# 15 janvier 2027 : 17 h 05 UTC = 18 h 05 à Paris (heure d'hiver).
AT_SIX_PM_PARIS = datetime(2027, 1, 15, 17, 5, tzinfo=UTC)
TODAY = date(2027, 1, 15)


@pytest.fixture
async def learner(db: AsyncSession) -> User:
    """Marie, inscrite depuis un mois à un cours qu'elle n'a pas terminé."""
    await seed_database(db, SEED_PASSWORD)
    user = await db.scalar(select(User).where(User.email == LEARNER))
    course = await db.scalar(select(Course).where(Course.slug == COURSE))
    assert user is not None
    assert course is not None
    db.add(
        Enrollment(
            user_id=user.id,
            course_id=course.id,
            enrolled_at=AT_SIX_PM_PARIS - timedelta(days=40),
            last_activity_at=AT_SIX_PM_PARIS - timedelta(days=40),
        )
    )
    await db.commit()
    return user


async def _active_on(db: AsyncSession, user: User, *days: date) -> None:
    for day in days:
        db.add(ActivityDaily(user_id=user.id, day=day, minutes=20))
    await db.commit()


async def _run(mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch, now: datetime) -> int:
    monkeypatch.setattr(notification_jobs, "get_mailer", lambda: mailer)
    return await notification_jobs.run_learning_reminders(now)


async def _titles(db: AsyncSession, user: User) -> list[str]:
    return list(await db.scalars(select(Notification.title).where(Notification.user_id == user.id)))


async def test_streak_reminder_at_six_pm_local_once_a_day(
    db: AsyncSession, learner: User, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _active_on(db, learner, TODAY - timedelta(days=2), TODAY - timedelta(days=1))
    # Pas à 17 h.
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS - timedelta(hours=1)) == 0
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == 1
    # Une seconde exécution dans la même heure n'envoie rien.
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS + timedelta(minutes=20)) == 0
    assert "Votre série est en jeu" in await _titles(db, learner)
    message = await db.scalar(
        select(Notification.message).where(Notification.title == "Votre série est en jeu")
    )
    assert message is not None
    assert "2 jours d'affilée" in message
    [mail] = mailer.outbox
    assert mail.to == LEARNER
    assert "Rappels d'apprentissage" in mail.text


async def test_no_reminder_after_learning_today(
    db: AsyncSession, learner: User, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _active_on(db, learner, TODAY - timedelta(days=1), TODAY)
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == 0


@pytest.mark.parametrize(("idle", "expected"), [(3, 0), (7, 1), (8, 0), (14, 1), (28, 1), (35, 0)])
async def test_inactivity_reminder_once_a_week_for_four_weeks(
    db: AsyncSession,
    learner: User,
    mailer: MemoryMailer,
    monkeypatch: pytest.MonkeyPatch,
    idle: int,
    expected: int,
) -> None:
    await _active_on(db, learner, TODAY - timedelta(days=idle))
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == expected
    if expected:
        assert sorted(await _titles(db, learner)) == ["Bienvenue sur LearnHub", "On reprend ?"]
        reminder = await db.scalar(select(LearningReminder))
        assert reminder is not None
        assert reminder.kind == "inactive"


async def test_preference_off_or_course_finished_means_no_reminder(
    db: AsyncSession, learner: User, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _active_on(db, learner, TODAY - timedelta(days=1))
    learner.preferences = {**learner.preferences, "learningReminders": False}
    await db.commit()
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == 0

    learner.preferences = {**learner.preferences, "learningReminders": True}
    enrollment = await db.scalar(select(Enrollment).where(Enrollment.user_id == learner.id))
    assert enrollment is not None
    enrollment.completed_at = AT_SIX_PM_PARIS - timedelta(days=1)
    await db.commit()
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == 0
    assert not mailer.outbox


async def test_reminder_follows_the_learner_time_zone(
    db: AsyncSession, learner: User, mailer: MemoryMailer, monkeypatch: pytest.MonkeyPatch
) -> None:
    learner.timezone = "America/New_York"
    await db.commit()
    await _active_on(db, learner, TODAY - timedelta(days=1))
    assert await _run(mailer, monkeypatch, AT_SIX_PM_PARIS) == 0  # 12 h 05 à New York
    six_pm_new_york = datetime(2027, 1, 15, 23, 5, tzinfo=UTC)
    assert await _run(mailer, monkeypatch, six_pm_new_york) == 1


async def test_nightly_cleanup_purges_old_read_notifications(db: AsyncSession, learner: User) -> None:
    now = datetime.now(UTC)
    db.add_all(
        [
            Notification(
                user_id=learner.id,
                kind="info",
                title="Ancienne",
                message="…",
                read_at=now - timedelta(days=200),
            ),
            Notification(user_id=learner.id, kind="info", title="Récente", message="…", read_at=now),
        ]
    )
    await db.commit()
    await notification_jobs.nightly_cleanup.func(timestamp=int(now.timestamp()))
    assert sorted(await _titles(db, learner)) == ["Bienvenue sur LearnHub", "Récente"]


async def test_nightly_cleanup_purges_expired_sessions_and_email_links(
    db: AsyncSession, learner: User
) -> None:
    now = datetime.now(UTC)
    old, recent = now - timedelta(days=40), now - timedelta(days=10)
    user_id = learner.id

    def session(label: str, **times: datetime) -> UserSession:
        return UserSession(
            user_id=user_id,
            token_hash=label.encode(),
            expires_at=times.get("expires_at", now + timedelta(days=1)),
            revoked_at=times.get("revoked_at"),
            ip="192.0.2.1",
            user_agent=label,
        )

    def token(label: str, **times: datetime) -> EmailToken:
        return EmailToken(
            user_id=user_id,
            purpose=EmailTokenPurpose.VERIFY,
            token_hash=label.encode(),
            expires_at=times.get("expires_at", now + timedelta(days=1)),
            used_at=times.get("used_at"),
        )

    db.add_all(
        [
            session("active"),
            session("expirée il y a 10 jours", expires_at=recent),
            session("expirée il y a 40 jours", expires_at=old),
            session("révoquée il y a 40 jours", revoked_at=old),
            token("valide"),
            token("utilisé il y a 3 jours", used_at=now - timedelta(days=3)),
            token("utilisé il y a 10 jours", used_at=recent),
            token("expiré il y a 10 jours", expires_at=recent),
        ]
    )
    await db.commit()
    await notification_jobs.nightly_cleanup.func(timestamp=int(now.timestamp()))
    db.expire_all()
    sessions = await db.scalars(select(UserSession.user_agent).where(UserSession.user_id == user_id))
    assert sorted(str(agent) for agent in sessions) == ["active", "expirée il y a 10 jours"]
    tokens = await db.scalars(select(EmailToken.token_hash).where(EmailToken.user_id == user_id))
    assert sorted(t.decode() for t in tokens) == ["utilisé il y a 3 jours", "valide"]


async def test_worker_schedule_and_schema(db: AsyncSession) -> None:
    periodic = {task.task.name: task.cron for task in jobs.periodic_registry.periodic_tasks.values()}
    assert periodic == {
        "learning_reminders": "2 * * * *",
        "mentoring_reminders": "4 * * * *",
        "publish_scheduled": "*/5 * * * *",
        "nightly_cleanup": "17 3 * * *",
    }
    # Le schéma de procrastinate est créé par la migration 0010.
    assert await db.scalar(text("SELECT to_regclass('procrastinate_jobs') IS NOT NULL"))
    assert await db.scalar(select(func.count()).select_from(text("procrastinate_jobs"))) == 0


def test_psycopg_conninfo_from_sqlalchemy_url() -> None:
    assert (
        psycopg_conninfo("postgresql+asyncpg://u:p@db:5432/app?ssl=require")
        == "postgresql://u:p@db:5432/app?sslmode=require"
    )
