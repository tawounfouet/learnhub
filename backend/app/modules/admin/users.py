"""Gestion des comptes par les admins : liste, création sur invitation, rôle, suspension."""

import uuid

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cursor import decode_cursor, encode_cursor
from app.core.errors import ApiError, not_found
from app.core.mail import Mailer
from app.core.tasks import TaskQueue
from app.modules.admin.models import audit
from app.modules.admin.schemas import AdminUserOut, AdminUserPage, NewUserIn, UserPatchIn
from app.modules.catalog.models import Course
from app.modules.identity.models import DEFAULT_PREFERENCES, EmailTokenPurpose, User, UserRole, UserStatus
from app.modules.identity.service import (
    INVITATION_TTL,
    ensure_not_last_admin,
    invitation_mail,
    issue_email_token,
    profile_out,
    revoke_user_sessions,
)
from app.modules.learning.models import Enrollment, EnrollmentStatus
from app.modules.mentoring.lifecycle import close_links
from app.modules.notifications.outbox import enqueue_mail, process_outbox_batch

PAGE_SIZE = 50


async def _counts(
    db: AsyncSession, user_ids: list[uuid.UUID]
) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, int]]:
    if not user_ids:
        return {}, {}
    enrollments: dict[uuid.UUID, int] = dict(
        (
            await db.execute(
                select(Enrollment.user_id, func.count())
                .where(Enrollment.user_id.in_(user_ids), Enrollment.status == EnrollmentStatus.ACTIVE)
                .group_by(Enrollment.user_id)
            )
        ).all()
    )
    owned: dict[uuid.UUID, int] = dict(
        (
            await db.execute(
                select(Course.instructor_id, func.count())
                .where(Course.instructor_id.in_(user_ids))
                .group_by(Course.instructor_id)
            )
        ).all()
    )
    return enrollments, owned


async def _row(db: AsyncSession, user: User) -> AdminUserOut:
    enrollments, owned = await _counts(db, [user.id])
    return AdminUserOut(
        user=profile_out(user),
        enrollments=enrollments.get(user.id, 0),
        courses_owned=owned.get(user.id, 0),
        last_active_at=user.last_active_at,
    )


async def list_users(
    db: AsyncSession,
    *,
    q: str | None,
    role: UserRole | None,
    status: UserStatus | None,
    cursor: str | None,
) -> AdminUserPage:
    """Comptes non anonymisés, les plus récents d'abord."""
    stmt = select(User).where(User.anonymized_at.is_(None))
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                User.email.ilike(pattern),
                func.concat(User.first_name, " ", User.last_name).ilike(pattern),
            )
        )
    if role is not None:
        stmt = stmt.where(User.role == role)
    if status is not None:
        stmt = stmt.where(User.status == status)
    if cursor:
        joined_at, user_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(User.joined_at < joined_at, (User.joined_at == joined_at) & (User.id < user_id))
        )
    users = list(await db.scalars(stmt.order_by(User.joined_at.desc(), User.id.desc()).limit(PAGE_SIZE + 1)))
    more = len(users) > PAGE_SIZE
    users = users[:PAGE_SIZE]
    enrollments, owned = await _counts(db, [u.id for u in users])
    return AdminUserPage(
        items=[
            AdminUserOut(
                user=profile_out(u),
                enrollments=enrollments.get(u.id, 0),
                courses_owned=owned.get(u.id, 0),
                last_active_at=u.last_active_at,
            )
            for u in users
        ],
        next_cursor=encode_cursor(users[-1].joined_at, users[-1].id) if more else None,
    )


async def create_user(
    db: AsyncSession, admin: User, body: NewUserIn, tasks: TaskQueue, mailer: Mailer
) -> AdminUserOut:
    """Compte sans mot de passe : l'invitation envoyée par e-mail permet de le choisir."""
    email = str(body.email).lower()
    if await db.scalar(select(User.id).where(User.email == email)) is not None:
        raise ApiError(
            "conflict",
            409,
            "Un compte existe déjà avec cette adresse e-mail.",
            errors=[{"field": "email", "message": "Adresse déjà utilisée."}],
        )
    user = User(
        email=email,
        first_name=body.first_name,
        last_name=body.last_name,
        role=body.role,
        status=UserStatus.ACTIVE,
        preferences=dict(DEFAULT_PREFERENCES),
        interests=[],
    )
    db.add(user)
    await db.flush()
    token = await issue_email_token(db, user, EmailTokenPurpose.RESET, ttl_seconds=INVITATION_TTL)
    event_id = await enqueue_mail(db, invitation_mail(user, token, admin), ttl_seconds=INVITATION_TTL)
    tasks.enqueue(process_outbox_batch, mailer, only_id=event_id)
    audit(db, admin.id, "user.create", "user", user.id, role=user.role.value)
    await db.refresh(user)
    return await _row(db, user)


async def update_user(db: AsyncSession, admin: User, user_id: uuid.UUID, body: UserPatchIn) -> AdminUserOut:
    """Changer le rôle ou suspendre révoque aussitôt toutes les sessions du compte."""
    user = await db.get(User, user_id, with_for_update=True)
    if user is None or user.anonymized_at is not None:
        raise not_found("Utilisateur")
    role_change = body.role is not None and body.role is not user.role
    suspend = body.status is UserStatus.SUSPENDED and user.status is UserStatus.ACTIVE
    reactivate = body.status is UserStatus.ACTIVE and user.status is UserStatus.SUSPENDED
    if user.id == admin.id and (role_change or suspend):
        raise ApiError(
            "last_admin", 409, "Vous ne pouvez ni changer votre propre rôle ni suspendre votre compte."
        )
    if (role_change and body.role is not UserRole.ADMIN) or suspend:
        await ensure_not_last_admin(db, user)

    if role_change and body.role is not None:
        before = user.role.value
        user.role = body.role
        # Tuteur et élève dépendent du rôle : tout changement ferme les accompagnements ouverts.
        closed = await close_links(db, user.id)
        audit(
            db,
            admin.id,
            "user.role",
            "user",
            user.id,
            before=before,
            after=user.role.value,
            closed_mentorships=closed or None,
        )
    if suspend:
        user.status = UserStatus.SUSPENDED
        audit(db, admin.id, "user.suspend", "user", user.id)
    elif reactivate:
        user.status = UserStatus.ACTIVE
        user.failed_logins = 0
        user.locked_until = None
        audit(db, admin.id, "user.reactivate", "user", user.id)
    if role_change or suspend:
        await revoke_user_sessions(db, user.id)
    await db.flush()
    return await _row(db, user)
