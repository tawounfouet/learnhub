"""Accès au back-office : la session de l'application, réservée aux comptes admin actifs.

Pas d'écran de connexion propre : le cookie de session (`effective_cookie_name`) est validé comme
pour l'API (`resolve_session`, MFA admin compris), à chaque requête. Déconnexion, révocation et
blocage s'appliquent donc aussitôt. Toutes les opérations autres que la liste et la fiche sont refusées.
"""

import hashlib
import hmac
import uuid
from typing import Any
from urllib.parse import quote

from sqladmin.authentication import AuthenticationBackend
from sqladmin.authorization import Action, AuthorizationBackend
from starlette.requests import Request
from starlette.responses import HTMLResponse, RedirectResponse, Response

from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.modules.identity.models import UserRole, UserStatus
from app.modules.identity.service import resolve_session

BASE_URL = "/api/internal/db"
_USER_STATE = "backoffice_user_id"


def derive_key(secret: str, context: str) -> str:
    """HKDF-SHA256 (RFC 5869) sur un bloc : clé propre à un usage, dérivée de `LH_SECRET_KEY`."""
    prk = hmac.new(b"learnhub", secret.encode(), hashlib.sha256).digest()
    return hmac.new(prk, context.encode() + b"\x01", hashlib.sha256).hexdigest()


def login_url() -> str:
    settings = get_settings()
    return f"{settings.frontend_url.rstrip('/')}/login?next={quote(BASE_URL + '/', safe='')}"


FORBIDDEN_PAGE = """<!doctype html><html lang="fr"><meta charset="utf-8">
<title>Accès refusé</title><body style="font-family:system-ui;margin:3rem">
<h1>Accès refusé</h1><p>Le back-office est réservé aux administrateurs.</p></body></html>"""


class SessionAuthentication(AuthenticationBackend):
    def __init__(self) -> None:
        # SQLAdmin exige une clé pour ses messages ; jamais la clé de l'application telle quelle.
        super().__init__(
            secret_key=derive_key(get_settings().secret_key.get_secret_value(), "backoffice"),
            session_cookie="lh_backoffice",
            https_only=get_settings().cookie_secure,
            same_site="strict",
        )

    async def login(self, request: Request) -> Response:
        return RedirectResponse(login_url(), status_code=302)

    async def logout(self, request: Request) -> Response:
        return RedirectResponse(get_settings().frontend_url, status_code=302)

    async def authenticate(self, request: Request) -> Response | bool:
        token = request.cookies.get(get_settings().effective_cookie_name)
        if not token:
            return RedirectResponse(login_url(), status_code=302)
        async with get_sessionmaker()() as db, db.begin():
            resolved = await resolve_session(db, token)
        if resolved is None or resolved[1].status is not UserStatus.ACTIVE:
            return RedirectResponse(login_url(), status_code=302)
        session, user = resolved
        if user.role is not UserRole.ADMIN or user.anonymized_at is not None:
            return HTMLResponse(FORBIDDEN_PAGE, status_code=403)
        if session.mfa_verified_at is None:
            # Même règle que l'API : une session admin sans MFA validé n'ouvre rien.
            return RedirectResponse(login_url(), status_code=302)
        setattr(request.state, _USER_STATE, user.id)
        return True

    async def get_user_id(self, request: Request) -> Any:
        return getattr(request.state, _USER_STATE, None)


def current_admin_id(request: Request) -> uuid.UUID | None:
    value = getattr(request.state, _USER_STATE, None)
    return value if isinstance(value, uuid.UUID) else None


class ReadOnlyAuthorization(AuthorizationBackend):
    """Liste et fiche seulement ; les drapeaux `can_*` des vues sont aussi à faux (double garde)."""

    def has_permission(self, request: Request, identity: str, action: str, obj: Any | None = None) -> bool:
        return action in (Action.LIST, Action.DETAILS)
