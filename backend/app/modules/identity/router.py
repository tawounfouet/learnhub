"""Routes d'authentification et de compte (12 endpoints, voir docs/API.md, section 1)."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import func, select

from app.core.captcha import verify_captcha
from app.core.config import get_settings
from app.core.db import DbSession, get_sessionmaker
from app.core.errors import ApiError
from app.core.mail import Mail, Mailer, get_mailer
from app.core.rate_limit import client_ip, limiter
from app.core.security import verify_password_async
from app.core.storage import get_storage
from app.core.tasks import TaskQueue, Tasks
from app.modules.catalog.models import Course, Lesson
from app.modules.community.models import Comment, CourseReview
from app.modules.identity import service
from app.modules.identity.deps import CurrentAuth, PendingAuth
from app.modules.identity.models import (
    DEFAULT_PREFERENCES,
    EmailTokenPurpose,
    User,
    UserRole,
    UserSession,
    UserStatus,
)
from app.modules.identity.schemas import (
    CaptchaConfigOut,
    DeleteMeIn,
    ExportActivityOut,
    ExportAppointmentOut,
    ExportAssignmentOut,
    ExportCertificateOut,
    ExportCommentOut,
    ExportEnrollmentOut,
    ExportMentorshipOut,
    ExportMessageOut,
    ExportNotificationOut,
    ExportOut,
    ExportPaymentOut,
    ExportReviewOut,
    ExportSubmissionOut,
    LoginIn,
    MeOut,
    MfaCodeIn,
    MfaConfirmationOut,
    MfaEnrollmentOut,
    MfaRecoveryCodesOut,
    PasswordChangeIn,
    PasswordForgotIn,
    PasswordResetIn,
    PreferencesIn,
    ProfilePatch,
    RegisterIn,
    RegisterOut,
    SessionOut,
    TokenIn,
)
from app.modules.learning.models import ActivityDaily, Certificate, Enrollment, LessonProgress
from app.modules.media.garbage import discard
from app.modules.media.service import ready_upload
from app.modules.mentoring.lifecycle import export_rows as export_mentoring
from app.modules.mentoring.models import (
    Appointment,
    Assignment,
    AssignmentSubmission,
    Mentorship,
    MentorshipMessage,
)
from app.modules.notifications.models import Notification, NotificationKind
from app.modules.notifications.outbox import enqueue_mail, process_outbox_batch
from app.modules.payments.models import Payment

router = APIRouter(tags=["Authentification et compte"])

MailerDep = Annotated[Mailer, Depends(get_mailer)]


def _set_session_cookie(response: Response, token: str, *, remember: bool) -> None:
    settings = get_settings()
    response.set_cookie(
        settings.effective_cookie_name,
        token,
        max_age=settings.session_max_age if remember else None,  # sinon : cookie de session du navigateur
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        domain=settings.cookie_domain,
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        settings.effective_cookie_name,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        domain=settings.cookie_domain,
        path="/",
    )


async def _send_later(
    db: DbSession, tasks: TaskQueue, mailer: Mailer, mail: Mail, *, ttl_seconds: int
) -> None:
    # L'événement est créé dans la transaction métier (outbox durable, LFS-RM-002). La file des
    # tâches accélère l'envoi une fois la transaction validée : après la réponse sur un serveur,
    # avant la réponse sur Vercel (aucun worker permanent) ; le worker reprend les échecs.
    event_id = await enqueue_mail(db, mail, ttl_seconds=ttl_seconds)
    tasks.enqueue(process_outbox_batch, mailer, only_id=event_id)


@router.get("/auth/captcha", response_model=CaptchaConfigOut)
async def captcha_config() -> CaptchaConfigOut:
    """Clé de site (publique) du widget Friendly Captcha : un même build du front sert la recette
    et la production, la clé vient donc de l'API plutôt que du build."""
    settings = get_settings()
    return CaptchaConfigOut(
        sitekey=settings.captcha_sitekey if settings.captcha_enabled else None,
        endpoint=settings.captcha_endpoint,
    )


@router.post("/auth/register", status_code=status.HTTP_202_ACCEPTED, response_model=RegisterOut)
async def register(
    body: RegisterIn,
    request: Request,
    db: DbSession,
    tasks: Tasks,
    mailer: MailerDep,
) -> RegisterOut:
    await limiter.hit(f"register:{client_ip(request)}", limit=5, window_s=3600)
    await verify_captcha(body.captcha_token)
    user = await service.register(
        db,
        first_name=body.first_name,
        last_name=body.last_name,
        email=str(body.email).lower(),
        password=body.password,
        timezone=body.timezone,
    )
    # Réponse strictement identique si l'adresse existe : aucune énumération de comptes.
    if user is None:
        return RegisterOut()
    token = await service.issue_email_token(db, user, EmailTokenPurpose.VERIFY)
    await _send_later(
        db,
        tasks,
        mailer,
        service.verification_mail(user, token),
        ttl_seconds=get_settings().verify_token_ttl,
    )
    db.add(
        Notification(
            user_id=user.id,
            kind=NotificationKind.INFO,
            title="Bienvenue sur LearnHub",
            message="Confirmez votre adresse e-mail, puis explorez le catalogue pour commencer.",
            link="/catalog",
        )
    )
    return RegisterOut()


@router.post("/auth/login", response_model=MeOut)
async def login(body: LoginIn, request: Request, response: Response) -> MeOut:
    await limiter.hit(f"login:{client_ip(request)}", limit=10, window_s=60)
    # Transaction gérée ici : le compteur d'échecs doit être enregistré même si la connexion échoue.
    failure: ApiError | None = None
    opened: service.NewSession | None = None
    async with get_sessionmaker()() as db, db.begin():
        try:
            user = await service.authenticate(db, str(body.email).lower(), body.password)
        except service.LoginFailure as exc:
            failure = exc.error
        else:
            opened = await service.open_session(
                db,
                user,
                remember=body.remember_me,
                ip=client_ip(request),
                user_agent=request.headers.get("user-agent"),
            )
            me = service.me_out(user, opened.session)
    if failure is not None or opened is None:
        raise failure or ApiError("internal_error", 500)
    _set_session_cookie(response, opened.token, remember=body.remember_me)
    return me


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(auth: PendingAuth, response: Response) -> None:
    auth.session.revoked_at = service.utcnow()
    _clear_session_cookie(response)


# Essais MFA par compte, toutes sessions et adresses confondues.
MFA_USER_LIMIT = 20
MFA_USER_WINDOW_S = 3600


def _require_pending_admin(auth: PendingAuth) -> None:
    if auth.user.role is not UserRole.ADMIN or auth.session.mfa_verified_at is not None:
        raise ApiError("conflict", 409, "Cette session ne requiert pas de validation MFA.")


@router.post("/auth/mfa/enroll", response_model=MfaEnrollmentOut)
async def enroll_mfa(auth: PendingAuth, db: DbSession, request: Request) -> MfaEnrollmentOut:
    _require_pending_admin(auth)
    await limiter.hit(f"mfa-enroll:{auth.session.id}:{client_ip(request)}", limit=5, window_s=600)
    secret, uri = await service.begin_mfa_enrollment(db, auth.user)
    return MfaEnrollmentOut(secret=secret, provisioning_uri=uri)


@router.post("/auth/mfa/enroll/confirm", response_model=MfaConfirmationOut)
async def confirm_mfa(
    body: MfaCodeIn, auth: PendingAuth, db: DbSession, request: Request
) -> MfaConfirmationOut:
    _require_pending_admin(auth)
    await limiter.hit(f"mfa-confirm:{auth.session.id}:{client_ip(request)}", limit=8, window_s=600)
    # Par compte aussi : rouvrir une session ne redonne pas d'essais.
    await limiter.hit(f"mfa-user:{auth.user.id}", limit=MFA_USER_LIMIT, window_s=MFA_USER_WINDOW_S)
    codes = await service.confirm_mfa_enrollment(db, auth.user, auth.session, body.code)
    return MfaConfirmationOut(me=service.me_out(auth.user, auth.session), recovery_codes=codes)


@router.post("/auth/mfa/verify", response_model=MeOut)
async def verify_mfa(body: MfaCodeIn, auth: PendingAuth, db: DbSession, request: Request) -> MeOut:
    _require_pending_admin(auth)
    await limiter.hit(f"mfa-verify:{auth.session.id}:{client_ip(request)}", limit=8, window_s=600)
    await limiter.hit(f"mfa-user:{auth.user.id}", limit=MFA_USER_LIMIT, window_s=MFA_USER_WINDOW_S)
    await service.verify_mfa(db, auth.user, auth.session, body.code)
    return service.me_out(auth.user, auth.session)


@router.post("/auth/mfa/recovery-codes", response_model=MfaRecoveryCodesOut)
async def rotate_mfa_recovery_codes(
    body: MfaCodeIn, auth: CurrentAuth, db: DbSession, request: Request
) -> MfaRecoveryCodesOut:
    await limiter.hit(f"mfa-recovery:{auth.user.id}:{client_ip(request)}", limit=5, window_s=900)
    codes = await service.rotate_recovery_codes(db, auth.user, body.code)
    return MfaRecoveryCodesOut(recovery_codes=codes)


@router.post("/auth/verify-email", status_code=status.HTTP_204_NO_CONTENT)
async def verify_email(body: TokenIn, db: DbSession) -> None:
    user = await service.consume_email_token(db, body.token, EmailTokenPurpose.VERIFY)
    if user.email_verified_at is None:
        user.email_verified_at = service.utcnow()


@router.post("/auth/verify-email/resend", status_code=status.HTTP_202_ACCEPTED)
async def resend_verification(auth: CurrentAuth, db: DbSession, tasks: Tasks, mailer: MailerDep) -> None:
    if auth.user.email_verified_at is not None:
        raise ApiError("conflict", 409, "Votre adresse e-mail est déjà vérifiée.")
    await limiter.hit(f"resend:{auth.user.id}", limit=3, window_s=3600)
    token = await service.issue_email_token(db, auth.user, EmailTokenPurpose.VERIFY)
    await _send_later(
        db,
        tasks,
        mailer,
        service.verification_mail(auth.user, token),
        ttl_seconds=get_settings().verify_token_ttl,
    )


@router.post("/auth/password/forgot", status_code=status.HTTP_202_ACCEPTED)
async def forgot_password(
    body: PasswordForgotIn, request: Request, db: DbSession, tasks: Tasks, mailer: MailerDep
) -> None:
    await limiter.hit(f"forgot:{client_ip(request)}", limit=5, window_s=3600)
    user = await service.find_user_by_email(db, str(body.email).lower())
    # Même réponse que le compte existe ou non : on ne révèle pas les adresses inscrites.
    if user is not None and user.status is UserStatus.ACTIVE:
        token = await service.issue_email_token(db, user, EmailTokenPurpose.RESET)
        await _send_later(
            db,
            tasks,
            mailer,
            service.reset_mail(user, token),
            ttl_seconds=get_settings().reset_token_ttl,
        )


@router.post("/auth/password/reset", status_code=status.HTTP_204_NO_CONTENT)
async def reset_password(
    body: PasswordResetIn, response: Response, db: DbSession, tasks: Tasks, mailer: MailerDep
) -> None:
    user = await service.reset_password(db, body.token, body.password)
    await _send_later(
        db,
        tasks,
        mailer,
        service.password_changed_mail(user),
        ttl_seconds=48 * 3600,
    )
    _clear_session_cookie(response)


@router.get("/me", response_model=MeOut)
async def get_me(auth: PendingAuth) -> MeOut:
    return service.me_out(auth.user, auth.session)


def _session_out(session: UserSession, current_id: uuid.UUID) -> SessionOut:
    return SessionOut(
        id=session.id,
        created_at=session.created_at,
        last_seen_at=session.last_seen_at,
        expires_at=session.expires_at,
        remember=session.remember,
        ip=str(session.ip) if session.ip else None,
        user_agent=session.user_agent,
        current=session.id == current_id,
    )


@router.get("/me/sessions", response_model=list[SessionOut])
async def list_sessions(auth: CurrentAuth, db: DbSession) -> list[SessionOut]:
    return [_session_out(item, auth.session.id) for item in await service.active_sessions(db, auth.user.id)]


@router.delete("/me/sessions", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_other_sessions(auth: CurrentAuth, db: DbSession) -> None:
    await service.revoke_user_sessions(db, auth.user.id, except_id=auth.session.id)


@router.delete("/me/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_session(session_id: uuid.UUID, auth: CurrentAuth, db: DbSession, response: Response) -> None:
    target = await db.scalar(
        select(UserSession).where(UserSession.id == session_id, UserSession.user_id == auth.user.id)
    )
    if target is None or target.revoked_at is not None:
        raise ApiError("not_found", 404, "Session introuvable.")
    target.revoked_at = service.utcnow()
    if target.id == auth.session.id:
        _clear_session_cookie(response)


@router.put("/me/password", status_code=status.HTTP_204_NO_CONTENT)
async def change_password(
    body: PasswordChangeIn,
    auth: CurrentAuth,
    db: DbSession,
    request: Request,
    tasks: Tasks,
    mailer: MailerDep,
) -> None:
    await limiter.hit(f"change-password:{auth.user.id}:{client_ip(request)}", limit=5, window_s=900)
    await service.change_password(db, auth.user, auth.session, body.current_password, body.new_password)
    await _send_later(
        db,
        tasks,
        mailer,
        service.password_changed_mail(auth.user, other_sessions_only=True),
        ttl_seconds=48 * 3600,
    )


@router.patch("/me", response_model=MeOut)
async def update_me(body: ProfilePatch, auth: CurrentAuth, db: DbSession) -> MeOut:
    user = auth.user
    if "avatar_upload_id" in body.model_fields_set:
        previous = user.avatar_key
        if body.avatar_upload_id is None:
            user.avatar_key = None
        else:
            upload = await ready_upload(db, user, body.avatar_upload_id, "avatar", "avatarUploadId")
            user.avatar_key = upload.storage_key
        if previous != user.avatar_key:
            await discard(db, [previous])
    for field, value in body.model_dump(exclude_unset=True, exclude={"avatar_upload_id"}).items():
        if value is None:
            raise ApiError(
                "validation_error",
                422,
                "Champ obligatoire.",
                errors=[{"field": field, "message": "Valeur requise."}],
            )
        setattr(user, field, value)
    return service.me_out(user, auth.session)


@router.put("/me/preferences", response_model=MeOut)
async def update_preferences(body: PreferencesIn, auth: CurrentAuth) -> MeOut:
    current = {**DEFAULT_PREFERENCES, **(auth.user.preferences or {})}
    auth.user.preferences = {**current, **body.model_dump(by_alias=True, exclude_none=True)}
    return service.me_out(auth.user, auth.session)


@router.get("/me/export", response_model=ExportOut)
async def export_me(auth: CurrentAuth, db: DbSession) -> ExportOut:
    sessions = (
        await db.scalars(
            select(UserSession)
            .where(UserSession.user_id == auth.user.id)
            .order_by(UserSession.created_at.desc(), UserSession.id.desc())
        )
    ).all()
    return ExportOut(
        exported_at=service.utcnow(),
        profile=service.profile_out(auth.user),
        sessions=[
            SessionOut(
                id=s.id,
                created_at=s.created_at,
                last_seen_at=s.last_seen_at,
                expires_at=s.expires_at,
                remember=s.remember,
                ip=str(s.ip) if s.ip else None,
                user_agent=s.user_agent,
                current=s.id == auth.session.id,
            )
            for s in sessions
        ],
        enrollments=[
            ExportEnrollmentOut(
                course_id=e.course_id,
                course_title=title,
                status=e.status.value,
                enrolled_at=e.enrolled_at,
                revoked_at=e.revoked_at,
                last_activity_at=e.last_activity_at,
                completed_at=e.completed_at,
            )
            for e, title in (
                await db.execute(
                    select(Enrollment, Course.title)
                    .join(Course, Course.id == Enrollment.course_id)
                    .where(Enrollment.user_id == auth.user.id)
                    .order_by(Enrollment.enrolled_at)
                )
            ).all()
        ],
        completed_lessons=await db.scalar(
            select(func.count())
            .select_from(LessonProgress)
            .join(Enrollment, Enrollment.id == LessonProgress.enrollment_id)
            .where(Enrollment.user_id == auth.user.id)
        )
        or 0,
        activity=[
            ExportActivityOut(day=a.day, minutes=a.minutes)
            for a in await db.scalars(
                select(ActivityDaily).where(ActivityDaily.user_id == auth.user.id).order_by(ActivityDaily.day)
            )
        ],
        certificates=[
            ExportCertificateOut(
                code=c.code, course_title=title, issued_at=c.issued_at, revoked=c.revoked_at is not None
            )
            for c, title in (
                await db.execute(
                    select(Certificate, Course.title)
                    .join(Course, Course.id == Certificate.course_id)
                    .where(Certificate.user_id == auth.user.id)
                    .order_by(Certificate.issued_at)
                )
            ).all()
        ],
        payments=[
            ExportPaymentOut(
                course_title=title,
                amount_cents=p.amount_cents,
                tax_cents=p.tax_cents,
                currency=p.currency,
                country=p.country,
                status=p.status.value,
                withdrawal_waived_at=p.withdrawal_waived_at,
                paid_at=p.paid_at,
                refunded_at=p.refunded_at,
            )
            for p, title in (
                await db.execute(
                    select(Payment, Course.title)
                    .join(Course, Course.id == Payment.course_id)
                    .where(Payment.user_id == auth.user.id, Payment.paid_at.is_not(None))
                    .order_by(Payment.paid_at)
                )
            ).all()
        ],
        reviews=[
            ExportReviewOut(course_title=title, rating=r.rating, body=r.body, updated_at=r.updated_at)
            for r, title in (
                await db.execute(
                    select(CourseReview, Course.title)
                    .join(Course, Course.id == CourseReview.course_id)
                    .where(CourseReview.user_id == auth.user.id)
                    .order_by(CourseReview.created_at)
                )
            ).all()
        ],
        comments=[
            ExportCommentOut(
                lesson_title=title, body=c.body, created_at=c.created_at, deleted=c.deleted_at is not None
            )
            for c, title in (
                await db.execute(
                    select(Comment, Lesson.title)
                    .join(Lesson, Lesson.id == Comment.lesson_id)
                    .where(Comment.author_id == auth.user.id)
                    .order_by(Comment.created_at)
                )
            ).all()
        ],
        notifications=[
            ExportNotificationOut(
                title=n.title, message=n.message, created_at=n.created_at, read=n.read_at is not None
            )
            for n in await db.scalars(
                select(Notification)
                .where(Notification.user_id == auth.user.id)
                .order_by(Notification.created_at)
            )
        ],
        mentorships=[
            _export_mentorship(auth.user, link, rows, appointments, messages)
            for link, rows, appointments, messages in await export_mentoring(db, auth.user.id)
        ],
    )


def _export_mentorship(
    user: User,
    link: Mentorship,
    rows: list[tuple[Assignment, list[AssignmentSubmission]]],
    appointments: list[Appointment],
    messages: list[MentorshipMessage],
) -> ExportMentorshipOut:
    is_learner = link.learner_id == user.id
    return ExportMentorshipOut(
        role="learner" if is_learner else "tutor",
        goal=link.goal,
        status=link.status.value,
        created_at=link.created_at,
        accepted_at=link.accepted_at,
        ended_at=link.ended_at,
        assignments=[
            ExportAssignmentOut(
                title=a.title,
                instructions=a.instructions,
                kind=a.kind.value,
                status=a.status.value,
                due_on=a.due_on,
                created_at=a.created_at,
                done_at=a.done_at,
                submissions=[
                    ExportSubmissionOut(
                        created_at=s.created_at,
                        body=s.body if is_learner else None,
                        link=s.link if is_learner else None,
                        decision=s.decision.value if s.decision else None,
                        feedback=s.feedback,
                        reviewed_at=s.reviewed_at,
                    )
                    for s in submissions
                ],
            )
            for a, submissions in rows
        ],
        appointments=[
            ExportAppointmentOut(
                title=a.title,
                starts_at=a.starts_at,
                duration_minutes=a.duration_minutes,
                meeting_url=a.meeting_url,
                status=a.status.value,
                proposed_by=a.proposed_by.value,
                created_at=a.created_at,
            )
            for a in appointments
        ],
        messages=[
            ExportMessageOut(sender=m.sender.value, body=m.body, created_at=m.created_at) for m in messages
        ],
    )


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(
    body: DeleteMeIn, auth: CurrentAuth, db: DbSession, response: Response, tasks: Tasks
) -> None:
    # 403 et non 401 : la session reste valide, seul le mot de passe de confirmation est faux
    # (un 401 ferait croire au front que la session a expiré et déconnecterait l'utilisateur).
    await limiter.hit(f"confirm-password:{auth.user.id}", limit=5, window_s=900)
    if not await verify_password_async(auth.user.password_hash, body.password):
        raise ApiError(
            "invalid_password",
            403,
            "Mot de passe incorrect.",
            errors=[{"field": "password", "message": "Mot de passe incorrect."}],
        )
    await service.ensure_not_last_admin(db, auth.user)
    avatar_key = auth.user.avatar_key
    await service.anonymize(db, auth.user)
    await discard(db, [avatar_key])  # filet : retenté par la tâche de nuit si l'effacement échoue
    if avatar_key and get_settings().storage_enabled and not avatar_key.startswith("/"):
        # Après validation : la photo de profil est effacée du stockage (RGPD).
        tasks.enqueue(get_storage().delete, avatar_key)
    _clear_session_cookie(response)
