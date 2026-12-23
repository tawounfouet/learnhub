"""Schémas d'entrée et de sortie du module Identité (JSON en camelCase, comme la maquette)."""

import uuid
from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field, StringConstraints
from pydantic.alias_generators import to_camel

from app.modules.identity.models import UserRole, UserStatus


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


def _check_timezone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("Fuseau horaire inconnu.") from exc
    return value


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Timezone = Annotated[str, StringConstraints(max_length=64), AfterValidator(_check_timezone)]
Password = Annotated[str, StringConstraints(max_length=128)]
Interest = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]


# ---------- Entrées ----------


class RegisterIn(CamelModel):
    first_name: Name
    last_name: Name
    email: EmailStr
    password: Password
    timezone: Timezone = "Europe/Paris"
    captcha_token: str | None = None


class LoginIn(CamelModel):
    email: EmailStr
    password: Password
    remember_me: bool = False


class RegisterOut(CamelModel):
    accepted: bool = True


class MfaCodeIn(CamelModel):
    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=6, max_length=32)]


class PasswordChangeIn(CamelModel):
    current_password: Password
    new_password: Password


class TokenIn(CamelModel):
    token: Annotated[str, StringConstraints(min_length=10, max_length=100)]


class PasswordForgotIn(CamelModel):
    email: EmailStr


class PasswordResetIn(TokenIn):
    password: Password


class ProfilePatch(CamelModel):
    first_name: Name | None = None
    last_name: Name | None = None
    bio: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] | None = None
    location: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] | None = None
    interests: Annotated[list[Interest], Field(max_length=10)] | None = None
    timezone: Timezone | None = None
    # Dépôt finalisé (POST /uploads, usage « avatar ») ; null retire la photo.
    avatar_upload_id: uuid.UUID | None = None


class PreferencesIn(CamelModel):
    course_updates: bool
    learning_reminders: bool
    # Absent (front plus ancien) : inchangé.
    mentoring: bool | None = None
    promotions: bool
    newsletter: bool


class DeleteMeIn(CamelModel):
    password: Password


# ---------- Sorties ----------


class CaptchaConfigOut(CamelModel):
    """Réglages publics du widget anti-robot de l'inscription ; `sitekey` nul : pas de contrôle."""

    sitekey: str | None
    endpoint: Literal["eu", "global"]


class PreferencesOut(CamelModel):
    course_updates: bool
    learning_reminders: bool
    mentoring: bool
    promotions: bool
    newsletter: bool


class ProfileOut(CamelModel):
    id: uuid.UUID
    email: str
    email_verified: bool
    first_name: str
    last_name: str
    role: UserRole
    status: UserStatus
    bio: str
    location: str
    timezone: str
    interests: list[str]
    preferences: PreferencesOut
    avatar_url: str | None = None
    joined_at: datetime


class MeOut(ProfileOut):
    csrf_token: str
    mfa_enabled: bool
    mfa_required: bool
    mfa_enrollment_required: bool


class MfaEnrollmentOut(CamelModel):
    secret: str
    provisioning_uri: str


class MfaConfirmationOut(CamelModel):
    me: MeOut
    recovery_codes: list[str]


class MfaRecoveryCodesOut(CamelModel):
    recovery_codes: list[str]


class SessionOut(CamelModel):
    id: uuid.UUID
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime
    remember: bool
    ip: str | None
    user_agent: str | None
    current: bool


class ExportEnrollmentOut(CamelModel):
    course_id: uuid.UUID
    course_title: str
    status: str
    enrolled_at: datetime
    revoked_at: datetime | None = None
    last_activity_at: datetime
    completed_at: datetime | None = None


class ExportActivityOut(CamelModel):
    day: date
    minutes: int


class ExportCertificateOut(CamelModel):
    code: str
    course_title: str
    issued_at: datetime
    revoked: bool


class ExportPaymentOut(CamelModel):
    course_title: str
    amount_cents: int  # TTC
    tax_cents: int
    currency: str
    country: str | None
    status: str
    withdrawal_waived_at: datetime
    paid_at: datetime | None
    refunded_at: datetime | None


class ExportReviewOut(CamelModel):
    course_title: str
    rating: int
    body: str
    updated_at: datetime


class ExportCommentOut(CamelModel):
    lesson_title: str
    body: str
    created_at: datetime
    deleted: bool


class ExportNotificationOut(CamelModel):
    title: str
    message: str
    created_at: datetime
    read: bool


class ExportSubmissionOut(CamelModel):
    created_at: datetime
    # Texte et lien rendus : absents de l'export du tuteur, ils appartiennent à l'élève.
    body: str | None = None
    link: str | None = None
    decision: str | None
    feedback: str
    reviewed_at: datetime | None


class ExportAssignmentOut(CamelModel):
    title: str
    instructions: str
    kind: str
    status: str
    due_on: date | None
    created_at: datetime
    done_at: datetime | None
    submissions: list[ExportSubmissionOut]


class ExportAppointmentOut(CamelModel):
    title: str
    starts_at: datetime
    duration_minutes: int
    meeting_url: str | None
    status: str
    proposed_by: str
    created_at: datetime


class ExportMessageOut(CamelModel):
    sender: str
    body: str
    created_at: datetime


class ExportMentorshipOut(CamelModel):
    role: Literal["tutor", "learner"]
    goal: str
    status: str
    created_at: datetime
    accepted_at: datetime | None
    ended_at: datetime | None
    assignments: list[ExportAssignmentOut]
    appointments: list[ExportAppointmentOut]
    messages: list[ExportMessageOut]


class ExportOut(CamelModel):
    """Droit d'accès RGPD."""

    exported_at: datetime
    profile: ProfileOut
    sessions: list[SessionOut]
    enrollments: list[ExportEnrollmentOut] = []
    completed_lessons: int = 0
    activity: list["ExportActivityOut"] = []
    certificates: list[ExportCertificateOut] = []
    payments: list[ExportPaymentOut] = []
    reviews: list[ExportReviewOut] = []
    comments: list[ExportCommentOut] = []
    notifications: list[ExportNotificationOut] = []
    mentorships: list[ExportMentorshipOut] = []
