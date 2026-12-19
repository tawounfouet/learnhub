# INDEX - Documentation du projet

Point d'entrée de toute la documentation. Ce dépôt contient **7 documents Markdown** à la racine : cette page sert de sommaire et de guide de navigation.

---

## 1. Les documents

| Document | Rôle | Contenu en une ligne | À lire quand… |
|---|---|---|---|
| [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md) | Faits | Architecture, endpoints, vulnérabilités 🔴🟠🟡 et bugs `B1` à `B6`, avec `fichier:ligne` | On veut savoir ce qui est réellement dans le dépôt et où ça se trouve |
| [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md) | Jugement | Verdict /10 par dimension, thèse de la documentation non testée, réparer ou réécrire | On doit décider où investir et pourquoi tel choix est discutable |
| [`RECOMMANDATIONS.md`](./RECOMMANDATIONS.md) | Action | Phases 0 à 5, correctifs prêts à l'emploi, critères d'acceptation | On passe aux corrections et on veut le plan exécutable |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Référence | Système tel qu'il est, flux, modèle de données, conventions, pièges | On modifie une couche et on veut comprendre ce qui l'entoure |
| [`INDEX.md`](./INDEX.md) | Navigation | Ce sommaire, la carte du code et les repères chiffrés | On cherche par tâche plutôt que par document |
| [`README.md`](./README.md) | Produit | Présentation, démarrage, qualité, déploiement et limites de la démo | On prend en main le projet pour la première fois |
| [`AGENTS.md`](./AGENTS.md) | Instructions | Règles pour les agents : setup non évident, commandes de vérification, invariants | Un agent ou un contributeur travaille dans le dépôt |

**Ordre de lecture suggéré** : `README.md` puis `INDEX.md`, `CODEBASE_ANALYSIS.md`, `ANALYSE_CRITIQUE.md`, `ARCHITECTURE.md`, `RECOMMANDATIONS.md`, et `AGENTS.md` avant toute modification de code.

---

## 2. Navigation par tâche

| Je veux… | Aller à |
|---|---|
| Lancer la démo locale | [`README.md` - Démarrage](./README.md#démarrage) et [`CODEBASE_ANALYSIS.md` §6.3](./CODEBASE_ANALYSIS.md#63-configuration-bloquante) |
| Brancher le front sur l'API réelle | [`ARCHITECTURE.md` §4.2](./ARCHITECTURE.md#42-état-et-accès-aux-données) et [`ARCHITECTURE.md` §5](./ARCHITECTURE.md#5-conventions-transverses-à-connaître) |
| Configurer les variables d'environnement | [`ARCHITECTURE.md` §5](./ARCHITECTURE.md#5-conventions-transverses-à-connaître) et [`CODEBASE_ANALYSIS.md` §6.3](./CODEBASE_ANALYSIS.md#63-configuration-bloquante) |
| Comprendre un flux métier (connexion, achat, upload) | [`ARCHITECTURE.md` §2.3](./ARCHITECTURE.md#23-flux-métier-clés) |
| Comprendre le modèle de données | [`ARCHITECTURE.md` §3](./ARCHITECTURE.md#3-modèle-de-données) |
| Retrouver un bug confirmé et sa ligne | [`CODEBASE_ANALYSIS.md` §5](./CODEBASE_ANALYSIS.md#5-bugs-confirmés-reproductibles-par-lecture-du-code) |
| Connaître les failles et le niveau de risque | [`CODEBASE_ANALYSIS.md` §4](./CODEBASE_ANALYSIS.md#4-sécurité---vulnérabilités) et [`ANALYSE_CRITIQUE.md` §4](./ANALYSE_CRITIQUE.md#4-critique-sécurité-au-delà-de-la-liste-des-failles) |
| Commencer à corriger | [`RECOMMANDATIONS.md` - Phase 2](./RECOMMANDATIONS.md#phase-2---bugs-fonctionnels-2-jours) puis [Phase 1](./RECOMMANDATIONS.md#phase-1---sécurité-bloquante) |
| Écrire les tests de non-régression | [`RECOMMANDATIONS.md` - Filet de sécurité](./RECOMMANDATIONS.md#filet-de-sécurité-suite-de-tests-minimale-à-faire-en-premier-de-la-phase-1) |
| Moderniser sans casser les parcours | [`RECOMMANDATIONS.md` - Phase 5](./RECOMMANDATIONS.md#phase-5---modernisation-opportun-après-stabilisation) |
| Déployer en recette ou en production | [`ARCHITECTURE.md` §1](./ARCHITECTURE.md#1-vue-système) et [`CODEBASE_ANALYSIS.md` §2.4](./CODEBASE_ANALYSIS.md#24-topologie-de-déploiement-réelle) |

---

## 3. Carte rapide du code source

| Package | Point d'entrée | Cœur du système |
|---|---|---|
| SPA Vite/React | `src/main.tsx:9-10`, `src/app/App.tsx:8-9` | `src/app/routes.tsx:101-151`, `src/hooks/queries.ts:20`, `src/data/backend.ts:9` |
| API FastAPI | `backend/app/main.py:41-90` | `backend/app/modules/*/service.py`, `backend/app/core/config.py:204-232` |
| Contrat front/API | `npm run api:generate` (`package.json:20`) | `src/api/openapi.json`, `src/api/schema.d.ts` |
| Infrastructure | `infra/Makefile:15-20` | `infra/terraform/stacks/`, `infra/ansible/roles/app/templates/` |
| Aperçus Vercel | `api/index.py:12-16` | `vercel.preview.json:6-15`, `.github/workflows/preview.yml:3-11` |
| CI/CD | `.github/workflows/ci.yml:1` | `.github/workflows/deploy.yml:156-224` |

Fichiers à connaître absolument avant toute modification :

- `src/data/backend.ts:9` : unique point de dispatch entre la maquette et l'API ; toute nouvelle fonction de données doit y être branchée via les deux couches.
- `src/lib/runtime.ts:6` : le mode est choisi au build par `VITE_API`, pas au moment de l'exécution.
- `backend/app/core/config.py:24-26` : `LH_ENV_FILE=""` désactive la lecture du `.env`, ce que font les tests et l'aperçu.
- `backend/app/main.py:60-71` : middleware d'origine et en-têtes de réponse ; les webhooks sans en-tête `Origin` sont volontairement exclus.
- `scripts/check-release-build.mjs:2-4` : tout build de release sans `VITE_API=http` échoue, y compris en CI.
- `.npmrc:2` : `legacy-peer-deps=true` est requis par npm 10.9 face aux paires optionnelles de Vitest ; utiliser `npm ci`.

---

## 4. Repères chiffrés

- **3 sous-systèmes** : SPA Vite/React 19 (racine), API FastAPI/PostgreSQL 16 (`backend/`), infra OpenTofu et Ansible (`infra/`).
- **663 fichiers suivis** par Git ; lignes applicatives mesurées : 33 231 dans `src/` (`.ts`/`.tsx`), 13 395 dans `backend/app/` (`.py`), 7 383 dans `infra/` (`.tf` et `.yml`).
- **50 pages React**, **82 décorateurs de route** FastAPI, **22 tables** PostgreSQL, **18 migrations** Alembic.
- **61 fonctions** de données partagées entre la maquette et l'API (`src/data/api.ts`, `src/data/http/index.ts:1252-1314`).
- **6 bugs confirmés** (`B1` à `B6`) ; **0 vulnérabilité 🔴**, **0 🟠**, **4 🟡** documentées dans `CODEBASE_ANALYSIS.md` §4.
- **132 appels de test** Vitest, **54 tests** Playwright (10 specs), **226 tests** pytest dans 32 fichiers ; couverture front seuils 80 % lignes/fonctions/instructions et 70 % branches (`vitest.config.ts:22`).
- Qualité et CI : Prettier, ESLint, TypeScript strict, `npm audit` et `pip-audit`/Trivy, contrat OpenAPI contrôlé, intégration front/API live.

---

*Dernière mise à jour : 19 décembre 2026 - documents générés lors d'un audit complet de la codebase.*
