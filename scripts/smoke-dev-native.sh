#!/usr/bin/env bash
# Vérifie une instance lancée par `make dev` (local natif) : front, API derrière le proxy de
# Vite, inscription avec e-mail reçu dans Mailpit, connexion d'un compte de démonstration.
#
#   LH_SEED_PASSWORD=<mot de passe des comptes de démonstration> ./scripts/smoke-dev-native.sh
#
# Utilisé par le workflow « Local natif » ; peut aussi servir sur un poste.
# SMOKE_SKIP_MAIL=1 saute l'inscription et la vérification de l'e-mail (sans Mailpit).
set -euo pipefail

FRONT="${FRONT_URL:-http://localhost:8080}"
MAILPIT="${MAILPIT_URL:-http://localhost:8025}"
: "${LH_SEED_PASSWORD:?LH_SEED_PASSWORD est requis (mot de passe des comptes de démonstration)}"

ok() { printf '\033[32mOK\033[0m  %s\n' "$*"; }
fail() {
  printf '\033[31mÉCHEC\033[0m %s\n' "$*" >&2
  exit 1
}

echo "Attente de l'application…"
for _ in $(seq 1 120); do
  curl -fsS "$FRONT/api/v1/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "$FRONT/api/v1/health" >/dev/null || fail "l'API ne répond pas derrière $FRONT"
ok "API joignable par le proxy du front"

curl -fsS "$FRONT/" | grep -q '<div id="root">' || fail "la page d'accueil du front ne répond pas"
ok "Front servi"

jar="$(mktemp)"
trap 'rm -f "$jar"' EXIT

if [[ "${SMOKE_SKIP_MAIL:-0}" == "1" ]]; then
  echo "Inscription et e-mail non vérifiés (SMOKE_SKIP_MAIL=1)."
else
  email="smoke-$(date +%s)-$RANDOM@example.com"
  # Mot de passe jetable, généré à chaque passage (aucun mot de passe écrit dans le dépôt).
  password="$(python3 -c 'import secrets; print("Lh-" + secrets.token_urlsafe(18))')"
  before="$(curl -fsS "$MAILPIT/api/v1/messages" | python3 -c 'import json,sys; print(json.load(sys.stdin)["total"])')"

  status="$(curl -sS -o /dev/null -w '%{http_code}' -c "$jar" -b "$jar" \
    -H "Origin: $FRONT" -H 'Content-Type: application/json' \
    -d "{\"firstName\":\"Test\",\"lastName\":\"Natif\",\"email\":\"$email\",\"password\":\"$password\"}" \
    "$FRONT/api/v1/auth/register")"
  [[ "$status" == "202" ]] || fail "inscription : code $status au lieu de 202"
  ok "Inscription"

  for _ in $(seq 1 60); do
    after="$(curl -fsS "$MAILPIT/api/v1/messages" | python3 -c 'import json,sys; print(json.load(sys.stdin)["total"])')"
    ((after > before)) && break
    sleep 0.5
  done
  ((after > before)) || fail "aucun e-mail reçu dans Mailpit après l'inscription"
  ok "E-mail de vérification reçu dans Mailpit"
fi

status="$(curl -sS -o /dev/null -w '%{http_code}' -c "$jar" -b "$jar" \
  -H "Origin: $FRONT" -H 'Content-Type: application/json' \
  -d "{\"email\":\"marie.dupont@example.com\",\"password\":\"$LH_SEED_PASSWORD\"}" \
  "$FRONT/api/v1/auth/login")"
[[ "$status" == "200" ]] || fail "connexion du compte de démonstration : code $status au lieu de 200"
ok "Connexion d'un compte de démonstration"

curl -fsS "$FRONT/api/v1/courses" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["items"], "catalogue vide"' ||
  fail "catalogue vide ou illisible"
ok "Catalogue lu depuis l'API"

echo "Local natif : tout fonctionne."
