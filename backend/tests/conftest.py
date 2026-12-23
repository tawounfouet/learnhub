"""Tests contre un vrai PostgreSQL 16 (base `learnhub_test`, ou `LH_TEST_DATABASE_URL`).

La base est remise à zéro par les migrations Alembic au début de la session (downgrade puis
upgrade : les deux sens sont donc testés), et vidée avant chaque test.
"""

import os
import subprocess
import sys
from collections.abc import AsyncIterator
from pathlib import Path

TEST_DB_URL = os.environ.get(
    "LH_TEST_DATABASE_URL", "postgresql+asyncpg://learnhub:learnhub@localhost:5432/learnhub_test"
)
# Les tests ne lisent pas le fichier .env du développeur : seules ces valeurs comptent.
os.environ["LH_ENV_FILE"] = ""
os.environ["LH_DATABASE_URL"] = TEST_DB_URL
os.environ["LH_ENVIRONMENT"] = "test"
os.environ["LH_ALLOWED_ORIGINS"] = '["https://app.learnhub.test"]'

import httpx  # noqa: E402
import pytest  # noqa: E402
from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession  # noqa: E402

from app.core.db import get_sessionmaker  # noqa: E402
from app.core.mail import MemoryMailer, get_mailer  # noqa: E402
from app.main import app  # noqa: E402

BACKEND_DIR = Path(__file__).resolve().parent.parent

TABLES = (
    "message_reports, mentorship_messages, appointments, mentoring_reminders, assignment_submissions, "
    "assignments, mentorships, "
    "rate_limit_buckets, storage_garbage, audit_log, payments, notification_outbox, learning_reminders, "
    "notifications, comments, course_reviews, activity_daily, lesson_progress, certificates, enrollments, "
    "procrastinate_periodic_defers, procrastinate_jobs, resources, quiz_questions, lessons, modules, videos, "
    "media_uploads, courses, email_tokens, sessions, users"
)


def alembic(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND_DIR,
        env={**os.environ, "LH_DATABASE_URL": TEST_DB_URL},
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture(scope="session", autouse=True)
def migrated_database() -> None:
    for args in (("downgrade", "base"), ("upgrade", "head")):
        result = alembic(*args)
        assert result.returncode == 0, result.stderr


@pytest.fixture(autouse=True)
async def clean_state() -> None:
    async with get_sessionmaker()() as db, db.begin():
        await db.execute(text(f"TRUNCATE {TABLES} RESTART IDENTITY CASCADE"))


@pytest.fixture
def mailer() -> MemoryMailer:
    memory = MemoryMailer()
    app.dependency_overrides[get_mailer] = lambda: memory
    return memory


@pytest.fixture
async def client(mailer: MemoryMailer) -> AsyncIterator[httpx.AsyncClient]:
    # HTTPS : le cookie de session est `Secure`.
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture
async def db() -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as session:
        yield session
