# Recommandations - LearnHub

> **PLAN HISTORIQUE - NON NORMATIF**
>
> Ce plan correspond a l'analyse initiale du 19 decembre 2026. Le plan actif est
> [`docs/governance/HYBRID_REMEDIATION_PLAN.md`](docs/governance/HYBRID_REMEDIATION_PLAN.md) et
> les statuts normatifs sont exclusivement dans
> [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md).
> Les snippets ci-dessous doivent etre relus contre la baseline courante avant reutilisation.

> Document d'**action** : traduit les constats de [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md) et le verdict de [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md) en plan de remédiation concret, ordonné par priorité, avec correctifs prêts à l'emploi et critères de validation.

**Lecture rapide :** Phase 0 = aujourd'hui · Phase 1 = sécurité (bloquant) · Phase 2 = bugs cassant des features · Phase 3 = intégrité des données · Phase 4 = robustesse · Phase 5 = modernisation.

---

## Phase 0 - Urgence immédiate (< 1 jour)

| # | Action | Détail |
|---|---|---|
| 1 | Confirmer qu'aucune rotation de secret n'est nécessaire | Aucun secret en clair dans les fichiers suivis : `backend/.env.example:1-43` et `infra/ansible/inventories/*/vault.example.yml` ne contiennent que des espaces réservés, et le workflow masque les URL de branche Neon (`.github/workflows/preview.yml:73-84`). Ne pas purger l'historique Git : il n'y a rien à y retirer. |
| 2 | Vérifier le garde-fou de build avant toute correction | `scripts/check-release-build.mjs:2-4` refuse tout build sans `VITE_API=http` et la CI teste ce refus (`.github/workflows/ci.yml:35-42`). Si une correction touche au build, rejouer ces deux points en premier. |
| 3 | Diffusion documentaire avant la prochaine recette | La topologie et le périmètre d'authentification décrits dans le README étaient faux (`:112-120`) ; la version corrigée est maintenant dans le README, avec les références de code. Les correctifs B2 et B6 relèvent de la phase 2 et ne bloquent pas le déploiement. |

---

## Phase 1 - Sécurité (bloquante)

### 1.1 Correctif structurant : liste et révocation des sessions

Le modèle `UserSession` existe déjà, avec `token_hash`, `ip`, `user_agent`, `expires_at` et `revoked_at` (`backend/app/modules/identity/models.py:77-89`), mais aucun endpoint ne permet à l'utilisateur de voir ou révoquer ses autres appareils (`docs/SECURITY.md:89`). Le schéma `SessionOut` existe aussi (`identity/schemas.py:122-127`) : il suffit d'y ajouter l'identifiant et d'exposer deux routes.

```python
# backend/app/modules/identity/schemas.py :122
class SessionOut(CamelModel):
    id: uuid.UUID                 # ajout
    created_at: datetime
    last_seen_at: datetime
    ip: str | None
    user_agent: str | None
    current: bool

# backend/app/modules/identity/router.py (imports existants : :6 func/select, :21 UserSession, :40 SessionOut)
# Ajouter `update` à l'import sqlalchemy de la ligne 6.

@router.get("/me/sessions", response_model=list[SessionOut])
async def list_my_sessions(auth: CurrentAuth, db: DbSession) -> list[SessionOut]:
    rows = await db.scalars(
        select(UserSession)
        .where(UserSession.user_id == auth.user.id, UserSession.revoked_at.is_(None))
        .order_by(UserSession.last_seen_at.desc())
    )
    return [
        SessionOut(
            id=s.id,
            created_at=s.created_at,
            last_seen_at=s.last_seen_at,
            ip=s.ip,
            user_agent=s.user_agent,
            current=s.id == auth.session.id,
        )
        for s in rows
    ]


@router.delete("/me/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_my_session(session_id: uuid.UUID, auth: CurrentAuth, db: DbSession) -> None:
    result = await db.execute(
        update(UserSession)
        .where(
            UserSession.id == session_id,
            UserSession.user_id == auth.user.id,
            UserSession.revoked_at.is_(None),
        )
        .values(revoked_at=func.now())
    )
    if result.rowcount == 0:
        raise ApiError("not_found", 404, "Session introuvable.")
```

La révocation est déjà appliquée à chaque requête par `resolve_session` (`deps.py:31-43`) : aucune modification du middleware n'est nécessaire. La condition `UserSession.user_id == auth.user.id` est le contrôle de propriété : elle empêche un utilisateur de révoquer la session d'un autre compte.

### 1.2 Tableau de durcissement

| Endpoint / surface | État actuel | Correctif |
|---|---|---|
| `GET /me/sessions`, `DELETE /me/sessions/{id}` | Absents ; `SessionOut` sert seulement à l'export RGPD (`identity/router.py:279-287`) | Ajouter les deux routes du snippet 1.1 + un bouton « Appareils connectés » dans `src/pages/Settings.tsx` + une fonction mock correspondante dans `src/data/api.ts` pour garder les 61 signatures alignées. |
| Tous les cookies de session | `lh_session`, `HttpOnly`, `Secure`, `SameSite=lax`, sans préfixe (S-4, `docs/SECURITY.md:143`) | Passer à `__Host-lh_session` en production : `cookie_name` dans `core/config.py:57`, sans `cookie_domain` (`:59`). Prévoir une déconnexion unique des sessions en cours. |
| Comptes administrateurs | Aucun second facteur (S-2, `docs/SECURITY.md:18`, `:139`) | TOTP obligatoire pour `UserRole.ADMIN` avec codes de secours, vérifié dans `deps.py:31-43` avant `get_auth` ; conserver la ré-authentification `confirm-password` déjà en place (`docs/SECURITY.md:80`). |
| `POST /auth/register` | 409 révèle l'existence d'un compte (S-3, `docs/SECURITY.md:141`) | Répondre de façon neutre « vérifiez votre boîte » et envoyer un e-mail au titulaire existant ; conserver le rate limit et le CAPTCHA. Décision produit à prendre explicitement. |
| `POST /me/password` | Absent, changement par e-mail seulement (S-5, `docs/SECURITY.md:145`) | Ajouter la route avec ancien mot de passe, nouveau mot de passe, `revoke_user_sessions` (`identity/service.py:131`) et e-mail de notification. |
| `GET /api/v1/dev/checkout/{session_id}` | Montée en production mais répond 404 hors mode simulé (`payments/router.py:40-46`) | Ajouter un test qui exécute la route avec `LH_PAYMENT_MODE=simulated` dans un environnement « production-like » et vérifie le 404 ; ne pas supprimer la route, elle sert au CI. |
| HSTS | `max-age=31536000; includeSubDomains`, sans `preload` (S-6, `docs/SECURITY.md:49`, `:147`) | Ajouter `preload` uniquement après stabilisation du domaine de production, en connaissance du délai de retrait. |

### 1.3 Durcissement transversal

- **Prix et rôles** : déjà revalidés serveur (`payments/service.py:64-89` lit `course.price_cents`, `deps.py:61-80` vérifie le rôle). Ajouter un test qui envoie un `price_cents` client dans le corps de checkout et vérifie qu'il est ignoré.
- **Sessions expirées** : la purge nocturne existe (`identity/service.py:411-423`). Ajouter une alerte si le nombre de sessions révoquées non purgées dépasse un seuil, avec la supervision déjà décrite dans `docs/operations/MONITORING.md`.
- **Origines** : la défense CSRF combine jeton (`deps.py:39-42`) et origine (`main.py:60-66`). Conserver les deux ; ne pas remplacer l'un par l'autre.

---

## Phase 2 - Bugs fonctionnels (~2 jours)

| Bug | Fichier:ligne | Correctif |
|---|---|---|
| B1 | `README.md:22` vs `package.json:100-102` | `Prérequis : Node.js 20 ou plus récent.` -> `Prérequis : Node.js 22.22.0 ou plus récent (`engines.node`, `package.json:101`).`. Test : `npm run format:check` et une CI sur Node 20 doit échouer. |
| B2 | `README.md:48-49` vs `src/data/http/index.ts:1252-1314`, `:1462`, `docs/ROADMAP.md:144` | Remplacer les deux phrases par : `Les 61 fonctions de la couche de démo sont branchées sur l'API ; 'Bientôt disponible' ne doit plus apparaître en mode réel.` Critère : `npx playwright test --config playwright.live.config.ts -g "Bientôt disponible"` et les assertions `e2e-live/live.spec.ts:134`, `:145`, `:359`. |
| B3 | `README.md:105-106` | `63 tests unitaires` -> `132 appels de test unitaire` ; `86 tests Playwright` -> `54 tests Playwright (10 specs)` ; ajouter `226 tests backend pytest dans 32 fichiers`. Mesure reproductible : `grep -rhoE '\b(it|test)\(' src --include='*.test.*' | wc -l` et `grep -rhoE '\btest\(' e2e e2e-live --include='*.ts' | wc -l`. |
| B4 | `backend/app/modules/learning/models.py:101` | `# LH-AAAA-NNNNN : année d'émission et numéro` -> `# LH-AAAA-NNNNN-XXXXXX : année, numéro et suffixe aléatoire (certificates.py:35-38)`. Critère : une requête SELECT sur une base seed renvoie 7 segments séparés par `-` et `docs/DATA_MODEL.md:347` reste vrai. |
| B5 | `README.md:112-116` | Remplacer le chapitre par trois cibles : démo statique Vercel/Netlify (`vercel.json:1-3`, `public/_redirects`), aperçus PR Vercel + Neon (`vercel.preview.json:1-15`), recette et production sur VM via Ansible (`.github/workflows/deploy.yml:156-224`). Critère : chaque affirmation du chapitre pointe vers un fichier exécutable. |
| B6 | `README.md:120` | `Pas d'authentification...` -> `En mode démo, la séparation des rôles est simulée dans le navigateur (src/session/DemoSession.tsx:43-59) ; en mode VITE_API=http, session, rôles et vérification d'e-mail sont appliqués par l'API (identity/deps.py:31-80).`. Critère : relecture croisée avec `docs/SECURITY.md:77-81`. |

Les bugs B2 et B4 nécessitent une vérification manuelle scriptée après correction : parcours live complet pour B2, vérification d'un code de certificat émis avant et après l'ajout du suffixe pour B4 (`certificates.py:34-38` précise que les codes sans suffixe restent valables).

---

## Phase 3 - Intégrité des données

Les règles suivantes sont repo-wide et doivent être énoncées telles quelles dans la revue de code :

1. **Ne jamais figer un timestamp à l'import.** Les dates par défaut passent par `server_default=func.now()` (`catalog/models.py:123-124`, `learning/models.py:43-46`). Aucun `default=now()` Python à introduire.
2. **Toujours revalider les montants côté serveur.** Le prix vient de `Course.price_cents` (`payments/service.py:83`, `:95`) et le webhook écrase le montant avec `amount_total` de Stripe (`:147-152`). Ne jamais accepter un montant du client.
3. **Toujours vérifier la propriété avant mutation.** `ensure_owner` (`catalog/service.py:184-186`), `ensure_editor` (`instructor/service.py:90-93`) et la clause `user_id` de `media/service.py:113`, `:148` sont les modèles à suivre, y compris pour les nouvelles routes de sessions.
4. **Toute modification d'un format public met à jour trois endroits.** Le code de certificat en est l'exemple : générateur (`learning/certificates.py:34-38`), commentaire du modèle (`learning/models.py:101`, bug B4) et documentation (`docs/DATA_MODEL.md:347`). Règle applicable aux identifiants, codes et URLs signées.
5. **Toute écriture multi-tables reste dans une transaction.** L'inscription après paiement crée `Payment` et `Enrollment` dans la même transaction (`payments/service.py:158-173`) ; les tâches ne partent qu'après validation (`core/tasks.py:1-11`).

Ajouter un test d'idempotence du webhook `charge.refunded` et `checkout.session.completed` : le code les traitent déjà comme idempotents (`payments/service.py:108-145`) mais l'absence de test permettrait une régression silencieuse.

---

## Phase 4 - Robustesse & qualité

- **Dépendances** : exécuter `npm ci` (pas `npm install`) avant tout contrôle local ; le `.npmrc:2` pose `legacy-peer-deps=true` pour Vitest. L'audit a observé un `node_modules` incomplet qui faisait échouer `npm run typecheck` sur `@tiptap/react`, `@dnd-kit/core`, `@sentry/react` et `@friendlycaptcha/sdk` : ce n'est pas un défaut du dépôt.
- **Tailwind** : supprimer `./pages`, `./components` et `./app` de `tailwind.config.ts:8-10`, car ces dossiers n'existent pas à la racine ; ne conserver que `./src/**/*.{ts,tsx}` (`:11`). Critère : `npm run build` puis vérification que les classes utilisées dans `src/pages/` restent générées.
- **Composants** : découper `src/pages/instructor/CourseEditor.tsx` (1 381 lignes) et `src/pages/studio/editor/LessonContentEditor.tsx` (815 lignes) en hook de formulaire, composant de validation et vue, sans changer les parcours E2E.
- **Cache** : remplacer l'invalidation globale (`src/hooks/queries.ts:20-22`) par des invalidations ciblées sur les clés `keys.*` (`:24`+) en mode API, en gardant le comportement actuel en mode mock. Critère : les 54 tests E2E restent verts.
- **Volume Git** : retirer `k6-1.1.0-py3-none-manylinux_2_5_x86_64.manylinux1_x86_64.manylinux_2_17_x86_64.manylinux2014_x86_64.whl` (30 Mo, plus gros fichier suivi, ajouté par `50742ec`) du dépôt et documenter `k6` comme outil externe dans `docs/operations/LOAD_TEST.md`. Le script `loadtest/k6/learnhub.js:8-10` reste la source du test de charge. Décision à valider séparément car l'historique est réécrit.
- **Validation et pagination** : les routes listent déjà via `CoursePage`, `StudioCoursePage` et `NotificationPage` (`catalog/schemas.py`, `studio/schemas.py`, `notifications/schemas.py`) ; étendre le même motif aux nouvelles routes de sessions et vérifier les `Query(max_length=...)` existants (`catalog/router.py:21`).

---

## Phase 5 - Modernisation (opportun, après stabilisation)

| Sujet | Migration | Bénéfice |
|---|---|---|
| Documentation non testée | Ajouter un job CI qui vérifie que `README.md:22`, `:105-106`, `:112-120` correspondent à `package.json:101`, aux compteurs de tests mesurés et aux cibles de déploiement. | Empêche la réapparition de B1, B3, B5 et B6 au prochain jalon. |
| Double couche mock/HTTP | Générer la liste des 61 noms depuis une source unique et garder `http.test.ts:491`, `:555` comme garde de parité. | Évite l'oubli d'une signature sans réécrire les parcours. |
| Sécurité ASVS niveau 2 | MFA admin (S-2), sessions (S-4), mot de passe connecté (S-5) puis HSTS `preload` (S-6), dans cet ordre (`docs/SECURITY.md:17-22`). | Ferme le jalon J5 (`docs/ROADMAP.md:174`). |
| Session front | Remplacer `DemoSessionProvider` (`src/session/DemoSession.tsx:43-59`) par `LiveAuthProvider` (`src/session/LiveSession.tsx:38-95`) en production et désactiver le mode démo (`docs/ROADMAP.md:179`). | Supprime l'ambiguïté qui a rendu B6 possible. |
| Aperçus | Conserver la fonction Python Vercel de 30 s (`vercel.preview.json:6-10`) tant que le mode `inline` reste nécessaire (`core/tasks.py:6-7`). | Évite une migration de plateforme non justifiée par un constat. |

---

## Filet de sécurité : suite de tests minimale (à faire EN PREMIER de la phase 1)

```
backend/tests/
  test_identity_sessions.py     # liste, propriété, révocation, cookies __Host-
  test_auth_hardening.py        # MFA admin, mot de passe connecté, 409 inscription
  test_payments_invariants.py   # prix serveur, idempotence webhook, dev checkout 404
src/data/
  http.test.ts                  # déja : parité LIVE_FUNCTIONS (:491, :555)
e2e-live/
  live.spec.ts                  # déja : absence de "Bientôt disponible" (:134, :145, :359)
tests/
  doc-coherence.test.mjs        # README vs package.json et compteurs (B1, B3)
```

Stack exacte : `pytest` avec PostgreSQL 16 (`learnhub_test` ou `LH_TEST_DATABASE_URL`, migrations `alembic downgrade base` puis `upgrade head`, `LH_ENV_FILE=""`), Vitest 5 + jsdom (`vitest.config.ts:7-10`), Playwright avec `baseURL: http://localhost:4173` (`playwright.config.ts:16`) et suite live dédiée (`playwright.live.config.ts`). Commandes : `cd backend && uv run pytest tests/test_identity_sessions.py` puis `npm run test:e2e:live`.

**Critère d'acceptation global de la phase 1 :** un compte connecté sur deux appareils voit exactement deux sessions, révoque l'une d'elles, et la révocation prend effet à la requête suivante sur l'appareil concerné, sans affecter l'autre ; le cookie en production porte le préfixe `__Host-` ; un administrateur sans second facteur ne peut pas accéder au back-office.

---

## Récapitulatif de la roadmap

| Phase | Contenu | Effort | Jalons de sortie |
|---|---|---|---|
| 0 | Absence de secret confirmée, garde-fou build vérifié, diffusion documentaire | < 1 jour | `npm run build:release` en mock échoue encore ; aucun secret dans `git grep`. |
| 1 | Sessions, `__Host-`, MFA, mot de passe connecté, surface dev checkout | 1 à 2 semaines | Critère d'acceptation global ci-dessus vert ; `docs/SECURITY.md:17-22` mis à jour. |
| 2 | B1 à B6 | 1 à 2 jours | 6 tests de non-régression verts ; E2E live sans « Bientôt disponible ». |
| 3 | Règles d'intégrité et tests d'idempotence | 2 à 3 jours | Webhook rejoué deux fois = un seul `Payment` payé et une seule inscription. |
| 4 | Tailwind, composants, cache, wheel k6, validation | 3 à 5 jours | `npm run format:check`, `lint`, `typecheck`, `test:coverage`, `build` verts ; aucun glob inactif. |
| 5 | Contrôle docs CI, parité 61 signatures, jalon J5, bascule front | 2 à 4 semaines | `docs/ROADMAP.md:169-181` entièrement coché ; release `VITE_API=http` uniquement. |

> **Principe directeur** : corriger la cause avant le symptôme. Les six bugs viennent d'une documentation non testée ; ajouter le test documentaire compte plus que corriger six phrases. Les faits et leur localisation sont dans [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md), l'argumentation dans [`ANALYSE_CRITIQUE.md`](./ANALYSE_CRITIQUE.md).
