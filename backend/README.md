# LearnHub - API (backend)

API REST de LearnHub : Python 3.12, FastAPI, SQLAlchemy 2 (async), PostgreSQL 16, Alembic.
Conception : [`docs/API.md`](../docs/API.md), [`docs/DATA_MODEL.md`](../docs/DATA_MODEL.md), [`docs/STACK.md`](../docs/STACK.md).

## État (jalon J1, Socle technique)

| Élément | État |
| --- | --- |
| Projet, configuration, format d'erreur RFC 9457 | Fait |
| Docker Compose (PostgreSQL 16, Mailpit, API), Dockerfile, CI | Fait |
| Migrations : identité (`users`, `sessions`, `email_tokens`) et contenu des cours (7 tables, recherche plein texte) | Fait |
| Authentification et compte : les 12 endpoints de la section 1 de `docs/API.md` | Fait |
| Comptes de démonstration (`python -m app.scripts.seed`) | Fait |
| Développement local natif, sans Docker (`make db-native`, `make dev`) | Fait |
| E-mails : Resend en recette et en production, Mailpit en local (texte et HTML) | Fait |
| Outbox transactionnelle pgcrypto et worker de reprise (LFS-RM-002) | Implémentation proposée, à recetter |
| Catalogue en lecture (`GET /courses`, `GET /courses/{idOrSlug}`), cours de démonstration de la maquette | Fait |
| Client TypeScript généré et branchement du front (`npm run dev:api`) | Fait |
| Infrastructure et déploiement : Terraform et Ansible dans [`infra/`](../infra/README.md) | Écrit, environnements à créer |

## Démarrer en local

Deux modes au choix, avec le même code et la même configuration (`LH_ENVIRONMENT=development`) :
**local Docker** et **local natif** (sans Docker). Ils utilisent les mêmes ports (5432, 1025, 8025,
8000, 8080) : lancer l'un ou l'autre. Raisons de ce choix : [ADR 0007](../docs/adr/0007-developpement-local-natif-et-docker.md).

Une fois lancé, quel que soit le mode :

- Front branché sur l'API : http://localhost:8080
- API et documentation interactive : http://localhost:8000/api/v1/docs
- E-mails envoyés (vérification, mot de passe oublié) : http://localhost:8025
- Données de démonstration : le catalogue de la maquette (10 cours et leurs 7 formateurs) et les
  comptes `marie.dupont@example.com` (apprenante), `jean.martin@example.com` (formateur),
  `camille.laurent@example.com` (administratrice). Leur mot de passe est celui de la variable
  `LH_SEED_PASSWORD` ; sans elle, un mot de passe aléatoire est généré et affiché au chargement des
  données.

### Local Docker

```bash
make dev-docker            # ou : docker compose up (PostgreSQL, Mailpit, API)
npm run dev:api            # le front, dans un autre terminal
```

`LH_SEED_PASSWORD` se met dans le fichier `.env` à la racine, lu par Docker Compose.

**Isolation réseau (LFS-RM-003) :** les ports Docker `5432`, `1025`, `8025` et `8000`
sont publiés uniquement sur `127.0.0.1` et ne doivent pas être joignables depuis le LAN.
Le script natif lance également Mailpit, Uvicorn et Vite sur `127.0.0.1`.
Utiliser `docker compose config` pour vérifier les bindings, puis un poste distinct du réseau
pour le test négatif `NET-03`. Les mots de passe locaux sont exclusivement de développement.
Le service PostgreSQL installé directement sur le poste doit aussi être configuré avec
`listen_addresses = localhost` et une politique `pg_hba.conf` restreinte ; ce réglage est
administré hors dépôt.

### Local natif (sans Docker)

**Prérequis**

| Outil | macOS (Homebrew) | Ubuntu, Debian | Windows |
| --- | --- | --- | --- |
| uv (installe Python 3.12) | `brew install uv` | `curl -LsSf https://astral.sh/uv/install.sh \| sh` | `winget install astral-sh.uv` |
| Node.js 22 | `brew install node@22` | NodeSource ou `nvm install 22` | `winget install OpenJS.NodeJS.LTS` |
| PostgreSQL 16 | `brew install postgresql@16`, puis `brew services start postgresql@16` | `sudo apt install postgresql-16` (dépôt PGDG si absent) | Installateur EDB |
| Mailpit | `brew install mailpit` | Script d'installation de Mailpit | Binaire publié par le projet |

Sous Windows, les scripts se lancent depuis WSL ou Git Bash.

**Une seule fois** : créer le rôle `learnhub` et les bases `learnhub` et `learnhub_test`.

```bash
make db-native             # ou : ./scripts/setup-native-db.sh
```

Le script cherche un accès administrateur à PostgreSQL (utilisateur courant, puis
`sudo -u postgres`) ; sinon, le donner avec `PG_ADMIN="psql -U postgres -h localhost"`.

**Au quotidien**

```bash
make dev                   # ou : ./scripts/dev-native.sh
make dev SEED=1            # charge aussi les données de démonstration (idempotent)
```

Le script crée `backend/.env` s'il manque (copie de `.env.example`), installe les dépendances,
applique les migrations, puis lance Mailpit, l'API (rechargement automatique) et le front, avec
des journaux préfixés `[mail]`, `[api]` et `[web]`. Ctrl-C arrête les trois. Si Mailpit tourne déjà
comme service, il est réutilisé ; `LH_SKIP_MAILPIT=1` permet de s'en passer (les e-mails échouent
alors). `LH_SEED_PASSWORD` peut se mettre dans `backend/.env`.

Vérification de bout en bout (inscription, e-mail reçu, connexion, catalogue), une fois `make dev`
lancé : `LH_SEED_PASSWORD=… ./scripts/smoke-dev-native.sh`. Le workflow « Local natif » la rejoue
sur Ubuntu et macOS.

**Sans les scripts**, les commandes équivalentes :

```bash
cd backend
cp .env.example .env
uv sync
uv run alembic upgrade head
uv run python -m app.scripts.seed
uv run uvicorn app.main:app --reload
# dans un autre terminal, à la racine :
npm run dev:api
```

## Tests et qualité

Les tests tournent contre un vrai PostgreSQL 16 (base `learnhub_test`, créée par Docker Compose ou
par `make db-native` ; sinon définir `LH_TEST_DATABASE_URL`). Ils appliquent les migrations dans les
deux sens et vérifient que les modèles et les migrations ne divergent pas. Ils ignorent le fichier
`.env` du développeur (`LH_ENV_FILE` vide).

```bash
uv run pytest
uv run ruff check . && uv run ruff format --check .
uv run mypy app tests
```

## Organisation

```text
app/
  core/            configuration, base de données, erreurs, sécurité, e-mails, limites de débit
  modules/
    identity/      comptes, sessions, authentification (models, schemas, service, router, deps)
    catalog/       contenu des cours, catalogue en lecture
  scripts/
    seed.py             données de démonstration (comptes et catalogue)
    demo_catalog.json   catalogue exporté de la maquette (`npx tsx scripts/export-demo-catalog.ts`)
    export_openapi.py   contrat OpenAPI pour le front (`npm run api:generate`)
migrations/        Alembic (révisions écrites à la main, vérifiées par `alembic check`)
tests/
```

## Choix de sécurité

- **Sessions** : jeton aléatoire de 256 bits dans un cookie `HttpOnly`, `SameSite=Lax` ; seule son
  empreinte SHA-256 est stockée. Expiration après 12 h d'inactivité (30 jours avec « Se souvenir de
  moi »), 30 jours au maximum. Suspension, changement de mot de passe ou suppression du compte
  révoquent toutes les sessions.
- **CSRF** : en-tête `X-CSRF-Token` obligatoire sur toute écriture authentifiée (valeur dérivée de la
  session par HMAC, renvoyée par `GET /me`), plus refus des requêtes venant d'une autre origine.
- **Mots de passe** : Argon2id, 12 caractères minimum, refus des mots de passe courants ou contenant
  le nom ou l'e-mail. Verrouillage de 15 minutes après 10 échecs sur un compte.
- **Énumération des comptes** : réponses identiques pour un e-mail inconnu et un mauvais mot de passe,
  et pour « mot de passe oublié ».
- **Limites de débit** : en mémoire du processus (suffisant pour une instance ; à partager avant
  d'en lancer plusieurs).
- **CAPTCHA (LFS-RM-001)** : facultatif uniquement en local et dans les tests. Les environnements
  `staging` et `production` exigent `LH_CAPTCHA_API_KEY` et `LH_CAPTCHA_SITEKEY` au démarrage.
  Un jeton négatif renvoie 422 ; une indisponibilité, un timeout ou une réponse malformée du fournisseur
  renvoie 503 avec `Retry-After: 30`, sans créer de compte. Ne jamais journaliser les jetons.

## E-mails

| Environnement | Transport | Réglages |
| --- | --- | --- |
| Développement, tests de bout en bout | SMTP vers Mailpit (http://localhost:8025) | `LH_MAIL_PROVIDER=smtp` (défaut) |
| Recette, production | API Resend | `LH_MAIL_PROVIDER=resend`, `LH_RESEND_API_KEY`, `LH_MAIL_FROM` (adresse d'un domaine vérifié dans Resend), `LH_MAIL_REPLY_TO` facultatif |

- Chaque e-mail part en texte et en HTML, avec une catégorie (`verify_email`, `password_reset`,
  `password_changed`) visible dans le tableau de bord Resend.
- Une clé d'idempotence par e-mail : une nouvelle tentative ne crée jamais de doublon. Trois essais
  sur erreur réseau, 429 ou 5xx ; un refus définitif (domaine non vérifié, clé invalide) est
  journalisé sans nouvel essai. Un échec d'envoi ne fait jamais échouer la requête.
- Mise en place : vérifier le domaine d'envoi dans Resend (enregistrements SPF, DKIM et DMARC), de
  préférence en région `eu-west-1` (envoi depuis l'Irlande). Resend conserve ses données aux
  États-Unis : l'inscrire au registre des traitements avec ses clauses contractuelles types.
- Les e-mails sont enregistrés **dans la même transaction** que l'action d'identité, avec leur
  contenu chiffré par `pgcrypto` ; seuls un hachage du destinataire et des métadonnées
  techniques sont visibles en clair. L'envoi immédiat par tâche de fond est une optimisation :
  le worker `python -m app.scripts.worker` reprend les entrées après crash. Le même processus
  exécute les tâches planifiées de procrastinate (rappels d'apprentissage chaque heure, nettoyage
  chaque nuit) ; `app.scripts.outbox_worker` reste un alias pour les déploiements existants.
- Une confirmation d'envoi purge le contenu chiffré. Une expiration empêche l'envoi d'un lien
  désormais invalide. Après 8 tentatives infructueuses, le message passe en `failed`.
- En staging et production, définir `LH_OUTBOX_ENCRYPTION_KEY` (au moins 32 caractères)
  dans le coffre Ansible, distincte de `LH_SECRET_KEY`. **Ne jamais perdre cette clé** tant que
  des événements chiffrés restent en attente ; sa rotation nécessite une migration.
- Définir aussi `LH_MFA_ENCRYPTION_KEY` (au moins 32 caractères, distincte) pour les secrets TOTP.
  Une rotation exige de ré-enrôler les administrateurs ou de rechiffrer les secrets avant le basculement.
- Outbox `at-least-once` : un crash après acceptation distante peut produire une deuxième
  tentative avec la même clé d'idempotence. Surveiller les lignes `pending` anciennes ou
  `failed`, le nombre de tentatives et l'état du processus worker.
- Le stockage de liens de reset chiffrés impose de sécuriser la base, les sauvegardes et les
  secrets. Un envoi réel via Resend reste à valider en recette.
