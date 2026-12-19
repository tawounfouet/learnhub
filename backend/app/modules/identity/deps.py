"""Dépendances d'authentification et d'autorisation, réutilisées par tous les modules.

- `CurrentAuth` : session valide et compte actif ; vérifie le jeton CSRF sur les requêtes qui modifient.
- `require_role(...)` : rôle requis.
- `VerifiedAuth` : compte dont l'e-mail est vérifié.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from app.core.config import get_settings
from app.core.db import DbSession
from app.core.errors import ApiError
from app.core.security import csrf_matches
from app.modules.identity.models import User, UserRole, UserSession, UserStatus
from app.modules.identity.service import resolve_session

SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
CSRF_HEADER = "X-CSRF-Token"


@dataclass
class Auth:
    user: User
    session: UserSession


async def get_session_auth(request: Request, db: DbSession) -> Auth:
    token = request.cookies.get(get_settings().effective_cookie_name)
    resolved = await resolve_session(db, token) if token else None
    if resolved is None:
        raise ApiError("unauthenticated", 401, "Connectez-vous pour continuer.")
    session, user = resolved
    if user.status is not UserStatus.ACTIVE:
        raise ApiError("account_suspended", 401, "Ce compte est suspendu.")
    if request.method not in SAFE_METHODS and not csrf_matches(
        session.token_hash, request.headers.get(CSRF_HEADER)
    ):
        raise ApiError("csrf_failed", 403, "Jeton CSRF absent ou invalide. Rechargez la page.")
    return Auth(user=user, session=session)


PendingAuth = Annotated[Auth, Depends(get_session_auth)]


async def get_auth(auth: PendingAuth) -> Auth:
    if auth.user.role is UserRole.ADMIN and auth.session.mfa_verified_at is None:
        code = "mfa_required" if auth.user.mfa_enabled_at is not None else "mfa_enrollment_required"
        raise ApiError(code, 403, "Validez l'authentification multifacteur pour continuer.")
    return auth


CurrentAuth = Annotated[Auth, Depends(get_auth)]


async def get_optional_auth(request: Request, db: DbSession) -> Auth | None:
    """Pour les routes publiques qui affichent plus de choses à un utilisateur connecté (lecture seule)."""
    token = request.cookies.get(get_settings().effective_cookie_name)
    resolved = await resolve_session(db, token) if token else None
    if (
        resolved is None
        or resolved[1].status is not UserStatus.ACTIVE
        or (resolved[1].role is UserRole.ADMIN and resolved[0].mfa_verified_at is None)
    ):
        return None
    return Auth(user=resolved[1], session=resolved[0])


OptionalAuth = Annotated[Auth | None, Depends(get_optional_auth)]


async def get_verified_auth(auth: CurrentAuth) -> Auth:
    if auth.user.email_verified_at is None:
        raise ApiError("email_not_verified", 403, "Confirmez votre adresse e-mail pour continuer.")
    return auth


VerifiedAuth = Annotated[Auth, Depends(get_verified_auth)]


def require_role(*roles: UserRole) -> Callable[[Auth], Awaitable[Auth]]:
    async def dependency(auth: CurrentAuth) -> Auth:
        if auth.user.role not in roles:
            raise ApiError("forbidden", 403, "Votre rôle ne permet pas cette action.")
        return auth

    return dependency


AdminAuth = Annotated[Auth, Depends(require_role(UserRole.ADMIN))]
InstructorAuth = Annotated[Auth, Depends(require_role(UserRole.INSTRUCTOR, UserRole.ADMIN))]
