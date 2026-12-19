# LearnHub - démo LMS

Démonstration cliquable d'une plateforme de formation en ligne (LMS), en français, avec trois parcours complets : **apprenant**, **formateur** et **administrateur**.

La démo fonctionne **sans back-end** : les données sont fictives, générées au premier lancement et enregistrées dans le navigateur (`localStorage`). Chaque action (inscription, progression, création de cours, modération…) est réellement simulée et se répercute sur tous les écrans.

> Mode démonstration : aucune donnée n'est envoyée à un serveur. Les paramètres permettent de réinitialiser la démo à tout moment.

## Fonctionnalités

| Parcours | Ce que l'on peut faire |
| --- | --- |
| Apprenant | Catalogue avec recherche, filtres et tri dans l'URL · inscription (paiement simulé pour les cours payants) · lecteur de leçons : vidéo sous-titrée, lecture, quiz noté, exercice · progression, série de jours, certificats imprimables · discussion par leçon · profil avec photo |
| Formateur | Tableau de bord · création et édition de cours (validation, modules et leçons réordonnables, image de couverture) · soumission à la modération · duplication et archivage · liste des apprenants (tri, filtres, export CSV, message) · statistiques par période |
| Administrateur | Indicateurs de la plateforme · gestion des utilisateurs (création, rôle, suspension) · modération (publier, refuser avec motif, dépublier) · rapports exportables en CSV |
| Tous | Interface responsive (360 à 1440 px et plus) · thème clair, sombre ou système · recherche rapide `Ctrl + K` · notifications · accessibilité WCAG 2.2 AA vérifiée automatiquement |

Le sélecteur **« Démo : changer de vue »** (barre latérale ou menu du compte) permet de passer d'un rôle à l'autre. Chaque rôle correspond à un compte fictif : Marie Dupont (apprenante), Jean Martin (formateur), Camille Laurent (administratrice).

## Démarrage

Prérequis : Node.js 22.22.0 ou plus récent (`engines.node` dans `package.json:101`).

```sh
npm ci          # installe les dépendances (voir .npmrc)
npm run dev     # http://localhost:8080
```

Pour exposer le serveur de développement au réseau local : `VITE_HOST=0.0.0.0 npm run dev`.

### Avec l'API réelle

Le même front peut aussi fonctionner avec le backend (`backend/`, FastAPI et PostgreSQL) : comptes,
connexion, inscription avec vérification d'e-mail, catalogue en base. La variable `VITE_API` choisit
la source des données : `mock` (défaut, la démo locale) ou `http` (l'API).

```sh
docker compose up   # API sur :8000, PostgreSQL, Mailpit sur :8025 (e-mails envoyés)
npm run dev:api     # front sur http://localhost:8080, /api relayé vers l'API
```

Sans Docker, avec PostgreSQL 16 et Mailpit installés sur le poste : `make db-native` une fois, puis
`make dev` (API, front et Mailpit ensemble). Détails : [`backend/README.md`](backend/README.md),
section « Local natif ».

Les comptes de démonstration (Marie, Jean, Camille et les autres formateurs) sont créés au démarrage
de l'API, avec le mot de passe défini par `LH_SEED_PASSWORD` (sinon affiché dans les journaux de
l'API). Les 61 fonctions de la couche de démonstration sont branchées sur l'API : inscription,
progression, tableaux de bord, paiement et studio y sont disponibles. En mode réel, « Bientôt
disponible » ne doit plus apparaître ; la suite `npm run test:e2e:live` le vérifie.

Après une modification de l'API, `npm run api:generate` régénère son contrat (`src/api/openapi.json`)
et les types TypeScript du client (`src/api/schema.d.ts`). La CI exécute cette commande canonique et
refuse toute dérive de l'un ou l'autre fichier généré.

Ajouter `?simulateErrors=1` à l'URL (ou activer l'option dans **Paramètres → Données de démonstration**) fait échouer une requête sur deux, pour vérifier les écrans d'erreur.

## Scripts

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement |
| `npm run build` | Build de production dans `dist/` |
| `npm run preview` | Sert le build de production (port 4173) |
| `npm run lint` | ESLint (TypeScript, hooks React, accessibilité `jsx-a11y`) |
| `npm run typecheck` | TypeScript en mode strict |
| `npm run format` / `format:check` | Prettier |
| `npm run docs:check` | Cohérence des versions, compteurs et autorités documentaires |
| `npm test` | Tests unitaires et de composants (Vitest) |
| `npm run test:coverage` | Idem avec couverture agrégée, plus seuil bloquant de 70 % lignes et 65 % branches sur le client HTTP réel |
| `npm run test:e2e` | Tests Playwright : parcours, routes à 5 largeurs, audit axe en thème clair et sombre |
| `npm run dev:api` / `build:api` | Front branché sur l'API réelle (`VITE_API=http`) |
| `npm run test:e2e:live` | Parcours réels contre l'API (connexion, inscription et e-mail, catalogue, profil) ; API et Mailpit démarrés |
| `npm run api:generate` | Régénère le contrat OpenAPI et les types du client à partir du backend |

Pour les tests de bout en bout, installer d'abord le navigateur : `npx playwright install chromium` (ou indiquer un Chrome existant avec `PW_CHROMIUM_PATH`). Les tests s'exécutent sur le build : lancer `npm run build` avant.

## Architecture

```
src/
  app/            Fournisseurs (React Query, thème, session), routes chargées à la demande
  session/        Session de démonstration : rôle courant et compte fictif associé
  domain/         Types métier, libellés, calculs dérivés purs (progression, statistiques…)
  data/
    seed/         Jeu de données initial, déterministe, daté par rapport au jour courant
    mockDb.ts     Base simulée : latence, persistance localStorage, erreurs simulées
    api.ts        Couche de services : seule porte d'accès aux données
  hooks/          Hooks React Query (lecture et mutations) et utilitaires
  components/
    ui/           Composants shadcn/ui
    common/       Composants partagés (cartes, badges, états vides et d'erreur, graphiques accessibles…)
    layout/       Coquille : barre latérale, bandeau, menus, palette de recherche
  pages/          Écrans, regroupés par parcours (learner, instructor, admin, lesson)
e2e/              Tests Playwright
```

Principes :

- **Une seule source de vérité.** Les pages ne lisent jamais de données en dur : elles passent par les hooks de `hooks/queries.ts`, qui appellent `data/api.ts`. Remplacer la base simulée par une vraie API ne touche pas l'interface.
- **Valeurs dérivées, jamais stockées.** Progression, durée d'un cours, nombre d'apprenants, revenus et statistiques sont calculés dans `domain/selectors.ts`, ce qui garantit des chiffres identiques sur tous les écrans.
- **Libellés et formats centralisés.** `domain/labels.ts` pour les valeurs métier, `lib/format.ts` pour les nombres, prix, durées et dates (`Intl`, `fr-FR`).
- **Aucun contrôle inerte.** Tout bouton visible a un effet ; une fonctionnalité non simulable est désactivée avec une explication.

## Qualité

- TypeScript strict, ESLint (dont `jsx-a11y`) et Prettier sans erreur.
Les compteurs distinguent les déclarations dans les sources, les cas collectés par le runner et les
cas effectivement réussis. Les deux dernières colonnes proviennent de la CI
[`main@c0477ea`](https://github.com/tawounfouet/learnhub/actions/runs/50538367583).

| Suite | Déclarations source | Cas collectés | Cas réussis |
|---|---:|---:|---:|
| Vitest | 141 | 147 | 147 |
| Playwright demo | 29 | 128 | 128 |
| Playwright API reelle | 24 | 24 | 24 |
| pytest backend | 233 | 253 | 253 |

Vitest applique des seuils agrégés de 80 % en lignes, fonctions et instructions, 70 % en branches,
plus 70 % lignes et 65 % branches sur `src/data/http/index.ts`. Les 29 déclarations Playwright de
la démo produisent 128 cas après expansion des routes, thèmes et projets desktop/mobile.
- `npm audit --omit=dev` : 0 vulnérabilité ; `pip-audit` et Trivy également en CI.
- Chargement initial d'environ 130 ko de JavaScript compressé ; les pages, les graphiques et la palette de recherche sont chargés à la demande.

L'intégration continue (`.github/workflows/ci.yml`) exécute l'ensemble à chaque pull request.

## Déploiement

Trois cibles distinctes :

| Cible | Contenu | Configuration |
|---|---|---|
| Démonstration statique | Build mock, site statique dans `dist/` | `public/_redirects` (Netlify) et `vercel.json:1-3` (Vercel) renvoient toutes les URL vers `index.html` |
| Aperçus de pull request | Front branché sur une branche Neon dédiée, API servie par une fonction Python Vercel | `.github/workflows/preview.yml:3-11`, `vercel.preview.json:1-15`, `api/index.py:12-16` ; PR de forks exclues |
| Recette et production | VM avec Caddy, API systemd, PostgreSQL, worker, R2, Resend et Stripe | `.github/workflows/deploy.yml:156-224` ; recette après variable `STAGING_PROVISIONED=true`, production par tag `v*` avec approbation |

La release exige `VITE_API=http` (`scripts/check-release-build.mjs:2-4`) : un build mock ne peut pas être déployé en recette ou en production. Une recette non provisionnée fait échouer le workflow au lieu de produire un faux succès. Après déploiement, le workflow contrôle la santé, le SHA du front dans `version.json`, le SHA de l'API dans `/api/v1/telemetry` et publie le digest de l'image. Après une modification de l'API, lancer `npm run api:generate` ; la CI refuse toute dérive du contrat ou des types générés.

Le projet reste compatible avec Lovable : le plugin `lovable-tagger` n'est actif qu'en développement et `VITE_ROUTER=memory` réserve le routage en mémoire au build « artifact ».

## Limites connues

- En mode démonstration, la séparation des rôles est simulée dans le navigateur (`src/session/DemoSession.tsx:43-59`) : aucune donnée n'est envoyée à un serveur. En mode `VITE_API=http`, l'authentification, les rôles et la vérification d'e-mail sont appliqués par l'API (`backend/app/modules/identity/deps.py:31-80`).
- Une seule vidéo de démonstration est utilisée pour toutes les leçons vidéo.
- Les données de la démo ne sont pas partagées entre navigateurs ou appareils (`localStorage`).
- Sécurité : aucun secret en clair dans le dépôt, aucune vulnérabilité critique ou élevée confirmée ; restent à traiter le second facteur pour les administrateurs, la liste des sessions, le préfixe `__Host-`, le changement de mot de passe connecté et le `preload` HSTS (`docs/SECURITY.md:15-22`).

Le plan actif est [`docs/governance/HYBRID_REMEDIATION_PLAN.md`](docs/governance/HYBRID_REMEDIATION_PLAN.md)
et son registre normatif est [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md).
Les analyses historiques restent accessibles depuis [`INDEX.md`](INDEX.md).


## Chaîne de livraison reproductible

Les actions GitHub sont référencées par SHA, les runtimes et outils CI par version exacte, et les images critiques par digest. Le contrôle `python3 scripts/check_supply_chain_pins.py` bloque toute réintroduction d'une référence mobile.

Les releases produisent quatre preuves liées entre elles:

- les archives `front.tar.gz` et `backend.tar.gz`;
- un SBOM SPDX JSON généré par Syft;
- un fichier `checksums.sha256`;
- des attestations de provenance signées publiées dans GitHub, ainsi qu'une attestation OCI pour l'image API.

Les sommes sont vérifiées avant tout déploiement. Les stacks OpenTofu exécutables versionnent leur `.terraform.lock.hcl` multi-plateformes et la CI les ouvre en mode `readonly`.
