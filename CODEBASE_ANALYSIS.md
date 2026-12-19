# Analyse de la codebase - LearnHub

> **ANALYSE DATEE - NON NORMATIVE**
>
> Photographie technique du 19 decembre 2026, etablie sur la baseline applicative
> `1644ef161cfa8cf6d2abd7e486198165533212fe` et la baseline documentaire
> `4ffa017f23bfee8225e91e745a03691597a7c2d6`. Les statuts courants sont tenus uniquement dans
> [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md).
> Une topologie de recette ou production decrite ici ne prouve pas qu'elle est provisionnee.

> Analyse réalisée le 19 décembre 2026. Périmètre : SPA Vite/React à la racine, API FastAPI dans `backend/`, infrastructure Terraform/OpenTofu et Ansible dans `infra/`, CI/CD, sécurité, bugs confirmés et dette technique.

---

## 1. Vue d'ensemble

LearnHub est un dépôt unique qui contient trois sous-systèmes exécutables : une SPA de démonstration autonome, une API FastAPI/PostgreSQL, et une pile d'infrastructure qui déploie l'API et le front sur des VM, avec des aperçus de PR sur Vercel. La SPA possède deux modes de données sélectionnés au build : une maquette `localStorage` par défaut (`src/lib/runtime.ts:6`) et l'API réelle avec `VITE_API=http` (`src/data/backend.ts:9`). Les deux modes partagent les mêmes signatures de services ; les 61 fonctions exportées par la maquette sont toutes branchées sur l'API (`src/data/http/index.ts:1252-1314`, `src/data/http/index.ts:1462`).

| Package | Stack | LOC mesurées | Rôle |
|---|---|---|---|
| Racine `src/` | TypeScript 5.8, React 19, Vite 8, React Router 8, React Query 5, Tailwind 3 | 33 231 (160 fichiers `.ts`/`.tsx`) | SPA : catalogue, apprentissage, studio formateur, administration |
| `backend/app/` | Python 3.12, FastAPI, SQLAlchemy 2 async, PostgreSQL 16, Alembic | 13 395 (101 fichiers `.py`) | API : 82 routes décorées, 22 tables métier, auth, paiements, médias |
| `infra/` | OpenTofu/Terraform, Ansible, Caddy, Nginx, systemd | 7 383 (fichiers `.tf`, `.yml`, `.yaml`) | Provisioning multi-fournisseurs, recette, production, aperçus |
| Tests | Vitest, Playwright, pytest, k6 | 2 429 (front), 1 950 (e2e), 6 763 (backend) | Unitaires, composants, parcours navigateur, API et charge |
| Documentation | Markdown | 3 934 (`docs/*.md`) | Contrat API, modèle de données, infra, sécurité, remédiation |

**Caractéristiques générales :**

- Dépôt Git unique, 663 fichiers suivis, remote `origin` vers `github.com/tawounfouet/learnhub`. Ce n'est pas un monorepo à workspaces npm : il n'existe qu'un `package.json` à la racine et un `pyproject.toml` dans `backend/`.
- Lockfiles : `package-lock.json` à la racine et `backend/uv.lock`. Le fichier `.npmrc:2` impose `legacy-peer-deps=true` ; `npm ci` est donc la commande d'installation attendue.
- Tests et qualité : CI complète sur chaque PR (`.github/workflows/ci.yml:12-190`), gates frontend (`:28-42`), backend (`:74-120`) et intégration front/API réelle (`:122-190`). Seuils de couverture frontend à `vitest.config.ts:22`.
- Déploiements détectés : démo statique Vercel/Netlify (`vercel.json:1-3`, `public/_redirects`), aperçus PR Vercel + Neon (`vercel.preview.json:1-15`, `.github/workflows/preview.yml:27-167`), recette et production sur VM avec Caddy/systemd via Ansible (`.github/workflows/deploy.yml:156-224`).
- Secrets : aucun secret en clair dans les fichiers suivis. `backend/.env.example` et les `vault.example.yml` ne contiennent que des valeurs fictives ou des espaces réservés. Le garde-fou `.github/workflows/preview.yml:73-84` masque les URL de branche Neon.

---

## 2. Architecture

```
Navigateur
  |  SPA React (mock localStorage)         SPA React (VITE_API=http)
  |  src/data/mockDb.ts                    src/data/http/client.ts (cookies + CSRF)
  +-------------------- src/data/backend.ts:9 (dispatch build-time) -------------+
                                              |
                     +------------------------+-------------------------+
                     | Vercel Preview        | Caddy / TLS             | dev Vite :8080
                     | api/index.py          | -> uvicorn 127.0.0.1:8000| proxy /api
                     | maxDuration 30s       | systemd + worker        |
                     +------------------------+-------------------------+
                                              |
                                    FastAPI app.main:app
                                    prefix /api/v1 (main.py:30,73-83)
                                              |
             +--------------------+------------+------------+---------------------+
             | PostgreSQL 16      | R2 / S3    | Stripe     | Resend / Mailpit    |
             | 22 tables         | pre-signed | webhooks   | outbox chiffrée     |
             +--------------------+------------+------------+---------------------+
```

### 2.1 SPA (racine)

Le point d'entrée `src/main.tsx:9-10` synchronise le mode d'erreurs simulées puis initialise la surveillance. Le routeur est créé en mémoire uniquement pour le build « artifact » (`src/app/App.tsx:8-9`) ; les 19 routes sont déclarées dans `src/app/routes.tsx:1-155` avec chargement paresseux des pages (`:10-18`). Deux fournisseurs de session cohabitent derrière la même interface : `DemoSessionProvider` pour le rôle simulé (`src/session/DemoSession.tsx:43-59`) et `LiveAuthProvider` pour le compte réel (`src/session/LiveSession.tsx:38-95`). Les pages n'accèdent jamais directement aux données : `src/hooks/queries.ts:20-22` est le point d'entrée unique et appelle `api` (`src/data/backend.ts:9`).

### 2.2 API FastAPI (`backend/app/`)

`create_app()` (`backend/app/main.py:41-90`) configure journaux, Sentry et tracing, désactive OpenAPI/Docs en environnement exposé (`:49-53`), installe un middleware de vérification d'origine sur les méthodes non sûres (`:60-71`), monte les 11 routeurs sous `/api/v1` (`:73-83`), puis ajoute le back-office en lecture seule si configuré (`:84-87`) et le middleware de contexte de requête en dernier (`:88-89`). Les réglages sont lus une fois via `get_settings()` (`backend/app/core/config.py:204-232`), avec des échecs explicites hors développement si secret, CAPTCHA, stockage ou Stripe sont absents (`:207-231`).

### 2.3 Infrastructure et environnements

En recette et production, Ansible génère `api.env.j2` avec `LH_FRONTEND_URL`, `LH_ALLOWED_ORIGINS`, `LH_COOKIE_SECURE=true` et les secrets du coffre (`infra/ansible/roles/app/templates/api.env.j2:4-8`) ; uvicorn écoute sur `127.0.0.1:8000` avec `--proxy-headers --forwarded-allow-ips 127.0.0.1` (`infra/ansible/roles/app/templates/systemd/learnhub-api.service.j2:15`). Les aperçus utilisent une fonction Python Vercel de 30 secondes (`vercel.preview.json:6-10`) qui importe l'application (`api/index.py:12-16`) avec `LH_ENVIRONMENT=preview`, `LH_DATABASE_POOL=null` et `LH_TASKS_MODE=inline` (`infra/terraform/stacks/preview/vercel/main.tf:47-58`). Le workflow d'aperçu crée une branche Neon par PR, applique les migrations, seed les données, déploie et commente la PR (`.github/workflows/preview.yml:57-153`).

### 2.4 Topologie de déploiement réelle

| Composant | Hébergement | Particularité |
|---|---|---|
| Démo statique | Vercel / Netlify | Build mock, `vercel.json:1-3` et `public/_redirects` renvoient tout vers `index.html` |
| Aperçus PR | Vercel + Neon | Protégés par authentification Vercel, fonction Python `api/index.py`, 30 s max |
| Recette | VM Hetzner (ou autre fournisseur) | Caddy, systemd, PostgreSQL, worker Procrastinate, R2, Resend, Stripe en mode test |
| Production | VM Hetzner (ou autre fournisseur) | Même pile, secrets annexes, déclenchement par tag `v*` avec approbation (`.github/workflows/deploy.yml:6-7`) |

---

## 3. Inventaire des endpoints / routes

Les 82 décorateurs de route sont répartis en 79 routes métier et 3 routes de supervision (`backend/app/core/health.py:41`, `:47`, `:84`). Toutes les routes sont montées sous `/api/v1` (`backend/app/main.py:30`, `:73-83`).

| Routeur | Endpoints notables | Auth vérifiée |
|---|---|---|
| `identity` (13) | `/auth/register` `:102`, `/auth/login` `:145`, `/auth/logout` `:171`, `/me` `:232`, `/me/export` `:267`, `DELETE /me` `:392` | Public pour inscription/connexion/CAPTCHA ; `CurrentAuth` ailleurs, avec CSRF sur méthodes non sûres (`deps.py:31-43`) |
| `catalog` (2) | `GET /courses` `:17`, `GET /courses/{id_or_slug}` `:45` | `OptionalAuth` : lecture publique, détails enrichis si session (`deps.py:49-58`) |
| `learning` (12) | inscription `:33`, `/me/courses` `:63`, lecture leçon `:68`, playback `:73`, quiz `:83`, completion `:90`, certificats `:112-124` | `CurrentAuth` ou `VerifiedAuth` ; `/certificates/verify/{code}` est public (`:117`) avec limite de débit |
| `community` (6) | commentaires `:20-35`, avis `:40-55` | `CurrentAuth` pour écrire, `OptionalAuth`/`VerifiedAuth` selon le cas (`:12`) |
| `notifications` (3) | liste `:16`, lu `:23`, tout lu `:28` | `CurrentAuth` sur les trois (`notifications/router.py:9`, `:18`, `:24`) |
| `instructor` (14) | cours `:29-77`, étudiants `:82`, messages `:98`, dashboard `:106`, analytics `:111`, vidéos `:120` | `InstructorAuth` = rôle formateur ou admin (`deps.py:80`) |
| `studio` (12) | leçons `:39-44`, listes `:53-88`, bulk `:82-105`, recherche `:111`, cycle de vie `:123-148` | `InstructorAuth` ; propriété vérifiée dans le service (`studio/service.py:74`, `:324`) |
| `admin` (10) | modération `:34-39`, utilisateurs `:46-69`, avis `:74-85`, audit `:92`, dashboard `:103`, rapports `:108` | `AdminAuth` = rôle admin (`deps.py:79`) |
| `media` (2) | création dépôt `:16`, finalisation `:22` | `CurrentAuth` + propriété du dépôt (`media/service.py:113`, `:148`) |
| `payments` (5) | checkout `:21`, webhook Stripe `:27`, paiement simulé `:40`, liste `:49`, remboursement `:60` | `VerifiedAuth` pour checkout, signature Stripe pour webhook (`:34-35`), `AdminAuth` pour la gestion |
| `health` (3) | `/health` `:41`, `/health/ready` `:47`, `/telemetry` `:84` | Public ; contenu limité à l'état et au DSN front public (`health.py:1-8`) |

En gras dans cette section : **aucun endpoint d'écriture métier analysé n'est dépourvu de garde**. Les vérifications de propriété sont centralisées dans `catalog/service.py:184-186` (`ensure_owner`), `instructor/service.py:90-93` (`ensure_editor`) et `media/service.py:113`, `:148`. Voir §4 pour les exceptions de durcissement et §5 pour les bugs documentaires.

---

## 4. Sécurité - vulnérabilités

### 🔴 Critiques

Aucune vulnérabilité critique confirmée par lecture. Les critères retenus sont : exploitation anonyme ou exposition de données sensibles. Les points vérifiés qui écartent ce niveau sont : authentification sur toutes les écritures métier (`deps.py:31-43`), hachage Argon2id avec empreinte factice (`backend/app/core/security.py:18-32`), jetons de session stockés sous forme de hash (`backend/app/modules/identity/models.py:82`), CSRF par jeton dérivé et en-tête `X-CSRF-Token` (`deps.py:21-22`, `:39-42`), origines vérifiées sur les méthodes non sûres (`backend/app/main.py:60-66`), limites de débit atomiques (`backend/app/core/rate_limit.py:29-63`) et refus de démarrage en environnement exposé si les secrets obligatoires manquent (`backend/app/core/config.py:207-231`).

### 🟠 Élevées

Aucune vulnérabilité élevée confirmée. En particulier :

- Aucun secret en clair dans les fichiers suivis. Les fichiers `.env.artifact:1`, `backend/.env.example:1-43` et `infra/ansible/inventories/*/vault.example.yml` ne contiennent que des valeurs de configuration ou des espaces réservés.
- Le back-office n'est pas exposé en aperçu (`backend/app/core/config.py:123-129`) et exige une session admin active avec autorisation lecture seule (`backend/app/backoffice/auth.py:60-72`, `:83-87`).
- Les réponses d'erreur ne renvoient ni mot de passe ni hash : les schémas de sortie sont explicites (`identity/schemas.py`, utilisés par `identity/router.py:23-26`).

### 🟡 Moyennes

1. **Pas de liste des sessions ni de déconnexion à distance.** Le document de sécurité le signale lui-même (`docs/SECURITY.md:89`) : la révocation existe côté serveur (`identity/router.py:171-174`), mais l'utilisateur ne peut pas voir ou révoquer ses autres appareils. Un vol de cookie reste valable jusqu'à la déconnexion, la suspension ou l'expiration maximale de 30 jours (`backend/app/core/config.py:62-64`). Impact : durcissement de compte incomplet, pas une exploitation anonyme.

2. **Page de paiement simulée publique.** `GET /api/v1/dev/checkout/{session_id}` (`payments/router.py:40-46`) valide un achat sans session dès lors que la passerelle est simulée (`:43-44`). Le garde-fou est le caractère non devinable de l'identifiant et le fait que le mode simulé soit limité au développement et aux tests (`backend/app/core/config.py:147-152`). Impact : acceptable en local, mais la route reste montée en production ; elle y répond 404 (`:44`) et doit rester couverte par un test.

3. **Dépendance binaire volumineuse suivie par Git.** Un wheel Linux x86_64 de 30 Mo est commité à la racine (`k6-1.1.0-py3-none-manylinux_2_5_x86_64.manylinux1_x86_64.manylinux_2_17_x86_64.manylinux2014_x86_64.whl`, ajouté dans le commit `50742ec`) alors que les scripts de charge utilisent k6 en JavaScript (`loadtest/k6/learnhub.js:8-10`). Impact : volume inutile dans l'historique et surface d'audit supplémentaire, sans secret recopié.

4. **Désalignement documentaire sur l'authentification.** `README.md:120` affirme qu'il n'y a « pas d'authentification ni de contrôle d'accès réel », ce qui est vrai du mode démo (`src/session/DemoSession.tsx:43-59`) mais faux du mode API, où session, rôles et vérification d'e-mail sont réels (`identity/router.py:102-168`, `deps.py:61-80`). Impact : un lecteur peut sous-estimer la posture de sécurité du mode branché sur l'API.

---

## 5. Bugs confirmés (reproductibles par lecture du code)

| # | Fichier:ligne | Bug |
|---|---|---|
| B1 | `README.md:22` vs `package.json:100-102` | Le README demande Node.js 20 ou plus récent alors que `engines.node` impose `>=22.22.0` : un développeur suivant le README sur Node 20 utilise une version non supportée par le projet et par Vite 8. |
| B2 | `README.md:48-49` vs `src/data/http/index.ts:1252-1314`, `:1462`, `backend/app/modules/learning/router.py:33-131` | Le README affirme que l'API ne propose pas encore inscription aux cours, progression ni tableaux de bord. Les 61 fonctions de la couche de démo sont toutes branchées sur HTTP et les routes correspondantes existent : un opérateur croit à tort ces parcours indisponibles en mode réel. |
| B3 | `README.md:105-106` | Le README annonce 63 tests unitaires et 86 tests Playwright, alors que les fichiers `src/**/*.test.ts(x)` contiennent 132 appels `it(`/`test(` et les specs `e2e/`, `e2e-live/` 54 appels `test(` : les chiffres affichés ne correspondent pas à l'état du dépôt. |
| B4 | `backend/app/modules/learning/models.py:101` vs `backend/app/modules/learning/certificates.py:35-38`, `docs/DATA_MODEL.md:347` | Le commentaire du champ `Certificate.code` décrit le format `LH-AAAA-NNNNN` sans suffixe, alors que le générateur produit `LH-AAAA-NNNNN-XXXXXX` avec un suffixe aléatoire de six caractères : une reprise de ce commentaire casserait la vérification des certificats émis depuis l'ajout du suffixe. |
| B5 | `README.md:112-116` vs `.github/workflows/deploy.yml:156-224`, `vercel.preview.json:1-15` | Le chapitre « Déploiement » présente le site statique Vercel/Netlify comme cible de production, alors que les déploiements de recette et production passent par Ansible sur VM et que Vercel ne sert que les aperçus : la topologie réelle est fausse pour un lecteur du README. |
| B6 | `README.md:120` vs `backend/app/modules/identity/router.py:102-168`, `backend/app/modules/identity/deps.py:31-80` | Le chapitre « Limites connues » présente l'absence d'authentification comme une propriété globale du projet ; en mode `VITE_API=http`, l'authentification, les rôles et la vérification d'e-mail sont effectivement appliqués par l'API : la limite n'est valable que pour la démo locale. |

---

## 6. Dette technique & risques environnementaux

### 6.1 Code

- **Double implémentation de la couche de données.** `src/data/api.ts` (2 264 lignes) et `src/data/http/index.ts` (1 465 lignes) exposent les mêmes 61 signatures. Le choix est défendable pour une démo sans serveur, mais il double la surface de maintenance ; le fichier `src/api/schema.d.ts` généré pèse lui-même 5 977 lignes.
- **Composants très volumineux.** `src/pages/instructor/CourseEditor.tsx` (1 381 lignes) et `src/pages/studio/editor/LessonContentEditor.tsx` (815 lignes) concentrent l'édition de cours et l'éditeur Tiptap.
- **Invalidation grossière du cache.** `src/hooks/queries.ts:20-22` invalide toutes les requêtes après chaque mutation. C'est simple et sûr, mais cela provoque des rechargements inutiles sur les écrans non concernés.
- **Globs Tailwind inactifs.** `tailwind.config.ts:7-12` surveille `./pages`, `./components` et `./app` à la racine ; l'arborescence réelle est sous `src/` (`:12`). Les trois premiers motifs ne correspondent à aucun dossier du dépôt.
- **Artefact binaire dans l'historique.** Le wheel k6 de 30 Mo décrit en §4 est le plus gros fichier suivi, devant `backend/uv.lock` (636 Ko) et `package-lock.json` (345 Ko).

### 6.2 Obsolescence

- La contradiction Node 20/README et `engines.node >=22.22.0` (B1) est le seul décalage de version confirmé entre documentation et manifeste.
- Le backend exige Python >= 3.12 (`backend/pyproject.toml:5`) ; la CI prépare l'environnement avec `astral-sh/setup-uv@v7` puis `uv sync --frozen` (`.github/workflows/ci.yml:95-98`), qui lit `requires-python` et `backend/.python-version` (3.12).
- React 19.3, React Router 8.5 et Vite 8.4 sont des versions majeures récentes (`package.json:58`, `:62`, `:97`) ; aucune dépendance EOL n'a été identifiée dans les manifests lus.

### 6.3 Configuration bloquante

- **Environnement et secrets.** `LH_ENV_FILE` permet de désactiver la lecture du `.env` (`backend/app/core/config.py:24-26`), ce que font les tests backend et le workflow d'aperçu (`.github/workflows/preview.yml:94`). Les noms de variables sont documentés dans `backend/.env.example:1-43` et `infra/ansible/roles/app/templates/api.env.j2:4-8`.
- **URLs et origines.** Les valeurs par défaut `http://localhost:8080` et `http://localhost:4173` (`backend/app/core/config.py:53-56`) sont remplacées dans chaque environnement exposé ; en aperçu, les origines Vercel sont ajoutées dynamiquement à partir de `VERCEL_URL` et `VERCEL_BRANCH_URL` (`:189-201`).
- **Build de release contraint.** `scripts/check-release-build.mjs:2-4` refuse tout build sans `VITE_API=http` ; la CI vérifie à la fois le refus en mode mock et la réussite en mode HTTP (`.github/workflows/ci.yml:35-42`).
- **Contrat généré.** `npm run api:generate` (`package.json:20`) écrit `src/api/openapi.json` et `src/api/schema.d.ts` ; toute dérive fait échouer la CI (`.github/workflows/ci.yml:108-111`).
- **Vérification locale incomplète.** Le `node_modules` présent dans l'environnement d'audit ne contient pas plusieurs dépendances déclarées (`@tiptap/react`, `@dnd-kit/core`, `@sentry/react`, `@friendlycaptcha/sdk`), donc `npm run typecheck` échoue localement sur des modules manquants. La commande ci n'est pas un défaut du dépôt ; elle doit être rejouée après `npm ci`.

---

## 7. Points forts

- **Séparation des responsabilités nette.** Données dérivées dans `src/domain/selectors.ts`, libellés dans `src/domain/labels.ts`, formats français dans `src/lib/format.ts`, accès aux données uniquement via `src/hooks/queries.ts` puis `src/data/backend.ts`.
- **Sécurité backend structurée.** Auth par cookie `HttpOnly`/`SameSite=lax` (`identity/router.py:55-66`), CSRF, limiter atomique partagé PostgreSQL (`core/rate_limit.py:29-63`), outbox chiffrée (`notifications/models.py:56-81`), garde-fous de démarrage (`core/config.py:207-231`).
- **Qualité de modélisation PostgreSQL.** Contraintes `CHECK`, clés étrangères `RESTRICT`/`CASCADE`, index partiels, séquence pour les numéros de certificat et contrainte composite module/cours (`catalog/models.py:97-248`, `learning/models.py:34-110`).
- **CI/CD exigeante.** Audit npm et pip-audit/Trivy (`.github/workflows/ci.yml:23-27`, `:104-120`), migrations et dérive OpenAPI vérifiées (`:102-111`), intégration front/API avec Mailpit et s3rver (`:122-190`), déploiement refusé si commit absent de `main` ou CI non verte (`.github/workflows/deploy.yml:73-93`).
- **Prévisibilité des aperçus.** Une branche Neon par PR, emails redirigés, déploiement protégé et nettoyage des ressources à la fermeture (`.github/workflows/preview.yml:3-11`, `:169-199`).
- **Accessibilité et CSP testées.** axe-core en clair et en sombre via E2E, garde CSP automatique (`e2e/csp-guard.ts:8-19`) et politique unique dans `security/csp.json:1-18`.

---

## 8. Recommandations priorisées

1. **P0 -** Corriger les six écarts documentaires B1 à B6 : prérequis Node, disponibilité réelle de l'API, chiffres de tests, format des certificats, topologie de déploiement et périmètre de l'authentification.
2. **P1 -** Retirer le wheel k6 de 30 Mo de l'historique Git et documenter l'installation de k6 hors dépôt ; conserver le script JavaScript (`loadtest/k6/learnhub.js`).
3. **P2 -** Combler le durcissement manquant des sessions : liste des sessions et révocation par appareil, en s'appuyant sur `UserSession` (`identity/models.py:77-89`).
4. **P3 -** Réduire la duplication mock/HTTP en générant au moins les types et les tests de parité à partir d'une seule liste de fonctions ; nettoyer les globs Tailwind inactifs.
5. **P4 -** Ajouter un contrôle CI de cohérence README/manifestes pour éviter la réapparition de B1, B3, B5 et B6.

Le plan détaillé, les correctifs et les critères d'acceptation sont dans [`RECOMMANDATIONS.md`](./RECOMMANDATIONS.md).

---

*Méthodologie : lecture intégrale des points d'entrée, de la configuration exécutable et des routeurs ; analyse des flux critiques authentification, inscription/paiement, upload et déploiement ; vérification croisée manifests, manifests CI, `.gitignore` et documentation. Chaque bug listé au §5 est justifié par une ligne de code précise. Aucun secret n'a été recopié.*
