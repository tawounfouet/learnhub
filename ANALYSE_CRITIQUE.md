# Analyse critique - LearnHub

> **ANALYSE DATEE - NON NORMATIVE**
>
> Jugement formule le 19 decembre 2026 sur les baselines
> `1644ef161cfa8cf6d2abd7e486198165533212fe` et
> `4ffa017f23bfee8225e91e745a03691597a7c2d6`. Il ne porte aucun statut courant et n'autorise
> aucune release. Consulter [`docs/governance/HYBRID_STATUS_REGISTER.md`](docs/governance/HYBRID_STATUS_REGISTER.md).

> Document d'**opinion** : évalue les choix de conception, pas seulement l'état des lieux. Les faits bruts et la liste exhaustive des bugs sont dans [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md) ; ici on répond à la question « ce code est-il bon, et pourquoi ? ».

---

## 1. Verdict global

| Dimension | Note /10 | Commentaire |
|---|---|---|
| Fonctionnel | 8 | Les deux modes partagent 61 signatures et l'E2E live vérifie l'absence d'écrans « Bientôt disponible » (`src/data/http/index.ts:1252-1314`, `e2e-live/live.spec.ts:134`) ; la documentation décrit un état antérieur (B2). |
| Sécurité | 8 | Auth, CSRF, origines, rate limit Argon2id et garde-fous de démarrage sont réels (`deps.py:31-43`, `core/rate_limit.py:29-63`, `core/config.py:207-231`) ; MFA, liste des sessions et préfixe `__Host-` manquent encore (`docs/SECURITY.md:18`, `:89`, `:143`). |
| Architecture | 8 | Séparation domaine/données/UI nette (`src/hooks/queries.ts:20-22`) et API modulaire ; le coût est une double couche de données et une invalidation de cache grossière. |
| Qualité de code | 7 | TypeScript strict, lint et couverture sous CI ; deux composants de plus de 800 lignes et des globs Tailwind inactifs (`tailwind.config.ts:7-12`) restent. |
| Testabilité / DX | 7 | CI, E2E, intégration live et contrat généré exemplaires, mais le README donne un prérequis Node faux (B1), des compteurs de tests faux (B3) et une topologie fausse (B5). |
| Production-readiness | 6 | Le code et l'infra sont prêts, mais le jalon J5 reste ouvert : MFA admin, comptes Sentry, alertes, exercice de reprise et bascule du front (`docs/ROADMAP.md:174-179`). |

**En une phrase** : **le code a été mené plus vite que sa documentation, et c'est précisément ce décalage, plus que les bugs eux-mêmes, qui fait perdre la confiance du lecteur.**

---

## 2. Le problème n'est pas les bugs, c'est la documentation non testée

Les six bugs confirmés ont la même racine. B1 (Node 20 au lieu de 22.22), B2 (API « pas encore » branchée alors que 61 fonctions le sont), B3 (63 et 86 tests annoncés contre 132 et 54 mesurés), B5 (Vercel présenté comme hébergeur de production alors qu'il ne sert que les aperçus), B6 (auth qualifiée de simulation alors que l'API l'applique) et B4 (commentaire de `Certificate.code` resté au format court) ne sont pas des erreurs aléatoires : ce sont des énoncés vrais à un moment du projet et devenus faux après un jalon suivant.

Le dépôt avance par jalons explicites (`docs/ROADMAP.md:146-181`) et chaque jalon modifie le code, la CI ou l'infra sans mettre à jour la prose qui les décrit. Le mécanisme de vérification existe pour tout le reste : dérive OpenAPI bloquée en CI (`.github/workflows/ci.yml:108-111`), refus de build mock en release (`:35-42`), CSP contrôlée par `e2e/csp-guard.ts:8-19`. Il n'existe aucun équivalent pour les affirmations du README. Résultat : plus un énoncé est ancien, plus il est susceptible d'être faux, et le lecteur n'a aucun moyen de le savoir. Corriger B1 à B6 une fois ne suffira pas : sans garde-fou, le prochain jalon recréera le même écart.

Le second pattern, moins visible, est **la démo considérée comme la réalité du projet**. Le README ouvre sur « la démo fonctionne sans back-end » (`README.md:5`) et sa section « Limites connues » en déduit une propriété globale (B6). Or le dépôt contient une API complète, 22 tables et une infra de production. Cette introduction justifie le mode mock, mais elle est ensuite prise comme une description de l'ensemble du système. C'est cette confusion de périmètre qui rend B2, B5 et B6 possibles simultanément.

---

## 3. Critiques d'architecture

### 3.1 Deux implémentations de la même couche de données : choix défendable, coût réel

Le projet doit être à la fois une démo cliquable sans serveur et une application branchée sur une API. Le dispatch unique `src/data/backend.ts:9` et l'identité des 61 signatures (`src/data/http/index.ts:1252-1314`, `:1462`) sont une réponse propre à ce double objectif. Le coût est une duplication de 2 264 + 1 465 lignes : chaque nouvelle fonction doit être écrite deux fois, et l'appui sur `notYet` (`:1454`) est le filet qui évite l'oubli silencieux. C'est un choix défendable, mal réduit : la liste des fonctions pourrait être la source unique, avec les tests de parité existants (`src/data/http/http.test.ts:491`, `:555`) comme garde-fou.

### 3.2 Invalidation de cache globale : simplicité payante à l'échelle

`src/hooks/queries.ts:20-22` invalide toutes les requêtes après chaque mutation. Sur une base `localStorage`, c'est le bon compromis : les chiffres dérivés restent cohérents (`:22`). En mode API, chaque frappe de recherche ou chaque marquage de notification provoque un rechargement des autres écrans. Ce n'est pas un bug, mais un choix de démo transposé en production sans réévaluation.

### 3.3 Deux fournisseurs de session derrière une interface unique : abstraction utile, récit trompeur

`DemoSessionProvider` (`src/session/DemoSession.tsx:43-59`) et `LiveAuthProvider` (`src/session/LiveSession.tsx:38-95`) exposent la même interface, ce qui évite aux pages de tester le mode. Le défaut n'est pas dans le code mais dans le récit : le README déduit de l'existence du provider de démo que « la séparation des rôles est une simulation côté navigateur » (`README.md:120`), alors que le mode API vérifie rôles et statut côté serveur (`deps.py:37-38`, `:61-80`). L'abstraction a réussi si bien qu'elle a rendu la documentation aveugle à ce qu'elle cache.

### 3.4 Back-office et API dans la même application : périmètre maîtrisé mais à surveiller

`create_app()` monte le back-office SQLAdmin conditionnellement (`backend/app/main.py:84-87`), avec une authentification réutilisant le cookie de l'application et une autorisation lecture seule (`backend/app/backoffice/auth.py:60-72`, `:83-87`). Le choix est défendable car il évite un second service, mais il élargit la surface de l'API publique dès que `backoffice_active` est vrai. Le contrat OpenAPI étant masqué en production (`main.py:51-53`), la surveillance de cette surface repose sur la configuration Ansible, pas sur un test architectural.

### 3.5 Infra multi-fournisseurs : puissante, mais difficile à reproduire

L'infra couvre Hetzner, Azure, AWS, GCP et DigitalOcean (`infra/Makefile:11-13`) avec des stacks OpenTofu par environnement et fournisseur (`:20`). C'est une architecture d'outil, pas de produit : elle permet une migration (`:9`) mais demande de lire cinq variables (`ENV`, `PROVIDER`, `ROOT`, `TF`, `VERSION`) avant une commande. Le risque n'est pas technique, il est humain : une erreur de `ROOT` applique ailleurs que prévu. Les garde-fous de CI protègent le commit déployé (`.github/workflows/deploy.yml:73-93`) mais pas la sélection de stack locale.

---

## 4. Critique sécurité (au-delà de la liste des failles)

1. **Le modèle de menace s'arrête à l'authentification, pas à l'après-authentification.** Une session volée reste utilisable jusqu'à 30 jours (`core/config.py:64`) et l'utilisateur ne peut ni la voir ni la révoquer (`docs/SECURITY.md:89`). Tout le reste, CSRF, Argon2id, rate limit, est excellent ; ce trou de révocation est le scénario de compromission le plus réaliste qui reste.

2. **Le niveau ASVS 2 est explicitement hors d'atteinte.** Le second facteur manque pour les administrateurs (`docs/SECURITY.md:18`, `:80`, `:139`) alors que le back-office lit toutes les tables. Un admin disposant d'un cookie valide est un point de défaillance unique. La ré-authentification par `confirm-password` déjà en place (`:80`) réduit le risque sans le supprimer.

3. **Les primitives de défense sont détournées par des détails de configuration.** Le cookie est `HttpOnly`, `Secure`, `SameSite=lax` (`identity/router.py:55-66`) mais sans préfixe `__Host-` (`docs/SECURITY.md:143`) ; HSTS est sans `preload` (`:147`) ; l'inscription répond 409 sur une adresse connue (`:79`). Aucun de ces points n'est une faille exploitables anonymement, mais ensemble ils montrent une sécurité conçue comme une liste de contrôles plutôt que comme un ensemble cohérent.

4. **Une route de développement reste montée en production.** `GET /api/v1/dev/checkout/{session_id}` (`payments/router.py:40-46`) répond 404 hors mode simulé (`:44`). La défense est donc une condition d'environnement, pas l'absence de route. Tant que cette condition n'est pas couverte par un test en environnement exposé, une régression de configuration réouvrirait la route silencieusement.

5. **Les secrets sont bien traités, ce qui rend leur absence encore plus vérifiable.** Aucun secret en clair dans les fichiers suivis ; le coffre d'exemple ne contient que des espaces réservés et le workflow d'aperçu masque les URL de branche Neon (`.github/workflows/preview.yml:73-84`). Le risque résiduel n'est pas la fuite actuelle mais l'absence de rotation documentée, le chapitre « Urgence » du plan de remédiation n'ayant rien à faire aujourd'hui.

---

## 5. Critique du frontend / interface

La source de vérité est unique et bien placée : `src/hooks/queries.ts:20` puis `src/data/backend.ts:9`, avec des sélecteurs dérivés dans `src/domain/selectors.ts` et des libellés dans `src/domain/labels.ts`. Les pages ne calculent pas les statistiques elles-mêmes. Le point faible est la taille : `src/pages/instructor/CourseEditor.tsx` fait 1 381 lignes et `src/pages/studio/editor/LessonContentEditor.tsx` 815 lignes. Ce sont deux composants qui concentrent la validation, l'édition Tiptap, les uploads et la sauvegarde automatique ; ils sont fonctionnellement denses, mais toute modification touche plusieurs responsabilités à la fois.

Le thème clair/sombre est servi par `public/theme-init.js` et un `darkMode: ["class"]` (`tailwind.config.ts:6`), avec des tests axe-core en deux thèmes. Trois motifs de `content` (`:8-10`) pointent vers des dossiers qui n'existent pas à la racine ; seul `./src/**/*.{ts,tsx}` (`:11`) est actif. C'est un résidu de structure, sans effet visible, mais qui donne une fausse impression de couverture.

---

## 6. Critique du processus (DX, outillage, livrable)

La CI est au-dessus de la moyenne : audit npm à deux niveaux (`.github/workflows/ci.yml:23-27`), garde-fou anti-mock (`:35-42`), dérive OpenAPI (`:108-111`), audit Python et Trivy (`:104-120`), intégration front/API avec Mailpit et s3rver (`:122-190`). Le coût de l'absence de ces filets serait élevé : 61 signatures à synchroniser et 7 383 lignes d'infra à ne pas casser.

Le vrai défaut de processus est en amont, dans le livrable humain. Le README donne un prérequis Node faux (B1), des compteurs de tests faux (B3), une topologie de déploiement fausse (B5) et une limite de sécurité fausse (B6). Un développeur qui suit ce README sur Node 20 perd du temps avant même le premier `npm ci` ; un opérateur qui lit le chapitre Déploiement cherche un site statique en production alors que la recette passe par Ansible. Le coût est mesurable en temps perdu, pas en incidents.

Le `node_modules` de l'environnement d'audit était incomplet (`@tiptap/react`, `@dnd-kit/core`, `@sentry/react`, `@friendlycaptcha/sdk` absents), ce qui faisait échouer `npm run typecheck` sur des modules manquants. Ce n'est pas un défaut du dépôt : `npm ci` est la commande prescrite (`README.md:25`) et le `.npmrc:2` explique pourquoi. Le signal est que l'état d'un environnement non conforme se voit immédiatement, alors qu'une documentation non conforme ne se voit pas.

---

## 7. Ce qui mérite d'être sauvegardé

- **Le contrat généré et sa garde en CI** : `npm run api:generate` (`package.json:20`) + vérification de dérive (`.github/workflows/ci.yml:108-111`) évitent que le client et l'API divergent silencieusement.
- **La sécurité backend structurée** : cookie durci (`identity/router.py:55-66`), CSRF (`deps.py:21-22`, `:39-42`), origines (`main.py:60-66`), limite atomique PostgreSQL (`core/rate_limit.py:29-63`), garde-fous de démarrage (`core/config.py:207-231`).
- **Le modèle de données PostgreSQL** : 22 tables avec contraintes `CHECK`, index partiels, clés étrangères explicites et séquence de certificats (`catalog/models.py:97-248`, `learning/models.py:34-110`).
- **Les tâches différées transactionnelles** : `TaskQueue` n'envoie les tâches qu'après validation de la transaction (`core/tasks.py:1-11`), avec un mode `inline` pour les fonctions Vercel sans état (`:6-7`).
- **Les E2E qui testent les limites réelles** : CSP (`e2e/csp-guard.ts:8-19`), 360 à 1440 px, axe-core clair et sombre, et suite live contre la vraie API (`playwright.live.config.ts`, `e2e-live/live.spec.ts`).
- **La discipline de déploiement** : refus d'un commit hors `main` ou sans CI verte (`.github/workflows/deploy.yml:73-93`) et aperçus isolés par PR avec nettoyage (`.github/workflows/preview.yml:3-11`).

---

## 8. Réparer ou réécrire ?

| Option | Effort estimé | Verdict |
|---|---|---|
| Corriger B1 à B6 et ajouter un contrôle CI de cohérence documentaire | 1 à 2 jours | **Retenue.** Traite la cause systémique sans toucher au code métier, qui est sain. |
| Refactorer la double couche mock/HTTP en une source unique | 5 à 10 jours | Différée. Le gain est réel mais le risque de casser 61 parcours n'est pas justifié par un bug observé. |
| Renforcer la sécurité (MFA admin, sessions, `__Host-`, mot de passe connecté) | 1 à 2 semaines | **Retenue en priorité haute.** C'est le seul domaine où l'écart avec ASVS niveau 2 est assumé dans le dépôt (`docs/ROADMAP.md:174`). |
| Réécrire le frontend | plusieurs mois | **Rejetée.** Aucun constat ne justifie une réécriture : la structure est propre et les tests passent. |
| Réécrire l'API | plusieurs mois | **Rejetée.** La modélisation, les migrations et les garde-fous sont des actifs, pas de la dette. |

**Quel que soit le chemin, trois non-négociables :**

1. Écrire le test avant le correctif : un test de non-régression par bug B1 à B6, même pour un simple commentaire ou une phrase de README.
2. Ne jamais revalider un comportement côté client : prix, rôles et identité restent vérifiés dans `backend/app/modules/payments/service.py:64-89` et `deps.py:31-80`.
3. Ne pas commencer une rotation de secrets ou une purge Git sans accord explicite : aucun secret n'est commis aujourd'hui, donc il n'y a rien à faire d'urgent (`docs/SECURITY.md:15-22`).

---

## 9. Conclusion

LearnHub est un projet étonnamment solide pour une démonstration : l'API, les tests, la CI et l'infra sont au niveau d'un produit réel, et la duplication démo/API est un choix maîtrisé plutôt qu'un accident. La faiblesse est documentaire et stratégique : le README décrit un état antérieur au code, le jalon J5 reste ouvert sur la sécurité, et la topologie de production est mal racontée. Trois jours de correction documentaire et deux semaines de durcissement suffisent à aligner le récit et la réalité ; une réécriture serait un gâchis.

> **Note finale : 7/10 en l'état - potentiel 9/10 atteignable en corrigeant B1 à B6 avec un contrôle CI dédié, en comblant S-2 à S-5 et en terminant le jalon J5 décrit dans `docs/ROADMAP.md:169-181`.**

---

*Ce jugement s'appuie exclusivement sur les faits vérifiés dans [`CODEBASE_ANALYSIS.md`](./CODEBASE_ANALYSIS.md). Le plan d'action est dans [`RECOMMANDATIONS.md`](./RECOMMANDATIONS.md).*
