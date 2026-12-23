# INDEX - Documentation du projet

Point d'entrée de la documentation. Les statuts courants ne sont pas portes par les analyses racine:
la source normative est [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md)
et le plan actif est [`docs/governance/HYBRID_REMEDIATION_PLAN.md`](docs/governance/HYBRID_REMEDIATION_PLAN.md).

---

## 1. Les documents

| Document | Rôle | Contenu en une ligne | À lire quand… |
|---|---|---|---|
| [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md) | Normatif | Statut unique des constats, actions et gates | On veut connaitre l'etat courant |
| [`docs/governance/HYBRID_REMEDIATION_PLAN.md`](docs/governance/HYBRID_REMEDIATION_PLAN.md) | Plan actif | Gates, lots et definition of done | On planifie ou qualifie une release |
| [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md) | Analyse datee | Architecture et constats sur les baselines du 19 decembre 2026 | On consulte la photographie initiale |
| [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md) | Analyse datee | Jugement et priorisation sur les baselines initiales | On consulte l'argumentation initiale |
| [`RECOMMANDATIONS.md`](./RECOMMANDATIONS.md) | Plan historique | Anciennes phases et snippets, non normatifs | On recherche l'historique des recommandations |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Référence | Système tel qu'il est, flux, modèle de données, conventions, pièges | On modifie une couche et on veut comprendre ce qui l'entoure |
| [`INDEX.md`](./INDEX.md) | Navigation | Ce sommaire, la carte du code et les repères chiffrés | On cherche par tâche plutôt que par document |
| [`README.md`](./README.md) | Produit | Présentation, démarrage, qualité, déploiement et limites de la démo | On prend en main le projet pour la première fois |
| [`AGENTS.md`](./AGENTS.md) | Instructions | Règles pour les agents : setup non évident, commandes de vérification, invariants | Un agent ou un contributeur travaille dans le dépôt |

**Ordre de lecture suggéré** : `README.md`, `INDEX.md`, registre normatif, plan actif,
`ARCHITECTURE.md`, puis les analyses datees. Lire `AGENTS.md` avant toute modification de code.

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
| Commencer à corriger | [Plan actif](docs/governance/HYBRID_REMEDIATION_PLAN.md) et [registre normatif](docs/governance/HYBRID_STATUS_REGISTER.md) |
| Écrire les tests de non-régression | [Plan actif](docs/governance/HYBRID_REMEDIATION_PLAN.md) puis documentation de l'action concernee |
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
- Les compteurs de tests distinguent declarations, collecte et succes dans [`README.md`](README.md#qualité) et sont controles par `npm run docs:check`.
- Qualité et CI : Prettier, ESLint, TypeScript strict, `npm audit` et `pip-audit`/Trivy, contrat OpenAPI contrôlé, intégration front/API live.

---

*Dernière mise à jour : 19 décembre 2026 - documents générés lors d'un audit complet de la codebase.*
