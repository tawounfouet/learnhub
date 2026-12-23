"""Tâches planifiées des notifications, exécutées par le worker (`python -m app.scripts.worker`)."""

import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.jobs import jobs
from app.core.mail import get_mailer
from app.core.rate_limit import cleanup_expired_buckets
from app.core.storage import get_storage
from app.core.tasks import TaskQueue
from app.modules.identity.service import purge_expired_credentials
from app.modules.media.garbage import collect_garbage
from app.modules.media.service import purge_pending
from app.modules.mentoring.lifecycle import purge_ended as purge_ended_mentorships
from app.modules.mentoring.reminders import send_mentoring_reminders
from app.modules.notifications.reminders import send_learning_reminders
from app.modules.notifications.service import Notifier, purge_old
from app.modules.payments.service import purge_pending as purge_pending_payments
from app.modules.studio.lifecycle import publish_due, purge_trash

log = logging.getLogger(__name__)


async def _run_notifying(
    action: Callable[[AsyncSession, Notifier, datetime], Awaitable[int]], now: datetime, failure: str
) -> int:
    """Une transaction ; les e-mails, enregistrés dans l'outbox, partent après la validation."""
    queue = TaskQueue()
    async with get_sessionmaker()() as db, db.begin():
        count = await action(db, Notifier(db, queue, get_mailer()), now)
    for func, args, kwargs in queue.take():
        try:
            await func(*args, **kwargs)
        except Exception:
            log.error("%s : le worker de l'outbox reprendra l'envoi.", failure)
    return count


async def run_learning_reminders(now: datetime) -> int:
    return await _run_notifying(send_learning_reminders, now, "Envoi immédiat d'un rappel en échec")


# Chaque heure (minute 2) : les rappels partent à 18 h dans le fuseau de chaque apprenant.
@jobs.periodic(cron="2 * * * *")
@jobs.task(name="learning_reminders", queue="periodic", queueing_lock="learning_reminders")
async def learning_reminders(timestamp: int) -> None:
    sent = await run_learning_reminders(datetime.fromtimestamp(timestamp, UTC))
    log.info("Rappels d'apprentissage envoyés : %s", sent)


async def run_mentoring_reminders(now: datetime) -> int:
    return await _run_notifying(send_mentoring_reminders, now, "Envoi immédiat d'un rappel en échec")


# Chaque heure (minute 4) : rendez-vous et devoirs du lendemain, à 18 h dans le fuseau de chacun.
@jobs.periodic(cron="4 * * * *")
@jobs.task(name="mentoring_reminders", queue="periodic", queueing_lock="mentoring_reminders")
async def mentoring_reminders(timestamp: int) -> None:
    sent = await run_mentoring_reminders(datetime.fromtimestamp(timestamp, UTC))
    log.info("Rappels d'accompagnement envoyés : %s", sent)


async def run_publish_scheduled(now: datetime) -> int:
    """Publie les cours planifiés arrivés à l'heure."""
    return await _run_notifying(publish_due, now, "Envoi immédiat d'une notification de publication en échec")


# Toutes les 5 minutes : cours planifiés (Studio, lot 3).
@jobs.periodic(cron="*/5 * * * *")
@jobs.task(name="publish_scheduled", queue="periodic", queueing_lock="publish_scheduled")
async def publish_scheduled(timestamp: int) -> None:
    published = await run_publish_scheduled(datetime.fromtimestamp(timestamp, UTC))
    if published:
        log.info("Cours planifiés publiés : %s", published)


# Chaque nuit : notifications lues depuis plus de 6 mois, corbeille des cours (30 jours), dépôts de
# fichiers abandonnés (plus de 24 h), compteurs de limite de débit expirés, sessions et liens
# d'e-mail périmés (30 et 7 jours), accompagnements terminés depuis plus de 12 mois.
@jobs.periodic(cron="17 3 * * *")
@jobs.task(name="nightly_cleanup", queue="periodic", queueing_lock="nightly_cleanup")
async def nightly_cleanup(timestamp: int) -> None:
    now = datetime.fromtimestamp(timestamp, UTC)
    async with get_sessionmaker()() as db, db.begin():
        purged = await purge_old(db, now)
    async with get_sessionmaker()() as db, db.begin():
        old_sessions, old_tokens = await purge_expired_credentials(db, now)
    async with get_sessionmaker()() as db, db.begin():
        mentorships = await purge_ended_mentorships(db, now)
    # Avant la collecte des fichiers : les fichiers des cours supprimés rejoignent la file.
    async with get_sessionmaker()() as db, db.begin():
        trash_deleted, trash_archived = await purge_trash(db, now)
    uploads = 0
    erased = 0
    if get_settings().storage_enabled:
        async with get_sessionmaker()() as db, db.begin():
            uploads = await purge_pending(db, now)
        async with get_sessionmaker()() as db, db.begin():
            erased = await collect_garbage(db, get_storage(), now)
    async with get_sessionmaker()() as db, db.begin():
        sessions = await purge_pending_payments(db)
    await cleanup_expired_buckets()
    log.info(
        "Notifications purgées : %s ; dépôts abandonnés supprimés : %s ; fichiers retirés effacés : %s ; "
        "paiements non aboutis : %s ; corbeille : %s supprimés, %s archivés ; "
        "sessions périmées : %s ; liens d'e-mail périmés : %s ; "
        "accompagnements effacés : %s",
        purged,
        uploads,
        erased,
        sessions,
        trash_deleted,
        trash_archived,
        old_sessions,
        old_tokens,
        mentorships,
    )
