"""Schémas de la modération des cours (docs/API.md, section 5)."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import EmailStr, Field, StringConstraints

from app.modules.catalog.schemas import CourseCardOut, PublicUserOut
from app.modules.identity.models import UserRole, UserStatus
from app.modules.identity.schemas import CamelModel, Name, ProfileOut
from app.modules.mentoring.models import MessageRemoval, ReportStatus

Decision = Literal["publish", "reject", "unpublish", "approve_revision"]
# Identifiant de vidéo YouTube : 11 caractères.
YoutubeId = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9_-]{11}$")]


class PendingYoutubeOut(CamelModel):
    video_id: uuid.UUID
    lesson_title: str
    # Fichier à publier sur la chaîne LearnHub ; URL pré-signée R2 au jalon J4.
    download_url: str | None = None


class ModerationCourseOut(CourseCardOut):
    review_note: str | None = None
    revision_requested_at: datetime | None = None
    pending_youtube: list[PendingYoutubeOut] = Field(default_factory=list)


class YoutubeIdIn(CamelModel):
    video_id: uuid.UUID
    youtube_id: YoutubeId


class ModerationIn(CamelModel):
    decision: Decision
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] | None = None
    youtube_ids: list[YoutubeIdIn] = Field(default_factory=list, max_length=100)


# ---------- Utilisateurs ----------


class AdminUserOut(CamelModel):
    """`ProfileOut` plus les informations utiles à l'admin."""

    user: ProfileOut
    enrollments: int
    courses_owned: int
    last_active_at: datetime


class AdminUserPage(CamelModel):
    items: list[AdminUserOut]
    next_cursor: str | None


class NewUserIn(CamelModel):
    first_name: Name
    last_name: Name
    email: EmailStr
    role: UserRole


class UserPatchIn(CamelModel):
    role: UserRole | None = None
    status: UserStatus | None = None


# ---------- Avis ----------


class ReviewCourseOut(CamelModel):
    id: uuid.UUID
    slug: str
    title: str


class AdminReviewOut(CamelModel):
    id: uuid.UUID
    course: ReviewCourseOut
    author: PublicUserOut
    rating: int
    body: str
    created_at: datetime
    updated_at: datetime
    hidden: bool
    hidden_at: datetime | None = None
    hidden_reason: str | None = None


class AdminReviewPage(CamelModel):
    items: list[AdminReviewOut]
    next_cursor: str | None


class ReviewPatchIn(CamelModel):
    hidden: bool
    reason: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None


# ---------- Messages signalés ----------


class MessageReportOut(CamelModel):
    """Sans le texte du message : il s'ouvre à part, avec une trace au journal d'audit."""

    id: uuid.UUID
    author: PublicUserOut
    reporter: PublicUserOut
    reason: str
    status: ReportStatus
    created_at: datetime
    resolved_at: datetime | None


class MessageReportDetailOut(MessageReportOut):
    message_body: str
    message_sent_at: datetime
    # Son auteur a pu le supprimer après le signalement.
    message_removed_by: MessageRemoval | None


class MessageReportPage(CamelModel):
    items: list[MessageReportOut]
    next_cursor: str | None


class ReportDecisionIn(CamelModel):
    decision: Literal["removed", "dismissed"]


# ---------- Journal d'audit ----------


class AuditEntryOut(CamelModel):
    id: uuid.UUID
    actor: PublicUserOut | None = None  # null : action système (webhook)
    action: str
    target_type: str
    target_id: uuid.UUID
    # Libellé lisible de la cible (titre du cours, nom du compte) au moment de la lecture.
    target_label: str | None = None
    details: dict[str, Any]
    created_at: datetime


class AuditPage(CamelModel):
    items: list[AuditEntryOut]
    next_cursor: str | None


# ---------- Tableau de bord et rapports ----------


class AdminOverviewOut(CamelModel):
    total_users: int
    new_users_this_month: int
    new_users_trend: int | None
    published_courses: int
    published_this_month: int
    active_users_30d: int = Field(alias="activeUsers30d")  # le générateur donnerait « 30D »
    revenue_total_cents: int  # paiements au jalon J4
    revenue_this_month_cents: int
    revenue_trend: int | None
    pending_reviews: int  # cours en attente de modération


class AdminMonthOut(CamelModel):
    month: str
    revenue_cents: int
    new_users: int


class RecentUserOut(PublicUserOut):
    email: str
    joined_at: datetime


class AdminDashboardOut(CamelModel):
    overview: AdminOverviewOut
    monthly: list[AdminMonthOut]
    recent_users: list[RecentUserOut]
    latest_courses: list[CourseCardOut]


class ReportTotalOut(CamelModel):
    """Montants d'une période : ventes encaissées (TTC, TVA), remboursements (TTC), net hors taxes."""

    sales: int
    gross_cents: int
    tax_cents: int
    refunds: int
    refunds_cents: int
    net_cents: int  # (brut − TVA) − (remboursé − TVA remboursée)


class ReportMoneyOut(ReportTotalOut):
    month: str


class ReportMonthOut(CamelModel):
    month: str
    enrollments: int
    completions: int
    revenue_cents: int  # net hors taxes du mois (= money.net_cents)
    new_users: int
    money: ReportMoneyOut


class ReportInstructorOut(CamelModel):
    """Base du reversement : net hors taxes des ventes de ses cours, mois par mois."""

    id: uuid.UUID
    name: str
    email: str
    monthly: list[ReportMoneyOut]
    total: ReportTotalOut


class ReportCourseOut(CamelModel):
    id: uuid.UUID
    title: str
    instructor: str
    learners: int
    completion_rate: int
    revenue_cents: int


class AdminReportsOut(CamelModel):
    monthly: list[ReportMonthOut]
    per_course: list[ReportCourseOut]
    totals: ReportTotalOut  # sur la période
    per_instructor: list[ReportInstructorOut]  # formateurs ayant vendu ou remboursé sur la période
