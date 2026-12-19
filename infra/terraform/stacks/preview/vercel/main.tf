# Aperçus de pull request (docs/INFRA.md, section 3.2 ; ADR 0006) : un projet Vercel et un projet
# Neon dédiés. Chaque PR y reçoit une branche Neon et un déploiement, créés et supprimés par le
# workflow Aperçu (.github/workflows/preview.yml). Exception assumée au principe P1 : rien ici ne
# sert à la recette, à la production ni à la bascule entre fournisseurs. Pas de CAPTCHA : les
# aperçus sont réservés à l'équipe Vercel (décision du 10/12/2026, LFS-RM-001).

# Pas de dépôt Git relié : c'est GitHub Actions qui déploie, après les migrations.
resource "vercel_project" "preview" {
  name = "learnhub-preview"
  # Région des fonctions (fra1) : fixée par vercel.preview.json, avec le reste du déploiement.

  # Aperçus réservés aux membres de l'équipe Vercel ; le workflow passe par le jeton de
  # contournement pour l'automatisation (en-tête x-vercel-protection-bypass).
  vercel_authentication = {
    deployment_type = "standard_protection"
  }
  protection_bypass_for_automation = true
}

# Base des aperçus : la branche principale sert de parent à une branche par PR.
resource "neon_project" "preview" {
  name       = "learnhub-preview"
  org_id     = var.neon_org_id
  region_id  = var.neon_region
  pg_version = 16

  history_retention_seconds = 21600

  branch {
    name          = "main"
    database_name = "learnhub"
    role_name     = "learnhub"
  }
}

resource "random_password" "secret_key" {
  length  = 64
  special = false
}

# Clé de chiffrement de la file des e-mails (outbox), exigée hors développement.
resource "random_password" "outbox_encryption_key" {
  length  = 64
  special = false
}

resource "random_password" "mfa_encryption_key" {
  length  = 64
  special = false
}

locals {
  # Réglages communs à tous les aperçus. LH_DATABASE_URL est propre à chaque déploiement
  # (branche Neon de la PR) : le workflow la passe à « vercel deploy ».
  settings = {
    LH_ENVIRONMENT      = "preview"
    LH_DATABASE_POOL    = "null"
    LH_TASKS_MODE       = "inline"
    LH_ALLOWED_ORIGINS  = "[]"
    LH_MAIL_PROVIDER    = "resend"
    LH_MAIL_FROM        = var.mail_from
    LH_MAIL_REDIRECT_TO = var.mail_redirect_to
  }
}

resource "vercel_project_environment_variable" "settings" {
  for_each = local.settings

  project_id = vercel_project.preview.id
  key        = each.key
  value      = each.value
  target     = ["preview"]
  sensitive  = false
}

resource "vercel_project_environment_variable" "secret_key" {
  project_id = vercel_project.preview.id
  key        = "LH_SECRET_KEY"
  value      = random_password.secret_key.result
  target     = ["preview"]
  sensitive  = true
}

resource "vercel_project_environment_variable" "outbox_encryption_key" {
  project_id = vercel_project.preview.id
  key        = "LH_OUTBOX_ENCRYPTION_KEY"
  value      = random_password.outbox_encryption_key.result
  target     = ["preview"]
  sensitive  = true
}

resource "vercel_project_environment_variable" "mfa_encryption_key" {
  project_id = vercel_project.preview.id
  key        = "LH_MFA_ENCRYPTION_KEY"
  value      = random_password.mfa_encryption_key.result
  target     = ["preview"]
  sensitive  = true
}

resource "vercel_project_environment_variable" "resend_api_key" {
  project_id = vercel_project.preview.id
  key        = "LH_RESEND_API_KEY"
  value      = var.resend_api_key
  target     = ["preview"]
  sensitive  = true
}
