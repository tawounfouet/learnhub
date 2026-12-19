# Architecture - LearnHub

> Document de référence technique : comment le système est construit et comment les données circulent. Les jugements de valeur sont dans [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md) ; les faits d'exécution dans [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md).

---

## 1. Vue système

```
Navigateur (React 19, SPA)
   |  pages chargées à la demande (src/app/routes.tsx:10-42)
   |  /api/* sur la même origine que le front
   v
Proxy inverse
   +-- dev Vite :8080        (npm run dev:api, package.json:21)
   +-- VM Caddy / Nginx      (infra/ansible, systemd :8000 en local)
   +-- Vercel rewrites       (vercel.preview.json:12-15)
        |
        +-- dist/ SPA statique, toutes les URL -> index.html
        |      (vercel.json:1-3, public/_redirects)
        |
        +-- /api/v1/* -> FastAPI create_app() (backend/app/main.py:41-90)
                  |     +-- VM : uvicorn 127.0.0.1:8000
                  |         --proxy-headers --forwarded-allow-ips 127.0.0.1
                  |         (systemd/learnhub-api.service.j2:15)
                  |     +-- aperçu : api/index.py (maxDuration 30 s,
                  |         vercel.preview.json:6-10)
                  |
                  +-- PostgreSQL 16 (SQLAlchemy 2 async, Alembic, 22 tables)
                  +-- Cloudflare R2 / s3rver (URL pré-signées, dépôt direct navigateur -> stockage)
                  +-- Stripe (Checkout + webhook signé)
                  +-- Resend / Mailpit (outbox chiffrée, worker Procrastinate)
                  +-- Sentry + OpenTelemetry (configuration, main.py:43-56)
```

**Topologie de déploiement réelle :**

| Composant | Hébergement | Particularité |
|---|---|---|
| Démo statique | Vercel / Netlify | Build mock par défaut, `vercel.json:1-3` et `public/_redirects` renvoient tout vers `index.html` |
| Aperçus PR | Vercel + Neon | Une branche `preview/pr-<n>` par PR, fonction Python `api/index.py:12-16`, `maxDuration: 30`, protection Vercel (`.github/workflows/preview.yml:3-11`) |
| Recette | VM (fournisseur actif, Hetzner par défaut) | Caddy, systemd, PostgreSQL, worker, R2, Resend, Stripe test (`.github/workflows/deploy.yml:156-176`) |
| Production | VM (fournisseur actif) | Même pile, secrets du coffre, déclenchement par tag `v*` avec approbation (`.github/workflows/deploy.yml:6-7`) |
| Développement | Local | Docker Compose (PostgreSQL, Mailpit, API) ou natif via `make dev`, front séparé (`docker-compose.yml:7-35`) |

---

## 2. API FastAPI (`backend/app/`)

### 2.1 Organisation

Chaque module métier (`catalog`, `identity`, `learning`, `community`, `notifications`, `instructor`, `admin`, `media`, `payments`, `studio`) suit la même coupe : `models.py` (tables SQLAlchemy), `schemas.py` (Pydantic, sortie en `camelCase`), `service.py` (règles métier), `router.py` (endpoints). Les préoccupations transverses sont dans `core/` : `config.py`, `db.py`, `errors.py`, `security.py`, `rate_limit.py`, `tasks.py`, `health.py`, `observability.py`, `captcha.py`, `mail.py`, `storage.py`.

Le câblage est centralisé dans `create_app()` :

```python
app = FastAPI(lifespan=lifespan, ...)              # main.py:45-54
install_error_handlers(app)                        # :55
init_tracing(settings, "api", app)                 # :56
app.include_router(identity_router, prefix="/api/v1")  # :74
... 11 routeurs au total                            # :73-83
if settings.backoffice_active: mount_backoffice(app)  # :84-87
app.add_middleware(RequestContextMiddleware)        # :88-89
```

Conventions non standard à connaître :

- Le préfixe `/api/v1` est appliqué une fois par `include_router`, pas dans chaque routeur (`main.py:30`, `:73-83`).
- Les réglages sont lus via `get_settings()` mis en cache (`core/config.py:204-232`) ; `LH_ENV_FILE=""` désactive la lecture du fichier `.env` (`:24-26`), ce qu'utilisent les tests et l'aperçu.
- Le back-office SQLAdmin est monté dans la même application, uniquement si `backoffice_active` (`main.py:84-87`), avec une session admin et une autorisation lecture seule (`backoffice/auth.py:60-72`, `:83-87`).
- `src/api/openapi.json` et `src/api/schema.d.ts` sont générés depuis l'API (`package.json:20`) et contrôlés en CI.

### 2.2 Cycle de vie d'une requête

```
Requete HTTP
  -> RequestContextMiddleware   identifiant de requete + journal d'acces
     (ajoute en dernier, donc enveloppe tout le reste, main.py:88-89)
  -> check_origin               POST/PUT/PATCH/DELETE avec Origin non autorise -> 403
     (main.py:60-66 ; webhooks serveur a serveur sans Origin non concernes, :62-63)
  -> route /api/v1/...           un des 11 routeurs (main.py:73-83)
  -> dependances                DbSession (session SQLAlchemy) + auth
     get_auth : cookie lh_session -> resolve_session -> statut actif -> CSRF
     (identity/deps.py:31-43)
  -> handler -> service         regles metier, verifications de propriete
  -> PostgreSQL                 transaction, contraintes CHECK/FK
  -> reponse                    + X-Content-Type-Options, Referrer-Policy,
                                Cache-Control no-store (main.py:68-70)
  -> erreur                     ApiError -> application/problem+json, code stable
     (core/errors.py:35-52, :55)
```

Le middleware d'origine est défini avant l'ajout de `RequestContextMiddleware`, ce qui place ce dernier à l'extérieur dans la chaîne Starlette. Cet ordre est volontaire : le journal d'accès voit aussi les requêtes rejetées.

### 2.3 Flux métier clés

**Connexion et session**

```
Navigateur --POST /api/v1/auth/login--> API
   captcha (en environnement expose)       core/captcha.py
   verify_password_async                   core/security.py
   -> UserSession(token_hash SHA-256, expires_at)
   -> cookie lh_session HttpOnly/Secure/SameSite=lax
      (identity/router.py:55-66)  ⚠️ secret passe par le navigateur, jamais relu en clair cote serveur
   -> MeOut.csrf_token                     (identity/schemas.py:118-119)
Navigateur --requete suivante--> API
   cookie + X-CSRF-Token (deps.py:39-42)
```

**Achat d'un cours payant**

```
Navigateur --POST /checkout--> API
   VerifiedAuth (e-mail verifie)           deps.py
   withdrawal_waiver obligatoire           payments/service.py:57-63
   cours PUBLISHED et prix serveur         payments/service.py:64-89
   -> Payment PENDING + session Stripe
Navigateur --redirect--> Stripe Checkout   checkout_url (payments/service.py:102)
Stripe --webhook signe--> API              payments/router.py:27-37
   verify_webhook(payload, signature)      payments/router.py:35
   -> handle_event idempotent              payments/service.py:108-133
   -> Payment PAID + Enrollment dans la meme transaction (payments/service.py:158-173)
   -> notification via outbox              payments/service.py:176-183
   ⚠️ le webhook est public, authentifie par signature et non par session
```

**Dépôt et finalisation d'un fichier**

```
Navigateur --POST /media--> API            media/router.py:16
   -> MediaUpload + URL presignee PUT      media/service.py:105
Navigateur --PUT fichier--> R2/s3rver      signature couvre l'hote, media/service.py:105
Navigateur --POST /media/{id}/complete--> API
   verifie owner, taille, type, octets     media/service.py:109-138
   -> Upload READY, sinon suppression du depot (media/service.py:129-134)
```

---

## 3. Modèle de données

22 tables, toutes avec `id` UUID sauf les tables de jointure et de compteurs. PostgreSQL fournit les enum (`pg_enum`), tableaux (`ARRAY`), `CITEXT`, `INET` et contraintes `CHECK`.

```
users (CITEXT email unique, role, status, password_hash Argon2id)
  |--< sessions            token_hash, expires_at, revoked_at, ip, user_agent
  |--< email_tokens        hash, purpose, expires_at
  |--< courses             instructor_id RESTRICT, slug unique, price_cents, status
  |        |--< modules          course_id CASCADE
  |        |--< videos           owner_id RESTRICT, tier, status
  |        |--< lessons          module_id CASCADE, video_id SET NULL (unique)
  |        |       |--< quiz_questions   answer_index jamais envoye au client
  |        |       |--< resources        fichiers R2 ou liens https
  |        |--< media_uploads    owner_id CASCADE
  |--< enrollments         user/course RESTRICT, status ACTIVE/REVOKED
  |        |--< lesson_progress  (enrollment_id, lesson_id) PK, minutes
  |--< activity_daily      (user_id, date) PK, series
  |--< certificates        sequence + code LH-AAAA-NNNNN-XXXXXX
  |--< payments            user/course RESTRICT, amount_cents, tax_cents, status
  |--< course_reviews      course/user CASCADE
  |--< comments            lesson CASCADE, author RESTRICT, parent CASCADE
  |--< notifications       user CASCADE, link interne '/...'
  |--< learning_reminders  (user_id, kind) PK
  |--< audit_log           actor_id SET NULL
  +--< storage_garbage     chemin R2, purge apres 24 h

notification_outbox  charge utile chiffree, idempotency_key unique, etat/ tentatives
rate_limit_buckets   key_hash, hits, expires_at (limite atomique PostgreSQL)
```

Points clés :

- Les identifiants sont des `uuid.UUID` générés par `new_id()` côté application, sauf `certificates.number` issu d'une séquence PostgreSQL (`learning/models.py:100`).
- Les champs sensibles sont hachés : `User.password_hash` (`identity/models.py:47`), `UserSession.token_hash` en `LargeBinary` (`:82`), `EmailToken.token_hash` (`:98`), `RateLimitBucket.key_hash` (`core/rate_limit_models.py:14`).
- Les suppressions sont explicites : `CASCADE` pour les dépendances de la leçon et des notifications, `RESTRICT` pour les références financières et d'appartenance, `SET NULL` pour l'auteur d'un audit ou la vidéo d'une leçon.
- `certificates.code` est unique et publiquement vérifiable ; le générateur ajoute un suffixe aléatoire de six caractères (`learning/certificates.py:27-38`). Le commentaire du modèle est resté au format court (bug B4).
- Les migrations Alembic sont dans `backend/migrations/versions/` (18 fichiers) ; les tests réappliquent `downgrade base` puis `upgrade head` sur une base dédiée.

---

## 4. Frontend (racine `src/`)

### 4.1 Organisation et routage

`src/main.tsx:9-10` synchronise `?simulateErrors=1` puis initialise la surveillance. `src/app/App.tsx:8-9` choisit `createBrowserRouter` ou `createMemoryRouter` selon `VITE_ROUTER=memory` (build « artifact »). `src/app/routes.tsx:101-151` déclare les routes dans `AppShell`, avec `lazy()` sur chaque page (`:10-42`).

Les gardes dépendent du mode :

```tsx
const signedIn = (page) => (isLiveApi ? <AuthGate>{page}</AuthGate> : page);      // routes.tsx:86
const guest = (page) => standalone(<GuestOnly>{page}</GuestOnly>);                 // :87
const visitorAllowed = (page) => (isLiveApi ? <VisitorAllowed>{page}</VisitorAllowed> : page); // :89
const guard = (role, page) => <RequireRole role={role}>{page}</RequireRole>;       // :44
```

En mode API, les routes d'authentification n'existent que si `isLiveApi` (`:91-99`) ; en mode démo, le rôle vient de `localStorage`. Les anciennes URL `/instructor/*` et `/admin/*` sont redirigées vers `/studio/*` avec recherche et ancre conservées (`:48-71`, `:143`).

### 4.2 État et accès aux données

Un seul point d'entrée : `src/hooks/queries.ts:20` appelle `api` défini dans `src/data/backend.ts:9` :

```ts
export const api: typeof httpApi = isLiveApi ? httpApi : mock;
```

`isLiveApi` est déterminé au build par `VITE_API=http` (`src/lib/runtime.ts:6-8`). Les 61 fonctions de `src/data/api.ts` (mock) et de `AVAILABLE` (`src/data/http/index.ts:1252-1314`) ont les mêmes noms ; `httpApi` superpose `AVAILABLE` sur un fallback `notYet` (`:1454`, `:1462`). Les valeurs dérivées ne sont jamais stockées : `src/domain/selectors.ts`, libellés dans `src/domain/labels.ts`, formats `fr-FR` dans `src/lib/format.ts`.

Le client HTTP (`src/data/http/client.ts:79-86`) utilise `openapi-fetch` avec `credentials: "include"`, deux middlewares : ajout de `X-CSRF-Token` (`:39-46`) et détection des 401 (`:70-77`). Les erreurs RFC 9457 sont traduites en erreurs du domaine (`:95-103`). Le jeton CSRF est mémorisé par `setCsrfToken` (`:35-37`) et alimenté par `/me`, `/auth/login` et `/auth/register` (`src/data/http/index.ts:245`).

### 4.3 Persistance locale

| Clé | Stockage | Consommateur | Rôle |
|---|---|---|---|
| `learnhub-demo:db` | `localStorage` | `src/data/mockDb.ts:8`, lue en `:36`, écrite en `:63` | Base de la démo, versionnée via `DB_VERSION` (`:40`) ; réinitialisée si version différente ou JSON corrompu (`:44-47`) |
| `learnhub-demo:role` | `localStorage` | `src/session/DemoSession.tsx:7`, `:35`, `:49` | Rôle simulé (learner / instructor / admin) |
| `learnhub-demo:simulate-errors` | `sessionStorage` | `src/data/mockDb.ts:9`, `:81-90` et `src/pages/Settings.tsx:151-161` | Fait échouer la moitié des requêtes pour exercer les écrans d'erreur |
| `lh_session` | cookie `HttpOnly`, `Secure`, `SameSite=lax` | `identity/router.py:55-66`, `identity/deps.py:32` | Session réelle en mode API |
| Préférences et options d'écran | `localStorage` via `use-local-storage.ts:7-17` et `studio/list/screen-options.ts:14-38` | réglages d'affichage | État UI local, jamais envoyé à l'API |

Le mode démo simule une latence de 60 à 200 ms sauf en test (`mockDb.ts:69-74`) et publie les cours planifiés arrivés à échéance à la première lecture (`:96-108`), ce qui reproduit la tâche de fond du backend.

### 4.4 Styles et thème

`tailwind.config.ts:5-13` définit `darkMode: ["class"]`, un contenu limité en pratique à `./src/**/*.{ts,tsx}` (`:11`) et deux plugins (`tailwindcss-animate`, `@tailwindcss/typography`). `public/theme-init.js` applique le thème avant le rendu. La CSP unique est dans `security/csp.json:1-18`, partagée par Caddy, Nginx et `vite preview` pendant les E2E.

---

## 5. Conventions transverses à connaître

| Sujet | Convention |
|---|---|
| Erreurs API | `application/problem+json`, champ `code` stable, titres centralisés dans `backend/app/core/errors.py:12-32` ; le client traduit vers des classes du domaine (`client.ts:95-103`) |
| Noms de champs | `snake_case` dans l'API et la base, `camelCase` sur le fil via les modèles Pydantic `CamelModel` (`identity/schemas.py:118-127`) |
| Identifiants dans l'URL | UUID en chemin, slug de cours accepté en lecture (`catalog/router.py:45`) ; les anciennes URL font l'objet de redirections explicites (`routes.tsx:56-71`) |
| Dates | `Europe/Paris` pour les tests (`TZ` en CI, `.github/workflows/ci.yml:32-33` ; `timezoneId` E2E, `playwright.config.ts:18`) et formatage `fr-FR` centralisé (`src/lib/format.ts:1-2`) |
| Upload | Dépôt R2 par URL pré-signée, finalisation côté API avec vérification du propriétaire, de la taille et des octets (`media/service.py:109-138`) |
| E-mails | Jamais envoyés directement : file outbox chiffrée (`notifications/models.py:56-81`), worker Procrastinate puis Resend/Mailpit |
| Tâches | `TaskQueue.enqueue` unique, mode `background` sur serveur, `inline` sur Vercel (`core/tasks.py:1-11`), déclenchées après validation de la transaction |
| Sessions | Cookie `lh_session`, jeton stocké haché, CSRF obligatoire sur toute méthode non sûre (`deps.py:21-22`, `:39-42`) |
| Mode démo | Aucune donnée serveur, `VITE_API` non défini ; `?simulateErrors=1` active les pannes simulées (`mockDb.ts:76-94`) |
| Build de release | `VITE_API=http` obligatoire (`scripts/check-release-build.mjs:2-4`) ; le build mock sert uniquement la démo |
| Dépendances npm | `npm ci` et `.npmrc:2` (`legacy-peer-deps=true`) à cause de Vitest ; ne pas remplacer par `npm install` |

---

## 6. Limites structurelles (résumé)

Ces choix sont détaillés et argumentés dans [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md) :

1. La documentation du README décrit un état antérieur au code (B1, B2, B3, B5, B6), sans contrôle CI dédié.
2. La couche de données est implémentée deux fois, mock et HTTP, avec 61 signatures à maintenir en parallèle.
3. L'invalidation React Query est globale après chaque mutation (`src/hooks/queries.ts:20-22`), coûteuse en mode API.
4. La liste des sessions et la révocation par appareil ne sont pas exposées, malgré le modèle `UserSession` présent (`identity/models.py:77-89`).
5. Le back-office est monté dans l'application publique dès que sa configuration est active (`main.py:84-87`), ce qui élargit la surface à surveiller.
6. L'infra multi-fournisseurs repose sur cinq variables de Makefile (`infra/Makefile:15-20`) ; une erreur de `ROOT` change de pile sans garde-fou local.

---

*Document descriptif au présent. Aucun correctif n'est proposé ici : voir [`RECOMMANDATIONS.md`](./RECOMMANDATIONS.md).*
