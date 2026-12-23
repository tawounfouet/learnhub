"""Règles métier du module Identité : comptes, sessions, jetons envoyés par e-mail."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import ApiError, validation_error
from app.core.mail import Mail
from app.core.security import (
    csrf_token_for,
    hash_password_async,
    needs_rehash,
    new_recovery_codes,
    new_token,
    new_totp_secret,
    password_problem,
    recovery_code_hash,
    token_hash,
    totp_matching_step,
    totp_uri,
    verify_password_async,
)
from app.core.storage import media_url
from app.modules.identity.models import (
    DEFAULT_PREFERENCES,
    EmailToken,
    EmailTokenPurpose,
    User,
    UserRole,
    UserSession,
    UserStatus,
)
from app.modules.identity.schemas import MeOut, PreferencesOut, ProfileOut
from app.modules.learning.models import ActivityDaily
from app.modules.mentoring.lifecycle import erase_user as erase_mentoring
from app.modules.notifications.models import Notification

# Mise à jour de `last_seen_at` au plus toutes les 5 minutes, pour éviter une écriture par requête.
SESSION_TOUCH_INTERVAL = timedelta(minutes=5)


MEDIA_TTL = timedelta(hours=24)  # photos de profil : URL pré-signée


def utcnow() -> datetime:
    return datetime.now(UTC)


# ---------- Sorties ----------


def profile_out(user: User) -> ProfileOut:
    prefs = {**DEFAULT_PREFERENCES, **(user.preferences or {})}
    return ProfileOut(
        id=user.id,
        email=user.email,
        email_verified=user.email_verified_at is not None,
        first_name=user.first_name,
        last_name=user.last_name,
        role=user.role,
        status=user.status,
        bio=user.bio,
        location=user.location,
        timezone=user.timezone,
        interests=list(user.interests),
        preferences=PreferencesOut.model_validate(prefs),
        avatar_url=media_url(user.avatar_key, MEDIA_TTL),
        joined_at=user.joined_at,
    )


def me_out(user: User, session: UserSession) -> MeOut:
    pending = user.role is UserRole.ADMIN and session.mfa_verified_at is None
    return MeOut(
        **profile_out(user).model_dump(),
        csrf_token=csrf_token_for(session.token_hash),
        mfa_enabled=user.mfa_enabled_at is not None,
        mfa_required=pending and user.mfa_enabled_at is not None,
        mfa_enrollment_required=pending and user.mfa_enabled_at is None,
    )


# ---------- Sessions ----------


@dataclass
class NewSession:
    session: UserSession
    token: str  # valeur en clair, posée dans le cookie et jamais stockée


async def open_session(
    db: AsyncSession, user: User, *, remember: bool, ip: str | None, user_agent: str | None
) -> NewSession:
    token = new_token()
    now = utcnow()
    pending_admin = user.role is UserRole.ADMIN
    ttl = get_settings().mfa_pending_session_ttl if pending_admin else get_settings().session_max_age
    session = UserSession(
        user_id=user.id,
        token_hash=token_hash(token),
        remember=remember,
        created_at=now,
        last_seen_at=now,
        expires_at=now + timedelta(seconds=ttl),
        mfa_verified_at=None if pending_admin else now,
        ip=ip,
        user_agent=(user_agent or "")[:400] or None,
    )
    db.add(session)
    user.last_active_at = now
    await db.flush()
    return NewSession(session, token)


def _idle_timeout(session: UserSession) -> timedelta:
    settings = get_settings()
    seconds = settings.session_remember_idle_timeout if session.remember else settings.session_idle_timeout
    return timedelta(seconds=seconds)


async def resolve_session(db: AsyncSession, token: str) -> tuple[UserSession, User] | None:
    """Session valide (non révoquée, non expirée, active récemment) et son utilisateur, ou None."""
    row = (
        await db.execute(
            select(UserSession, User)
            .join(User, User.id == UserSession.user_id)
            .where(UserSession.token_hash == token_hash(token), UserSession.revoked_at.is_(None))
        )
    ).first()
    if row is None:
        return None
    session, user = row
    now = utcnow()
    if session.expires_at <= now or session.last_seen_at + _idle_timeout(session) <= now:
        return None
    if now - session.last_seen_at >= SESSION_TOUCH_INTERVAL:
        session.last_seen_at = now
        user.last_active_at = now
    return session, user


async def revoke_user_sessions(
    db: AsyncSession, user_id: uuid.UUID, *, except_id: uuid.UUID | None = None
) -> None:
    stmt = (
        update(UserSession)
        .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
        .values(revoked_at=utcnow())
    )
    if except_id is not None:
        stmt = stmt.where(UserSession.id != except_id)
    await db.execute(stmt)


async def active_sessions(db: AsyncSession, user_id: uuid.UUID) -> list[UserSession]:
    now = utcnow()
    settings = get_settings()
    return list(
        await db.scalars(
            select(UserSession)
            .where(
                UserSession.user_id == user_id,
                UserSession.revoked_at.is_(None),
                UserSession.expires_at > now,
                or_(
                    and_(
                        UserSession.remember.is_(True),
                        UserSession.last_seen_at
                        > now - timedelta(seconds=settings.session_remember_idle_timeout),
                    ),
                    and_(
                        UserSession.remember.is_(False),
                        UserSession.last_seen_at > now - timedelta(seconds=settings.session_idle_timeout),
                    ),
                ),
            )
            .order_by(UserSession.last_seen_at.desc(), UserSession.id.desc())
        )
    )


def _mfa_key() -> str:
    settings = get_settings()
    return (
        settings.mfa_encryption_key.get_secret_value()
        if settings.mfa_encryption_key is not None and settings.mfa_encryption_key.get_secret_value()
        else settings.secret_key.get_secret_value()
    )


async def _encrypt_mfa_secret(db: AsyncSession, secret: str) -> bytes:
    ciphertext = await db.scalar(select(func.pgp_sym_encrypt(secret, _mfa_key())))
    if not isinstance(ciphertext, bytes):
        raise RuntimeError("Le chiffrement du secret MFA a échoué.")
    return ciphertext


async def _decrypt_mfa_secret(db: AsyncSession, ciphertext: bytes) -> str:
    secret = await db.scalar(select(func.pgp_sym_decrypt(ciphertext, _mfa_key())))
    if not isinstance(secret, str):
        raise RuntimeError("Le déchiffrement du secret MFA a échoué.")
    return secret


async def begin_mfa_enrollment(db: AsyncSession, user: User) -> tuple[str, str]:
    if user.role is not UserRole.ADMIN:
        raise ApiError("forbidden", 403, "Le MFA obligatoire concerne les administrateurs.")
    if user.mfa_enabled_at is not None:
        raise ApiError("conflict", 409, "Le MFA est déjà activé.")
    secret = new_totp_secret()
    user.mfa_pending_secret_encrypted = await _encrypt_mfa_secret(db, secret)
    return secret, totp_uri(secret, user.email)


def _recovery_material() -> tuple[list[str], list[str]]:
    codes = new_recovery_codes()
    return codes, [recovery_code_hash(code) for code in codes]


def _accept_totp(user: User, secret: str, code: str) -> bool:
    """Accepte un code TOTP une seule fois : un pas déjà consommé (ou antérieur) est refusé."""
    step = totp_matching_step(secret, code)
    if step is None or (user.mfa_last_totp_step is not None and step <= user.mfa_last_totp_step):
        return False
    user.mfa_last_totp_step = step
    return True


def complete_mfa_session(session: UserSession) -> None:
    now = utcnow()
    session.mfa_verified_at = now
    session.expires_at = now + timedelta(seconds=get_settings().session_max_age)


async def confirm_mfa_enrollment(db: AsyncSession, user: User, session: UserSession, code: str) -> list[str]:
    user = (await db.scalars(select(User).where(User.id == user.id).with_for_update())).one()
    pending = user.mfa_pending_secret_encrypted
    if pending is None or user.mfa_enabled_at is not None:
        raise ApiError("mfa_enrollment_missing", 409, "Commencez une nouvelle configuration MFA.")
    secret = await _decrypt_mfa_secret(db, pending)
    user.mfa_last_totp_step = None
    if not _accept_totp(user, secret, code):
        raise validation_error("Code d'authentification invalide.", "code")
    codes, hashes = _recovery_material()
    user.mfa_secret_encrypted = pending
    user.mfa_pending_secret_encrypted = None
    user.mfa_enabled_at = utcnow()
    user.mfa_recovery_hashes = hashes
    complete_mfa_session(session)
    return codes


async def verify_mfa(db: AsyncSession, user: User, session: UserSession, code: str) -> None:
    # Le verrou garantit qu'un code de secours ne peut pas être accepté deux fois en parallèle.
    user = (await db.scalars(select(User).where(User.id == user.id).with_for_update())).one()
    encrypted = user.mfa_secret_encrypted
    if user.role is not UserRole.ADMIN or user.mfa_enabled_at is None or encrypted is None:
        raise ApiError("mfa_not_configured", 409, "Le MFA n'est pas configuré.")
    secret = await _decrypt_mfa_secret(db, encrypted)
    accepted = _accept_totp(user, secret, code)
    if not accepted:
        digest = recovery_code_hash(code)
        hashes = list(user.mfa_recovery_hashes or [])
        if digest in hashes:
            hashes.remove(digest)
            user.mfa_recovery_hashes = hashes
            accepted = True
    if not accepted:
        raise validation_error("Code d'authentification ou de secours invalide.", "code")
    complete_mfa_session(session)


async def rotate_recovery_codes(db: AsyncSession, user: User, code: str) -> list[str]:
    user = (await db.scalars(select(User).where(User.id == user.id).with_for_update())).one()
    encrypted = user.mfa_secret_encrypted
    if user.mfa_enabled_at is None or encrypted is None:
        raise ApiError("mfa_not_configured", 409, "Le MFA n'est pas configuré.")
    secret = await _decrypt_mfa_secret(db, encrypted)
    if not _accept_totp(user, secret, code):
        raise validation_error("Code d'authentification invalide.", "code")
    codes, hashes = _recovery_material()
    user.mfa_recovery_hashes = hashes
    return codes


# ---------- Jetons envoyés par e-mail ----------


async def issue_email_token(
    db: AsyncSession, user: User, purpose: EmailTokenPurpose, *, ttl_seconds: int | None = None
) -> str:
    """Crée un jeton à usage unique et invalide les précédents du même type."""
    now = utcnow()
    await db.execute(
        update(EmailToken)
        .where(EmailToken.user_id == user.id, EmailToken.purpose == purpose, EmailToken.used_at.is_(None))
        .values(used_at=now)
    )
    settings = get_settings()
    ttl = ttl_seconds or (
        settings.verify_token_ttl if purpose is EmailTokenPurpose.VERIFY else settings.reset_token_ttl
    )
    token = new_token()
    db.add(
        EmailToken(
            user_id=user.id,
            purpose=purpose,
            token_hash=token_hash(token),
            created_at=now,
            expires_at=now + timedelta(seconds=ttl),
        )
    )
    await db.flush()
    return token


async def consume_email_token(db: AsyncSession, token: str, purpose: EmailTokenPurpose) -> User:
    row = (
        await db.execute(
            select(EmailToken, User)
            .join(User, User.id == EmailToken.user_id)
            .where(EmailToken.token_hash == token_hash(token), EmailToken.purpose == purpose)
            .with_for_update(of=EmailToken)
        )
    ).first()
    now = utcnow()
    if row is None:
        raise validation_error("Ce lien n'est pas valide.", "token")
    email_token, user = row
    if email_token.used_at is not None or email_token.expires_at <= now or user.anonymized_at is not None:
        raise validation_error("Ce lien a expiré ou a déjà été utilisé. Demandez-en un nouveau.", "token")
    email_token.used_at = now
    return user


def verification_mail(user: User, token: str) -> Mail:
    link = f"{get_settings().frontend_url}/verify-email?token={token}"
    return Mail(
        to=user.email,
        subject="Confirmez votre adresse e-mail",
        tag="verify_email",
        action_label="Confirmer mon adresse e-mail",
        text=(
            f"Bonjour {user.first_name},\n\n"
            "Bienvenue sur LearnHub ! Pour confirmer votre adresse e-mail, ouvrez ce lien :\n\n"
            f"{link}\n\n"
            "Ce lien est valable 48 heures. Si vous n'avez pas créé de compte, ignorez ce message.\n\n"
            "L'équipe LearnHub"
        ),
    )


def reset_mail(user: User, token: str) -> Mail:
    link = f"{get_settings().frontend_url}/reset-password?token={token}"
    return Mail(
        to=user.email,
        subject="Réinitialisation de votre mot de passe",
        tag="password_reset",
        action_label="Choisir un nouveau mot de passe",
        text=(
            f"Bonjour {user.first_name},\n\n"
            "Pour choisir un nouveau mot de passe, ouvrez ce lien :\n\n"
            f"{link}\n\n"
            "Ce lien est valable 1 heure. Si vous n'êtes pas à l'origine de cette demande, "
            "ignorez ce message : votre mot de passe actuel reste valable.\n\n"
            "L'équipe LearnHub"
        ),
    )


INVITATION_TTL = 7 * 24 * 3600


def invitation_mail(user: User, token: str, invited_by: User) -> Mail:
    """Compte créé par un admin : le lien sert à choisir son mot de passe (et confirme l'adresse)."""
    link = f"{get_settings().frontend_url}/reset-password?token={token}"
    return Mail(
        to=user.email,
        subject="Votre compte LearnHub est prêt",
        tag="invitation",
        action_label="Choisir mon mot de passe",
        text=(
            f"Bonjour {user.first_name},\n\n"
            f"{invited_by.first_name} {invited_by.last_name} vous a créé un compte sur LearnHub. "
            "Pour l'activer, choisissez votre mot de passe en ouvrant ce lien :\n\n"
            f"{link}\n\n"
            "Ce lien est valable 7 jours. Passé ce délai, utilisez « Mot de passe oublié » "
            "sur la page de connexion.\n\n"
            "L'équipe LearnHub"
        ),
    )


def password_changed_mail(user: User, *, other_sessions_only: bool = False) -> Mail:
    return Mail(
        to=user.email,
        subject="Votre mot de passe a été modifié",
        tag="password_changed",
        text=(
            f"Bonjour {user.first_name},\n\n"
            "Le mot de passe de votre compte LearnHub vient d'être modifié, "
            + (
                "et vos autres sessions ont été fermées.\n"
                if other_sessions_only
                else "et toutes vos sessions ont été fermées.\n"
            )
            + "Si vous n'êtes pas à l'origine de ce changement, "
            "réinitialisez votre mot de passe sans attendre.\n\n"
            "L'équipe LearnHub"
        ),
    )


# ---------- Comptes ----------


def _check_password(password: str, *, first_name: str, last_name: str, email: str) -> None:
    problem = password_problem(password, personal=(first_name, last_name, email.split("@")[0]))
    if problem:
        raise validation_error(problem, "password")


async def find_user_by_email(db: AsyncSession, email: str) -> User | None:
    return await db.scalar(select(User).where(User.email == email, User.anonymized_at.is_(None)))


async def register(
    db: AsyncSession, *, first_name: str, last_name: str, email: str, password: str, timezone: str
) -> User | None:
    _check_password(password, first_name=first_name, last_name=last_name, email=email)
    password_hash = await hash_password_async(password)
    if await db.scalar(select(User.id).where(User.email == email)) is not None:
        return None
    user = User(
        email=email,
        password_hash=password_hash,
        first_name=first_name,
        last_name=last_name,
        role=UserRole.LEARNER,
        status=UserStatus.ACTIVE,
        timezone=timezone,
        preferences=dict(DEFAULT_PREFERENCES),
        interests=[],
    )
    db.add(user)
    await db.flush()
    return user


async def change_password(
    db: AsyncSession, user: User, session: UserSession, current_password: str, new_password: str
) -> None:
    if not await verify_password_async(user.password_hash, current_password):
        raise ApiError(
            "invalid_password",
            403,
            "Mot de passe actuel incorrect.",
            errors=[{"field": "currentPassword", "message": "Mot de passe actuel incorrect."}],
        )
    _check_password(new_password, first_name=user.first_name, last_name=user.last_name, email=user.email)
    user.password_hash = await hash_password_async(new_password)
    user.failed_logins = 0
    user.locked_until = None
    await revoke_user_sessions(db, user.id, except_id=session.id)


class LoginFailure(Exception):
    def __init__(self, error: ApiError) -> None:
        super().__init__(error.code)
        self.error = error


async def authenticate(db: AsyncSession, email: str, password: str) -> User:
    """Vérifie les identifiants. En cas d'échec, lève `LoginFailure` APRÈS avoir mis à jour le
    compteur d'échecs : l'appelant doit valider la transaction avant de renvoyer l'erreur."""
    settings = get_settings()
    now = utcnow()
    user = await db.scalar(
        select(User).where(User.email == email, User.anonymized_at.is_(None)).with_for_update()
    )
    if user is not None and user.locked_until is not None and user.locked_until > now:
        retry = int((user.locked_until - now).total_seconds()) + 1
        raise LoginFailure(
            ApiError(
                "rate_limited",
                429,
                "Trop de tentatives de connexion. Réessayez dans quelques minutes.",
                headers={"Retry-After": str(retry)},
            )
        )

    if user is None or not await verify_password_async(user.password_hash, password):
        if user is not None:
            user.failed_logins += 1
            if user.failed_logins >= settings.login_max_failures:
                user.locked_until = now + timedelta(seconds=settings.login_lock_seconds)
                user.failed_logins = 0
        raise LoginFailure(ApiError("invalid_credentials", 401, "E-mail ou mot de passe incorrect."))

    # Le statut n'est révélé qu'après un mot de passe correct.
    if user.status is UserStatus.SUSPENDED:
        raise LoginFailure(
            ApiError("account_suspended", 401, "Ce compte est suspendu. Contactez le support LearnHub.")
        )

    user.failed_logins = 0
    user.locked_until = None
    if user.password_hash is not None and needs_rehash(user.password_hash):
        user.password_hash = await hash_password_async(password)
    return user


async def reset_password(db: AsyncSession, token: str, password: str) -> User:
    user = await consume_email_token(db, token, EmailTokenPurpose.RESET)
    _check_password(password, first_name=user.first_name, last_name=user.last_name, email=user.email)
    user.password_hash = await hash_password_async(password)
    user.failed_logins = 0
    user.locked_until = None
    if user.email_verified_at is None:
        user.email_verified_at = utcnow()  # Le lien reçu par e-mail prouve que l'adresse est valide.
    await revoke_user_sessions(db, user.id)
    return user


async def ensure_not_last_admin(db: AsyncSession, user: User) -> None:
    if user.role is not UserRole.ADMIN:
        return
    # Verrou transactionnel global : deux suppressions simultanées d'admins
    # ne peuvent pas chacune constater l'autre administrateur actif.
    # Réutiliser ce verrou pour les futures opérations de rôle/suspension.
    await db.execute(select(func.pg_advisory_xact_lock(2026120907)))
    admins = await db.scalar(
        select(func.count())
        .select_from(User)
        .where(User.role == UserRole.ADMIN, User.status == UserStatus.ACTIVE, User.anonymized_at.is_(None))
    )
    if (admins or 0) <= 1:
        raise ApiError("last_admin", 409, "Impossible : c'est le dernier compte administrateur actif.")


async def anonymize(db: AsyncSession, user: User) -> None:
    """Suppression de compte RGPD : l'utilisateur est anonymisé, jamais supprimé physiquement."""
    now = utcnow()
    user.email = f"supprime-{user.id}@anonyme.invalid"
    user.first_name = "Utilisateur"
    user.last_name = "supprimé"
    user.password_hash = None
    user.bio = ""
    user.location = ""
    user.interests = []
    user.avatar_key = None
    user.preferences = {key: False for key in DEFAULT_PREFERENCES}
    user.status = UserStatus.SUSPENDED
    user.anonymized_at = now
    await revoke_user_sessions(db, user.id)
    await db.execute(update(EmailToken).where(EmailToken.user_id == user.id).values(used_at=now))
    # Historique d'activité quotidienne : donnée personnelle sans utilité une fois le compte supprimé.
    await db.execute(delete(ActivityDaily).where(ActivityDaily.user_id == user.id))
    await db.execute(delete(Notification).where(Notification.user_id == user.id))
    # Accompagnement : travaux de l'élève supprimés, liens du tuteur fermés.
    await erase_mentoring(db, user.id, now)


# Conservation des traces de connexion (docs/operations/GDPR_REGISTER.md) : une session expirée ou
# révoquée (adresse IP, navigateur) reste 30 jours pour les enquêtes de sécurité ; un lien
# d'e-mail utilisé ou expiré, 7 jours. Durées proposées, à valider avec le responsable de traitement.
SESSION_RETENTION = timedelta(days=30)
EMAIL_TOKEN_RETENTION = timedelta(days=7)


async def purge_expired_credentials(db: AsyncSession, now: datetime | None = None) -> tuple[int, int]:
    """Supprime les sessions et liens d'e-mail périmés (tâche nocturne). Renvoie (sessions, liens)."""
    now = now or utcnow()
    session_limit = now - SESSION_RETENTION
    sessions = await db.execute(
        delete(UserSession).where(
            (UserSession.expires_at < session_limit) | (UserSession.revoked_at < session_limit)
        )
    )
    token_limit = now - EMAIL_TOKEN_RETENTION
    tokens = await db.execute(
        delete(EmailToken).where((EmailToken.expires_at < token_limit) | (EmailToken.used_at < token_limit))
    )
    return int(getattr(sessions, "rowcount", 0) or 0), int(getattr(tokens, "rowcount", 0) or 0)
