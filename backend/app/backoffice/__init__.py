"""Back-office technique en lecture seule (docs/BACKOFFICE.md), monté sous /api/internal/db/.

Trois gardes d'écriture : l'autorisation (liste et fiche seulement), les drapeaux `can_*` des
vues, et des transactions PostgreSQL en lecture seule. Toute requête autre que GET ou HEAD sur
/api/internal/* répond 405, avant même l'authentification.
"""

import hashlib
from collections.abc import Awaitable, Callable
from functools import lru_cache
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.responses import RedirectResponse
from sqladmin import Admin
from sqladmin.i18n import I18nConfig
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import Session, SessionTransaction

from app.backoffice.auth import BASE_URL, ReadOnlyAuthorization, SessionAuthentication, login_url
from app.core.config import get_settings
from app.core.db import get_engine
from app.core.errors import ApiError, problem
from app.core.rate_limit import limiter

INTERNAL_PREFIX = "/api/internal/"
READ_METHODS = frozenset({"GET", "HEAD"})
STATEMENT_TIMEOUT = "5s"
RATE_LIMIT = 120  # pages par minute et par admin (ou par adresse sans session)
STATICS_PREFIX = f"{BASE_URL}/statics/"

SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    # Les gabarits de SQLAdmin servent leurs fichiers eux-mêmes ; quelques styles en ligne.
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "font-src 'self'; script-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
    ),
}


class BackofficeSession(Session):
    """Session du back-office : chaque transaction est en lecture seule, 5 secondes au plus."""


@event.listens_for(BackofficeSession, "after_begin")
def _read_only(session: Session, transaction: SessionTransaction, connection: Any) -> None:
    connection.execute(text("SET TRANSACTION READ ONLY"))
    connection.execute(text(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT}'"))


@lru_cache
def backoffice_sessionmaker() -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(get_engine(), expire_on_commit=False, sync_session_class=BackofficeSession)


def _client_key(request: Request) -> str:
    token = request.cookies.get(get_settings().effective_cookie_name)
    if token:
        return "backoffice:" + hashlib.sha256(token.encode()).hexdigest()
    return "backoffice:ip:" + (request.client.host if request.client else "?")


def install_guard(app: FastAPI) -> None:
    @app.middleware("http")
    async def backoffice_guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        if not request.url.path.startswith(INTERNAL_PREFIX):
            return await call_next(request)
        if request.method not in READ_METHODS:
            response: Response = problem("method_not_allowed", 405, "Le back-office est en lecture seule.")
            response.headers["Allow"] = "GET, HEAD"
        else:
            try:
                # Seules les pages comptent : chacune charge une douzaine de fichiers statiques.
                if not request.url.path.startswith(STATICS_PREFIX):
                    await limiter.hit(_client_key(request), limit=RATE_LIMIT, window_s=60)
            except ApiError as exc:
                response = problem(
                    exc.code,
                    exc.status,
                    f"Plus de {RATE_LIMIT} pages du back-office en une minute : réessayez dans un instant.",
                    headers=exc.headers,
                )
            else:
                # Pas d'écran de connexion propre : celui du front, qui ramène ici.
                if request.url.path == f"{BASE_URL}/login":
                    response = RedirectResponse(login_url(), status_code=302)
                elif request.url.path == f"{BASE_URL}/logout":
                    response = RedirectResponse(get_settings().frontend_url, status_code=302)
                else:
                    response = await call_next(request)
        for name, value in SECURITY_HEADERS.items():
            response.headers[name] = value
        return response


def mount_backoffice(app: FastAPI) -> Admin:
    from app.backoffice.views import ALL_PAGES, ALL_VIEWS

    install_guard(app)
    admin = Admin(
        app,
        session_maker=backoffice_sessionmaker(),
        base_url=BASE_URL,
        title="LearnHub · back-office",
        templates_dir=str(Path(__file__).parent / "templates"),
        authentication_backend=SessionAuthentication(),
        authorization_backend=ReadOnlyAuthorization(),
        i18n_config=I18nConfig(default_locale="fr", language_cookie_name=None, language_header_name=None),
    )
    for view in ALL_VIEWS:
        admin.add_view(view)
    for page in ALL_PAGES:
        admin.add_view(page)
    return admin
