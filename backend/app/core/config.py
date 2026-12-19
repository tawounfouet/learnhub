"""Réglages de l'application, lus dans l'environnement (préfixe `LH_`) ou un fichier `.env`."""

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, PostgresDsn, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# backend/RELEASE : version déployée, écrite par la construction de l'image ou par Ansible.
RELEASE_FILE = Path(__file__).resolve().parents[2] / "RELEASE"


def _release_from_file() -> str | None:
    try:
        return RELEASE_FILE.read_text(encoding="utf-8").strip() or None
    except OSError:
        return None


class Settings(BaseSettings):
    # LH_ENV_FILE choisit le fichier lu (`.env` par défaut) ; vide, aucun fichier n'est lu (tests).
    model_config = SettingsConfigDict(
        env_prefix="LH_", env_file=os.environ.get("LH_ENV_FILE", ".env") or None, extra="ignore"
    )

    # preview : aperçu de pull request sur Vercel (docs/INFRA.md, section 3.2), traité comme la recette.
    environment: Literal["development", "test", "preview", "staging", "production"] = "development"

    # Base de données. En recette (Neon), utiliser la connexion directe pour les migrations.
    database_url: PostgresDsn = PostgresDsn("postgresql+asyncpg://learnhub:learnhub@localhost:5432/learnhub")
    # queue : pool de connexions dans l'API (serveur). null : une connexion par requête, sans cache
    # de requêtes préparées, pour les fonctions sans état derrière le pooler de Neon (aperçus).
    database_pool: Literal["queue", "null"] = "queue"
    database_pool_size: int = 10

    # Supervision (docs/operations/MONITORING.md). log_format vide : JSON dans les environnements
    # exposés, texte en développement. release : version déployée (SHA), pour Sentry et les traces.
    log_format: Literal["json", "text"] | None = None
    log_level: str = "INFO"
    # Fichier RELEASE écrit à la construction de l'image ou au déploiement systemd, sinon.
    release: str | None = Field(default_factory=_release_from_file)
    # Erreurs : Sentry, désactivé sans DSN. Le DSN du front est public par nature (navigateur).
    sentry_dsn: SecretStr | None = None
    sentry_frontend_dsn: str | None = None
    sentry_traces_sample_rate: float = Field(default=0.0, ge=0, le=1)

    # Secret utilisé pour dériver les jetons CSRF. Obligatoire hors développement.
    secret_key: SecretStr = SecretStr("dev-secret-change-me-dev-secret-change-me")

    # Front et cookies
    frontend_url: str = "http://localhost:8080"
    allowed_origins: list[str] = Field(
        default_factory=lambda: ["http://localhost:8080", "http://localhost:4173"]
    )
    cookie_name: str = "lh_session"
    cookie_secure: bool = True
    cookie_domain: str | None = None

    @property
    def effective_cookie_name(self) -> str:
        return "__Host-lh_session" if self.is_production_like else self.cookie_name

    # Sessions (secondes)
    session_idle_timeout: int = 12 * 3600
    session_remember_idle_timeout: int = 30 * 24 * 3600
    session_max_age: int = 30 * 24 * 3600
    mfa_pending_session_ttl: int = 10 * 60

    # Les en-têtes X-Forwarded-For ne sont acceptés que depuis ces réseaux de proxy.
    trusted_proxy_cidrs: list[str] = Field(default_factory=list)

    # Jetons envoyés par e-mail (secondes)
    verify_token_ttl: int = 48 * 3600
    reset_token_ttl: int = 3600

    # Limites de débit par IP. À ne désactiver que pour les tests de bout en bout.
    rate_limit_enabled: bool = True

    # Connexion : verrouillage après trop d'échecs
    login_max_failures: int = 10
    login_lock_seconds: int = 15 * 60

    # Clé séparée pour chiffrer les emails en outbox (pgcrypto) : obligatoire hors développement.
    outbox_encryption_key: SecretStr | None = None
    mfa_encryption_key: SecretStr | None = None

    # E-mails : Mailpit (SMTP) en local, Resend en recette et en production.
    mail_provider: Literal["smtp", "resend"] = "smtp"
    mail_from: str = "LearnHub <no-reply@learnhub.local>"
    mail_reply_to: str | None = None
    resend_api_key: SecretStr | None = None
    resend_api_url: str = "https://api.resend.com"
    smtp_host: str = "127.0.0.1"
    smtp_port: int = 1025
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_starttls: bool = False
    smtp_local_hostname: str = "localhost"
    # Si défini, tous les e-mails partent vers cette adresse (aperçus) : jamais vers de vraies adresses.
    mail_redirect_to: str | None = None

    # Tâches différées (app.core.tasks) : background après la réponse, inline avant la réponse
    # mais après la validation de la transaction (fonctions sans état). Vide : inline en preview,
    # background ailleurs.
    tasks_mode: Literal["background", "inline"] | None = None

    # Mot de passe des comptes de démonstration (script seed, hors production). Lu dans
    # l'environnement ou dans .env ; sans valeur, un mot de passe aléatoire est généré.
    seed_password: SecretStr | None = None

    # Stockage des fichiers, API S3 : Cloudflare R2 en recette et en production, s3rver ou MinIO
    # en local (docs/INFRA.md). Sans point d'accès ni clés, les dépôts répondent « indisponible ».
    s3_endpoint: str | None = None
    s3_bucket: str = "learnhub-media"
    s3_access_key: str | None = None
    s3_secret_key: SecretStr | None = None
    s3_region: str = "auto"

    # Back-office technique en lecture seule (docs/BACKOFFICE.md), sous /api/internal/db/.
    # Vide : actif en développement et en test seulement. Activé par Ansible en recette et en
    # production, derrière une liste d'adresses autorisées dans Caddy. Jamais dans les aperçus.
    backoffice_enabled: bool | None = None

    @field_validator("backoffice_enabled", mode="before")
    @classmethod
    def _blank_is_unset(cls, value: object) -> object:
        # `LH_BACKOFFICE_ENABLED=` (vide, dans un .env) : valeur par défaut de l'environnement.
        return None if value == "" else value

    @property
    def backoffice_active(self) -> bool:
        if self.environment == "preview":
            return False
        if self.backoffice_enabled is not None:
            return self.backoffice_enabled
        return self.environment in ("development", "test")

    @property
    def storage_enabled(self) -> bool:
        return bool(
            self.s3_endpoint
            and self.s3_access_key
            and self.s3_secret_key
            and self.s3_secret_key.get_secret_value()
        )

    # Paiements (Stripe Checkout et Stripe Tax). Sans clés en développement et en test : paiement
    # simulé, sans appel à Stripe. Obligatoires en recette (clé de test) et en production.
    stripe_secret_key: SecretStr | None = None
    stripe_webhook_secret: SecretStr | None = None
    # Code fiscal des cours sans code propre : services fournis par voie électronique.
    stripe_default_tax_code: str = "txcd_10000000"

    @property
    def payments_mode(self) -> Literal["stripe", "simulated", "disabled"]:
        keys = (self.stripe_secret_key, self.stripe_webhook_secret)
        if all(k is not None and k.get_secret_value() for k in keys):
            return "stripe"
        return "simulated" if self.environment in ("development", "test") else "disabled"

    # CAPTCHA (Friendly Captcha). Désactivé si aucune clé n'est fournie.
    captcha_api_key: SecretStr | None = None
    captcha_sitekey: str | None = None
    captcha_verify_url: str = "https://global.frcapi.com/api/v2/captcha/siteverify"

    @property
    def captcha_enabled(self) -> bool:
        # Des valeurs vides (`LH_CAPTCHA_API_KEY=` dans .env) désactivent aussi le contrôle.
        return bool(self.captcha_api_key and self.captcha_api_key.get_secret_value() and self.captcha_sitekey)

    @property
    def captcha_endpoint(self) -> Literal["eu", "global"]:
        """Point d'accès du widget, assorti à l'URL de vérification (hébergement UE ou mondial)."""
        return "eu" if "://eu." in self.captcha_verify_url else "global"

    @property
    def log_json(self) -> bool:
        return self.log_format == "json" if self.log_format else self.is_production_like

    @property
    def is_production_like(self) -> bool:
        return self.environment in ("preview", "staging", "production")

    @property
    def captcha_required(self) -> bool:
        """CAPTCHA exigé en recette et en production (LFS-RM-001). Pas en preview : les aperçus
        sont réservés à l'équipe (authentification Vercel) et ne reçoivent pas d'inscriptions publiques."""
        return self.environment in ("staging", "production")

    @property
    def effective_tasks_mode(self) -> Literal["background", "inline"]:
        if self.tasks_mode is not None:
            return self.tasks_mode
        return "inline" if self.environment == "preview" else "background"

    @model_validator(mode="after")
    def _vercel_origins(self) -> "Settings":
        """En preview, l'adresse du déploiement Vercel n'est connue qu'à l'exécution
        (VERCEL_URL, VERCEL_BRANCH_URL) : elle devient une origine acceptée et, à défaut de
        LH_FRONTEND_URL, l'adresse des liens envoyés par e-mail."""
        if self.environment != "preview":
            return self
        hosts = [os.environ.get(name, "") for name in ("VERCEL_BRANCH_URL", "VERCEL_URL")]
        urls = [f"https://{host}" for host in hosts if host]
        self.allowed_origins = list(dict.fromkeys([*self.allowed_origins, *urls]))
        if urls and "frontend_url" not in self.model_fields_set:
            self.frontend_url = urls[0]
        return self


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if settings.is_production_like and settings.secret_key.get_secret_value().startswith("dev-secret"):
        raise RuntimeError("LH_SECRET_KEY doit être défini en recette et en production.")
    # Un environnement exposé ne peut jamais accepter des inscriptions sans CAPTCHA configuré.
    if settings.captcha_required and not settings.captcha_enabled:
        raise RuntimeError(
            "LH_CAPTCHA_API_KEY et LH_CAPTCHA_SITEKEY sont obligatoires en recette et en production."
        )
    if settings.is_production_like and (
        settings.outbox_encryption_key is None or len(settings.outbox_encryption_key.get_secret_value()) < 32
    ):
        raise RuntimeError("LH_OUTBOX_ENCRYPTION_KEY doit contenir au moins 32 caractères.")
    if settings.is_production_like and (
        settings.mfa_encryption_key is None or len(settings.mfa_encryption_key.get_secret_value()) < 32
    ):
        raise RuntimeError("LH_MFA_ENCRYPTION_KEY doit contenir au moins 32 caractères.")
    if settings.is_production_like and (not settings.cookie_secure or settings.cookie_domain is not None):
        raise RuntimeError("Le cookie __Host- exige Secure et interdit Domain.")
    if settings.environment in ("staging", "production") and not settings.storage_enabled:
        raise RuntimeError(
            "LH_S3_ENDPOINT, LH_S3_ACCESS_KEY et LH_S3_SECRET_KEY sont obligatoires "
            "en recette et en production."
        )
    if settings.environment in ("staging", "production") and settings.payments_mode != "stripe":
        raise RuntimeError(
            "LH_STRIPE_SECRET_KEY et LH_STRIPE_WEBHOOK_SECRET sont obligatoires en recette et en production."
        )
    key = settings.stripe_secret_key.get_secret_value() if settings.stripe_secret_key else ""
    if settings.environment != "production" and key.startswith(("sk_live_", "rk_live_")):
        raise RuntimeError("Clé Stripe de production refusée hors production : utilisez une clé de test.")
    if settings.mail_provider == "resend" and settings.resend_api_key is None:
        raise RuntimeError("LH_RESEND_API_KEY est requise avec LH_MAIL_PROVIDER=resend.")
    return settings
