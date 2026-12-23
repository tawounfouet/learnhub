"""Routes d'administration (docs/API.md, section 5)."""

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, status

from app.core.db import DbSession
from app.core.errors import validation_error
from app.core.mail import Mailer, get_mailer
from app.core.tasks import Tasks
from app.modules.admin import audit_log, dashboard, message_reports, moderation, reviews, users
from app.modules.admin.schemas import (
    AdminDashboardOut,
    AdminReportsOut,
    AdminReviewOut,
    AdminReviewPage,
    AdminUserOut,
    AdminUserPage,
    AuditPage,
    MessageReportDetailOut,
    MessageReportPage,
    ModerationCourseOut,
    ModerationIn,
    NewUserIn,
    ReportDecisionIn,
    ReviewPatchIn,
    UserPatchIn,
)
from app.modules.identity.deps import AdminAuth
from app.modules.identity.models import UserRole, UserStatus
from app.modules.notifications.service import NotifierDep

router = APIRouter(prefix="/admin", tags=["Administration"])


@router.get("/moderation/courses", response_model=list[ModerationCourseOut])
async def moderation_courses(auth: AdminAuth, db: DbSession) -> list[ModerationCourseOut]:
    return await moderation.list_courses(db)


@router.post("/courses/{course_id}/moderation", response_model=ModerationCourseOut)
async def moderate_course(
    course_id: uuid.UUID, body: ModerationIn, auth: AdminAuth, db: DbSession, notifier: NotifierDep
) -> ModerationCourseOut:
    return await moderation.moderate(db, auth.user, course_id, body, notifier)


@router.get("/users", response_model=AdminUserPage)
async def list_users(
    auth: AdminAuth,
    db: DbSession,
    q: Annotated[str | None, Query(max_length=100)] = None,
    role: UserRole | None = None,
    user_status: Annotated[UserStatus | None, Query(alias="status")] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> AdminUserPage:
    return await users.list_users(db, q=q, role=role, status=user_status, cursor=cursor)


@router.post("/users", response_model=AdminUserOut, status_code=status.HTTP_201_CREATED)
async def create_user(
    body: NewUserIn,
    auth: AdminAuth,
    db: DbSession,
    tasks: Tasks,
    mailer: Annotated[Mailer, Depends(get_mailer)],
) -> AdminUserOut:
    return await users.create_user(db, auth.user, body, tasks, mailer)


@router.patch("/users/{user_id}", response_model=AdminUserOut)
async def update_user(user_id: uuid.UUID, body: UserPatchIn, auth: AdminAuth, db: DbSession) -> AdminUserOut:
    return await users.update_user(db, auth.user, user_id, body)


@router.get("/reviews", response_model=AdminReviewPage)
async def list_reviews(
    auth: AdminAuth,
    db: DbSession,
    state: Literal["visible", "hidden", "all"] = "all",
    q: Annotated[str | None, Query(max_length=100)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> AdminReviewPage:
    return await reviews.list_reviews(db, state=state, q=q, cursor=cursor)


@router.patch("/reviews/{review_id}", response_model=AdminReviewOut)
async def set_review_hidden(
    review_id: uuid.UUID, body: ReviewPatchIn, auth: AdminAuth, db: DbSession
) -> AdminReviewOut:
    return await reviews.set_hidden(db, auth.user, review_id, body)


@router.get("/message-reports", response_model=MessageReportPage)
async def list_message_reports(
    auth: AdminAuth,
    db: DbSession,
    state: Literal["open", "resolved"] = "open",
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> MessageReportPage:
    """Signalements, sans le texte des messages."""
    return await message_reports.list_reports(db, state=state, cursor=cursor)


@router.post("/message-reports/{report_id}/open", response_model=MessageReportDetailOut)
async def open_message_report(report_id: uuid.UUID, auth: AdminAuth, db: DbSession) -> MessageReportDetailOut:
    """Affiche le message signalé. Chaque lecture est inscrite au journal d'audit."""
    return await message_reports.open_report(db, auth.user, report_id)


@router.post("/message-reports/{report_id}/resolve", response_model=MessageReportDetailOut)
async def resolve_message_report(
    report_id: uuid.UUID, body: ReportDecisionIn, auth: AdminAuth, db: DbSession, notifier: NotifierDep
) -> MessageReportDetailOut:
    return await message_reports.resolve(db, auth.user, report_id, body.decision, notifier)


@router.get("/audit-log", response_model=AuditPage)
async def list_audit_log(
    auth: AdminAuth,
    db: DbSession,
    action: Annotated[str | None, Query(max_length=50)] = None,
    target_type: Annotated[str | None, Query(alias="targetType", max_length=30)] = None,
    cursor: Annotated[str | None, Query(max_length=200)] = None,
) -> AuditPage:
    return await audit_log.list_entries(db, action=action, target_type=target_type, cursor=cursor)


@router.get("/dashboard", response_model=AdminDashboardOut)
async def admin_dashboard(auth: AdminAuth, db: DbSession) -> AdminDashboardOut:
    return await dashboard.dashboard(db, auth.user)


@router.get("/reports", response_model=AdminReportsOut)
async def admin_reports(
    auth: AdminAuth, db: DbSession, months: Annotated[int, Query(description="3, 6 ou 12")] = 6
) -> AdminReportsOut:
    if months not in (3, 6, 12):
        raise validation_error("Période de 3, 6 ou 12 mois.", "months")
    return await dashboard.reports(db, auth.user, months)
