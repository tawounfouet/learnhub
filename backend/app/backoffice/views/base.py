"""Vue de base du back-office : lecture seule, colonnes sûres, liens entre fiches, audit des consultations."""

import ipaddress
import json
import uuid
from collections.abc import Callable, Sequence
from datetime import date, datetime
from typing import Any, ClassVar

from markupsafe import Markup, escape
from sqladmin import ModelView
from sqladmin._types import _UNSET, UnsetAny
from sqlalchemy import ColumnElement, Select, String, cast, false, or_, select
from sqlalchemy.orm import InstrumentedAttribute
from starlette.requests import Request

from app.backoffice.auth import current_admin_id
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.modules.admin.models import audit
from app.modules.identity.models import User

Formatter = Callable[[Any, str, Request], Any]


# ---------- Formatage ----------


def short(value: Any) -> str:
    """Identifiant UUID tronqué à 8 caractères (valeur complète dans la fiche)."""
    return str(value)[:8] if value is not None else ""


def details_link(identity: str, attr: str, *, full: bool = False) -> Formatter:
    """Clé étrangère : lien vers la fiche de la table visée."""

    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        if value is None:
            return ""
        url = request.url_for("admin:details", identity=identity, pk=str(value))
        return Markup('<a href="{}">{}</a>').format(url, str(value) if full else short(value))

    return render


def euros(attr: str) -> Formatter:
    def render(model: Any, _: str, request: Request) -> Any:
        cents = getattr(model, attr)
        if cents is None:
            return ""
        return f"{cents / 100:,.2f} €".replace(",", " ").replace(".", ",")

    return render


def excerpt(attr: str, length: int = 80) -> Formatter:
    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        if value is None:
            return ""
        text = str(value)
        return text if len(text) <= length else text[: length - 1] + "…"

    return render


def json_summary(attr: str) -> Formatter:
    """JSON long en liste : taille et nombre d'éléments ; le contenu complet reste dans la fiche."""

    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        if value is None:
            return ""
        size = len(json.dumps(value, ensure_ascii=False))
        if isinstance(value, list):
            return f"{len(value)} élément(s), {size} car."
        if isinstance(value, dict):
            return f"{len(value)} clé(s), {size} car."
        return f"{size} car."

    return render


def json_full(attr: str) -> Formatter:
    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        if value is None:
            return ""
        return Markup("<pre class='mb-0'>{}</pre>").format(json.dumps(value, ensure_ascii=False, indent=2))

    return render


def masked_ip(attr: str) -> Formatter:
    """IPv4 sans le dernier octet, IPv6 sans les 80 derniers bits."""

    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        if value is None:
            return ""
        try:
            ip = ipaddress.ip_address(str(value).split("/")[0])
        except ValueError:
            return "?"
        prefix = 24 if ip.version == 4 else 48
        return str(ipaddress.ip_network(f"{ip}/{prefix}", strict=False))

    return render


def truncated(attr: str, length: int) -> Formatter:
    def render(model: Any, _: str, request: Request) -> Any:
        value = getattr(model, attr)
        return "" if value is None else str(value)[:length]

    return render


def _format_datetime(value: datetime) -> str:
    return value.strftime("%d/%m/%Y %H:%M:%S %Z").strip()


def _format_date(value: date) -> str:
    return value.strftime("%d/%m/%Y")


def _format_uuid(value: uuid.UUID) -> str:
    return short(value)


def _format_bool(value: bool) -> Markup:
    return Markup("<span class='text-success'>oui</span>") if value else Markup("non")


# ---------- Filtres ----------


class ChoiceFilter:
    """Filtre à choix fixe : chaque valeur applique sa propre condition."""

    has_operator = False
    template = "sqladmin/filters/lookup_filter.html"
    default_value: UnsetAny = _UNSET

    def __init__(
        self,
        parameter_name: str,
        title: str,
        choices: Sequence[tuple[str, str, ColumnElement[bool]]],
    ) -> None:
        self.parameter_name = parameter_name
        self.title = title
        self._choices = {value: (label, clause) for value, label, clause in choices}

    async def lookups(self, request: Request, model: Any, run_query: Any) -> list[tuple[str, str]]:
        return [("__all", "Tous")] + [(value, label) for value, (label, _) in self._choices.items()]

    async def get_filtered_query(self, query: Select[Any], value: Any, model: Any) -> Select[Any]:
        choice = self._choices.get(str(value))
        return query if choice is None else query.where(choice[1])


def enum_filter(column: InstrumentedAttribute[Any], title: str, labels: dict[Any, str]) -> ChoiceFilter:
    return ChoiceFilter(
        column.key, title, [(str(value), label, column == value) for value, label in labels.items()]
    )


def null_filter(column: InstrumentedAttribute[Any], title: str, yes: str, no: str) -> ChoiceFilter:
    return ChoiceFilter(column.key, title, [("yes", yes, column.is_not(None)), ("no", no, column.is_(None))])


def bool_filter(column: InstrumentedAttribute[Any], title: str) -> ChoiceFilter:
    return ChoiceFilter(
        column.key, title, [("yes", "Oui", column.is_(True)), ("no", "Non", column.is_(False))]
    )


# ---------- Vue de base ----------

# Tables dont la fiche contient des données personnelles : consultation journalisée.
AUDITED_TABLES = frozenset(
    {
        "users",
        "sessions",
        "payments",
        "enrollments",
        "certificates",
        "comments",
        "course_reviews",
        "notification_outbox",
        "mentorships",
        "assignments",
        "assignment_submissions",
        "appointments",
        "mentorship_messages",
        "message_reports",
    }
)


# Types de cible du journal : ceux de l'admin du produit quand ils existent (libellés lisibles
# dans /studio/audit), sinon le nom de la table.
AUDIT_TARGET_TYPES = {"users": "user", "payments": "payment", "course_reviews": "review"}


class ReadOnlyView(ModelView):
    # Double garde : l'autorisation refuse déjà tout sauf la liste et la fiche.
    can_create = False
    can_edit = False
    can_delete = False
    can_export = False
    can_import = False
    can_view_details = True

    page_size = 50
    page_size_options = [25, 50, 100]
    details_template = "backoffice/details.html"
    list_template = "backoffice/list.html"
    column_type_formatters = {
        **ModelView.column_type_formatters,
        uuid.UUID: _format_uuid,
        datetime: _format_datetime,
        date: _format_date,
        bool: _format_bool,
    }
    column_type_formatters_detail = {
        **ModelView.column_type_formatters_detail,
        datetime: _format_datetime,
        date: _format_date,
        bool: _format_bool,
    }

    # Colonnes jamais affichées, ni en liste, ni en fiche (docs/BACKOFFICE.md, section 6).
    secret_columns: ClassVar[Sequence[str]] = ()
    # Paramètres d'adresse acceptés pour filtrer la liste depuis une autre fiche (`?user_id=…`).
    link_params: ClassVar[dict[str, InstrumentedAttribute[Any]]] = {}
    # Liste servie seulement filtrée (tables qui grossissent vite).
    filtered_only: ClassVar[bool] = False
    # Recherche par e-mail de l'utilisateur lié : nom de la colonne qui pointe vers users.
    # (Un nom, pas l'attribut : un descripteur SQLAlchemy ne se lit pas sur une instance de vue.)
    email_join: ClassVar[str | None] = None

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if cls.secret_columns:
            excluded = list(cls.secret_columns)
            cls.column_exclude_list = [*cls.column_exclude_list, *excluded]
            cls.column_details_exclude_list = [*cls.column_details_exclude_list, *excluded]

    # --- Requêtes ---

    def _link_clauses(self, request: Request) -> list[ColumnElement[bool]]:
        clauses: list[ColumnElement[bool]] = []
        for name, column in self.link_params.items():
            raw = request.query_params.get(name)
            if raw:
                try:
                    clauses.append(column == uuid.UUID(raw))
                except ValueError:
                    clauses.append(false())
        return clauses

    def list_query(self, request: Request) -> Select[Any]:
        clauses = self._link_clauses(request)
        if self.filtered_only and not clauses:
            return select(self.model).where(false())
        return select(self.model).where(*clauses)

    def search_query(self, stmt: Select[Any], term: str) -> Select[Any]:
        if self.email_join is None:
            return super().search_query(stmt, term)
        expressions = [cast(getattr(self.model, f), String).ilike(f"%{term}%") for f in self._search_fields]
        user_ids = select(User.id).where(User.email.ilike(f"%{term}%"))
        column = getattr(self.model, self.email_join)
        return stmt.where(or_(false(), column.in_(user_ids), *expressions))

    # --- Fiche ---

    def studio_url(self, model: Any) -> str | None:
        """Équivalent dans le Studio (admin du produit), s'il existe."""
        return None

    async def details_extras(self, request: Request, model: Any) -> list[tuple[str, str, str | None]]:
        """Lignes ajoutées sous la fiche : (libellé, valeur, lien)."""
        return []

    async def details_context(self, request: Request) -> dict[str, Any]:
        model = await self.get_object_for_details(request)
        if model is None:
            return {}
        table = str(getattr(self.model, "__tablename__", ""))
        pk = getattr(model, "id", None)
        if table in AUDITED_TABLES and isinstance(pk, uuid.UUID):
            async with get_sessionmaker()() as db, db.begin():
                target = AUDIT_TARGET_TYPES.get(table, table)
                audit(db, current_admin_id(request), "backoffice.view", target, pk)
        studio = self.studio_url(model)
        return {
            "studio_url": f"{get_settings().frontend_url.rstrip('/')}{studio}" if studio else None,
            "extras": await self.details_extras(request, model),
        }

    async def list_context(self, request: Request) -> dict[str, Any]:
        return {
            "filtered_only_empty": self.filtered_only and not self._link_clauses(request),
        }


def escape_text(value: Any) -> Markup:
    return escape(value)
