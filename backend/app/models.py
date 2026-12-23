"""Importe tous les modèles pour qu'ils soient enregistrés dans `Base.metadata` (Alembic, tests)."""

from app.core import rate_limit_models as rate_limit_models
from app.core.db import Base
from app.modules.admin import models as admin_models
from app.modules.catalog import models as catalog_models
from app.modules.community import models as community_models
from app.modules.identity import models as identity_models
from app.modules.learning import models as learning_models
from app.modules.media import models as media_models
from app.modules.mentoring import models as mentoring_models
from app.modules.notifications import models as notification_models
from app.modules.payments import models as payment_models

__all__ = [
    "Base",
    "admin_models",
    "catalog_models",
    "community_models",
    "identity_models",
    "learning_models",
    "media_models",
    "mentoring_models",
    "notification_models",
    "payment_models",
    "rate_limit_models",
]
