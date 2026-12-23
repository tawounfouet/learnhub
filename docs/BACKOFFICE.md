# Back-office technique - spécification

Statut : validé le 12 décembre 2026, décisions en section 13. Lots 1 et 2 livrés le 13 décembre 2026, ainsi que les gabarits du lot 3 (variables Ansible, règle du proxy) ; reste la vérification en recette (critère 9). Écarts et précisions en section 14.

## 1. Objet

Donner aux administrateurs une vue « à la django-admin » de toutes les tables de LearnHub, pour le **support et le diagnostic** : retrouver un compte, comprendre pourquoi un e-mail n'est pas parti, voir l'état d'une inscription, d'un paiement, d'une vidéo, d'un dépôt de fichier ou d'une tâche de fond.

Le back-office **complète** l'admin du produit (le Studio, `docs/STUDIO.md`), il ne la remplace pas. Toute opération métier, y compris les actions de support, reste dans le Studio, qui applique les règles (audit, notifications, Stripe, RGPD).

## 2. Principes

1. **Lecture seule.** Ni création, ni modification, ni suppression, ni action.
2. **Écritures dans le Studio.** Les actions de support (relancer un e-mail, une tâche, effacer un fichier retiré, révoquer une session) sont des écrans du Studio (section 7).
3. **Pas de données secrètes à l'écran.** Hachages, jetons et contenus chiffrés ne sont jamais affichés ni exportés (section 6).
4. **Accès restreint deux fois** : rôle admin (application) et réseau (Caddy), en recette et en production.
5. **Traçabilité.** Chaque consultation d'une fiche contenant des données personnelles est inscrite au journal d'audit.

## 3. Non-objectifs

- Remplacer les écrans de modération, de comptes, d'avis, de paiements ou de journal d'audit du front.
- Modifier un statut métier à la main : paiement, inscription, cours, avis, compte. Ces changements passent par l'admin du produit ou par l'API.
- Exporter des données personnelles en masse : le droit d'accès passe par `GET /me/export`, les rapports par `/admin/reports`.
- Donner un accès SQL libre. Pour un dépannage exceptionnel : tunnel SSH vers PostgreSQL, ou console Neon, hors application.

## 4. Choix technique

**SQLAdmin** (`sqladmin`, version 0.33 ou plus récente), monté sur l'application FastAPI existante.

Raisons, vérifiées sur la version 0.33.0 :

- Compatible SQLAlchemy 2 et Starlette ; accepte notre `async_sessionmaker` (`Admin(app, session_maker=...)`).
- Droits par vue : `can_create`, `can_edit`, `can_delete`, `can_view_details`, `can_export`, `can_import`.
- `AuthenticationBackend` (qui est l'utilisateur), `AuthorizationBackend` (`has_permission` par action) et `AuditBackend` (journalisation des écritures).
- Colonnes : `column_list`, `column_exclude_list`, `column_details_exclude_list`, `column_searchable_list`, `column_filters`, `column_sortable_list`, `column_formatters`, `list_query`, `count_query`.
- Traduction française fournie ; CSS, JavaScript et polices servis par l'application (pas de CDN).
- Pages libres (`BaseView`), pour les tâches de fond. Les actions personnalisées (`@action`) existent mais ne sont pas utilisées (section 7).

Écartés :

- **FastAPI-Admin** : repose sur l'ORM Tortoise, pas sur SQLAlchemy.
- **starlette-admin** : comparable, mais moins proche de nos besoins (droits et audit à reconstruire).
- **Écrans faits main dans le front** : coût élevé pour 23 tables et peu de valeur ajoutée.

Module : `backend/app/backoffice/` (`__init__.py` pour le montage, `auth.py`, `views/` par domaine).

## 5. Accès et sécurité

### 5.1 Adresse

`/api/internal/db/`. Caddy ne relaie que `/api/*` vers l'API : aucune règle de routage nouvelle, et l'adresse reste hors du front et de son service worker.

### 5.2 Activation

| Variable | Défaut | Effet |
| --- | --- | --- |
| `LH_BACKOFFICE_ENABLED` | `true` en développement et en test, `false` ailleurs | Monte ou non le back-office. Désactivé, l'adresse répond 404. |

En recette et en production, l'activation se fait par Ansible, avec la liste d'adresses autorisées (5.4). Les aperçus Vercel ne l'activent jamais.

### 5.3 Authentification et rôle

- **Pas d'écran de connexion propre.** Le back-office lit le cookie de session de l'application (`lh_session`) et le valide par `identity.service.resolve_session` : session non révoquée, ni expirée, ni inactive au-delà du délai.
- Accès réservé aux comptes `role = admin`, `status = active`, non anonymisés. Sinon : redirection vers `/login?next=/api/internal/db/` si aucune session n'est valide, 403 si le rôle manque.
- La session du back-office est celle de l'application : la déconnexion, la révocation d'une session ou le blocage d'un compte s'appliquent aussitôt.
- Le `secret_key` exigé par SQLAdmin pour ses messages flash est dérivé de `LH_SECRET_KEY` (HKDF, contexte `backoffice`), jamais réutilisé tel quel.

### 5.4 Réseau

- **Développement** : ouvert sur `localhost`.
- **Recette et production** : Caddy refuse (404) toute requête sur `/api/internal/*` dont l'adresse source n'est pas dans `app_backoffice_allowed_cidrs`, une variable Ansible vide par défaut. Liste vide = back-office injoignable, même pour un admin.
- Décision v1 : liste d'adresses. Un accès par VPN (Tailscale, WireGuard) pourra la remplacer plus tard.

### 5.5 En-têtes et protections

- `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`.
- `Content-Security-Policy: default-src 'self'; img-src 'self' data:; frame-ancestors 'none'` (à ajuster aux besoins réels des gabarits SQLAdmin, vérifiés en test).
- Aucune route d'écriture : toute requête autre que `GET` ou `HEAD` sur `/api/internal/*` répond 405.
- Limite de débit : 120 requêtes par minute et par admin sur `/api/internal/*`.

### 5.6 Autorisation

`AuthorizationBackend` maison : `list` et `details` permis sur toutes les vues ; toute autre opération refusée. Les drapeaux `can_create`, `can_edit`, `can_delete`, `can_export` et `can_import` restent à `False` sur toutes les vues : double garde.

### 5.7 Journal d'audit

- **Consultation** : l'ouverture d'une fiche de `users`, `payments`, `sessions`, `enrollments`, `certificates`, `comments`, `course_reviews`, `notification_outbox`, `mentorships`, `assignments` ou `assignment_submissions` écrit `backoffice.view` dans `audit_log` (`target_type`, `target_id`). Les listes ne sont pas journalisées.
- Le journal est visible dans l'admin du produit (`/admin/audit`), qui doit étiqueter `backoffice.view`.

## 6. Données exclues

Jamais affichées (liste, fiche, recherche, filtre, export) :

| Table | Colonnes |
| --- | --- |
| `users` | `password_hash` |
| `sessions` | `token_hash` |
| `email_tokens` | `token_hash` |
| `notification_outbox` | `encrypted_payload`, `recipient_hash` |
| `rate_limit_buckets` | `key_hash` (affiché tronqué à 8 caractères) |
| `mentorships` | `goal` |
| `assignments` | `title`, `instructions` |
| `assignment_submissions` | `body`, `link`, `feedback` |

Affichage restreint :

- `sessions.ip` : masquée au dernier octet (IPv4) ou aux 80 derniers bits (IPv6) ; `user_agent` tronqué à 80 caractères.
- `lessons.content`, `quiz_questions.options` et autres JSON longs : résumés en liste (taille, nombre d'éléments), JSON complet dans la fiche.
- Clés de stockage (`avatar_key`, `cover_key`, `storage_key`, `pdf_key`) : affichées en texte, **sans lien signé** vers le fichier.
- Comptes anonymisés : affichés tels qu'ils sont en base (déjà anonymisés), sans tentative de reconstitution.

Un test parcourt toutes les vues et vérifie qu'aucune colonne exclue n'apparaît dans le HTML des listes et des fiches.

## 7. Actions

Aucune dans le back-office. Les actions de support sont dans le Studio (`docs/STUDIO.md`, section 4.9, « État du système » et « Fiche utilisateur complète ») : relancer un e-mail, remettre une tâche en file, effacer maintenant un fichier retiré, révoquer une session.

Chaque fiche du back-office qui a un équivalent dans le Studio affiche un lien « Ouvrir dans le Studio » : compte, cours, paiement, avis, état du système.

## 8. Vues

Réglages communs : 50 lignes par page (choix 25, 50, 100) ; tri par défaut sur la date la plus récente ; recherche limitée aux colonnes indexées ou petites ; identifiants UUID affichés tronqués (8 caractères) avec la valeur complète en fiche ; montants en euros (`amount_cents / 100`) ; dates au fuseau de l'admin.

Liens entre fiches : chaque clé étrangère (utilisateur, cours, leçon…) mène à la fiche correspondante.

### 8.1 Comptes

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Utilisateurs (`users`) | e-mail, prénom, nom, rôle, statut, vérifié, inscrit le, dernière activité, anonymisé | e-mail, nom | rôle, statut, vérifié, anonymisé |
| Sessions (`sessions`) | utilisateur, créée, vue le, expire, révoquée, « se souvenir », IP masquée | e-mail (jointure) | active ou non, « se souvenir » |
| Jetons d'e-mail (`email_tokens`) | utilisateur, usage, créé, expire, utilisé | e-mail | usage, utilisé ou non |

Fiche utilisateur : en plus des colonnes, compteurs (inscriptions, paiements, sessions actives, avis) et liens filtrés vers ces vues.

### 8.2 Catalogue

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Cours (`courses`) | titre, slug, formateur, statut, prix, note, avis, publié le, modifié le | titre, slug | statut, catégorie, niveau, payant ou gratuit |
| Modules (`modules`) | cours, position, titre | titre | - |
| Leçons (`lessons`) | cours, module, position, titre, type, accès, durée, vidéo | titre | type, accès, avec ou sans vidéo |
| Questions (`quiz_questions`) | leçon, position, énoncé (tronqué) | énoncé | - |
| Ressources (`resources`) | leçon, nom, type, fichier ou lien, taille | nom | type |
| Vidéos (`videos`) | propriétaire, niveau, statut, YouTube, durée, créée | identifiant YouTube | niveau, statut, à publier sur YouTube |
| Dépôts (`media_uploads`) | propriétaire, usage, type, taille, statut, nom d'origine, créé | nom d'origine | usage, statut, en plusieurs parties |

### 8.3 Apprentissage

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Inscriptions (`enrollments`) | apprenant, cours, statut, inscrit le, dernière activité, terminé le, révoqué le | e-mail, titre du cours | statut, terminé |
| Progression (`lesson_progress`) | inscription, leçon, terminée le | - | - |
| Activité (`activity_daily`) | utilisateur, jour, minutes | e-mail | période |
| Certificats (`certificates`) | numéro, code, apprenant, cours, délivré, révoqué | code, numéro | révoqué |

`lesson_progress` et `activity_daily` grossissent vite : listes accessibles **seulement filtrées** (par inscription ou par utilisateur, depuis leur fiche), et comptage estimé (`count_query` sur `pg_class.reltuples`) au-delà de 100 000 lignes.

### 8.4 Communauté

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Avis (`course_reviews`) | cours, auteur, note, extrait, créé, masqué, motif | extrait | note, masqué |
| Commentaires (`comments`) | leçon, auteur, extrait, réponse à, créé, supprimé | extrait | supprimé |

### 8.5 Argent

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Paiements (`payments`) | apprenant, cours, statut, montant TTC, TVA, pays, payé le, remboursé le, remboursement demandé | e-mail, session Stripe, payment intent | statut, pays, remboursement en cours |

La fiche affiche un lien vers le tableau de bord Stripe (session, payment intent), sans appel à l'API Stripe. `withdrawal_waived_at` est mise en évidence : c'est la preuve de la renonciation.

### 8.6 Notifications et e-mails

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Notifications (`notifications`) | destinataire, type, titre, créée, lue | titre | type, lue |
| Rappels (`learning_reminders`) | utilisateur, jour local, type, envoyé | - | type |
| File d'e-mails (`notification_outbox`) | type d'événement, statut, tentatives, prochain essai, bail, expire, dernière erreur, envoyé | type d'événement, clé d'idempotence | statut, type d'événement, en erreur |

Le destinataire et le contenu d'un e-mail ne sont pas lisibles (chiffrés) : la vue sert à voir l'état de la file, pas à lire les messages.

### 8.7 Exploitation

| Vue | Colonnes de liste | Filtres |
| --- | --- | --- |
| Journal d'audit (`audit_log`) | date, auteur, action, cible, détails (JSON résumé) | action, type de cible, période |
| Fichiers à effacer (`storage_garbage`) | clé, noté le | plus de 24 h |
| Limites de débit (`rate_limit_buckets`) | clé tronquée, compteur, expire, mis à jour | expirées |
| Tâches de fond (page `BaseView`) | file, tâche, statut, tentatives, planifiée, dernière erreur | statut, tâche |

Les tâches de fond n'ont pas de modèle SQLAlchemy : une page libre lit les tables de procrastinate en lecture seule et affiche les 200 dernières tâches, avec des compteurs par statut.

### 8.8 Accompagnement

| Vue | Colonnes de liste | Recherche | Filtres |
| --- | --- | --- | --- |
| Accompagnements (`mentorships`) | tuteur, élève, statut, proposé le, accepté le, terminé le | - | statut |
| Devoirs (`assignments`) | accompagnement, cours, type, statut, échéance, créé le, terminé le | - | statut, type |
| Rendus (`assignment_submissions`) | devoir, rendu le, décision, corrigé le | - | décision |
| Rendez-vous (`appointments`) | accompagnement, proposé par, statut, début, durée, créé le | - | statut, proposé par |
| Messages (`mentorship_messages`) | accompagnement, écrit par, envoyé le, retiré par | - | écrit par, retiré par |
| Signalements (`message_reports`) | message, statut, signalé le, traité le, traité par | - | statut |

États et dates seulement : les échanges entre un tuteur et son élève ne s'affichent pas (section 6).

## 9. Performance

- Pas de `COUNT(*)` exact sur les grosses tables (8.3) ; recherche `ILIKE` limitée aux colonnes listées.
- Index à vérifier ou ajouter avant la recette : `notification_outbox (status, next_attempt_at)`, `payments (stripe_session_id)` (unique, existe), `sessions (user_id)`, `media_uploads (status, created_at)` (existe, partiel).
- Requêtes de liste avec `selectinload` des relations affichées, pour éviter le N+1.
- Délai maximal d'une requête du back-office : 5 secondes (`SET LOCAL statement_timeout`).

## 10. Configuration et déploiement

- Dépendance : `sqladmin` (groupe principal du backend).
- `backend/.env.example` : `LH_BACKOFFICE_ENABLED`.
- Ansible : `app_backoffice_enabled` (faux par défaut) et `app_backoffice_allowed_cidrs` (liste vide par défaut) dans les `group_vars` de chaque environnement ; règle Caddy correspondante dans le gabarit de l'edge.
- Documentation : `docs/API.md` (adresse interne, hors contrat public), `infra/README.md` (ouverture réseau), `docs/ROADMAP.md`.
- Le schéma OpenAPI ne contient pas les routes du back-office (`include_in_schema=False`).

## 11. Critères d'acceptation

1. Sans session : `/api/internal/db/` redirige vers la connexion du front. Avec une session d'apprenant ou de formateur : 403. Avec une session admin : 200.
2. Session révoquée ou compte bloqué : accès refusé à la requête suivante.
3. Back-office désactivé : 404 sur toutes les adresses `/api/internal/*`.
4. Toutes les vues de la section 8 s'affichent avec les données de démonstration (`seed`), en liste et en fiche, sans erreur.
5. Aucune colonne de la section 6 n'apparaît dans le HTML d'une liste ou d'une fiche (test automatique sur toutes les vues).
6. Toute tentative de création, modification, suppression, export ou import (formulaire ou requête forgée) est refusée (403 ou 405) et ne change rien en base.
7. L'ouverture d'une fiche des tables listées en 5.7 écrit `backoffice.view` au journal d'audit.
8. Toute requête autre que `GET` ou `HEAD` sur `/api/internal/*` répond 405.
9. Recette : depuis une adresse hors de `app_backoffice_allowed_cidrs`, `/api/internal/db/` répond 404, même avec une session admin.
10. CI verte : ruff, mypy strict, pytest (dont les tests ci-dessus), e2e inchangés.

## 12. Découpage

| Lot | Contenu | Estimation |
| --- | --- | --- |
| 1. Socle | Dépendance, montage, activation, authentification par la session, autorisation lecture seule, en-têtes, limite de débit, journal `backoffice.view`, vues Comptes et Argent, tests 1 à 8 | 1 jour |
| 2. Toutes les vues | Catalogue, Apprentissage, Communauté, Notifications, Exploitation (dont la page des tâches de fond), liens entre fiches et vers le Studio, comptages estimés, test d'exclusion sur toutes les vues | 1 jour |
| 3. Infra | Variables Ansible, règle Caddy, documentation, vérification en recette | 0,5 jour, avec la recette |

## 13. Décisions

Prises le 12 décembre 2026.

| Sujet | Décision |
| --- | --- |
| Accès réseau en recette et en production | Liste d'adresses autorisées dans Caddy ; VPN éventuel plus tard |
| Rôle « support » | Pas en v1 : rôle admin requis |
| Actions d'écriture | Aucune dans le back-office ; elles vont dans le Studio |
| Confirmation du mot de passe à l'entrée | Non : session admin valide et liste d'adresses suffisent |
| Calendrier | Lots 1 et 2 juste avant la recette du J4 ; lot 3 pendant la recette |

## 14. Réalisation (lots 1 et 2)

Code : `backend/app/backoffice/` (montage, `auth.py`, `views/` par domaine, gabarits). Tests : `backend/tests/test_backoffice.py` (critères 1 à 8, exclusion des secrets sur toutes les vues).

Précisions par rapport à la spécification :

- **Adresses des vues** : SQLAdmin les nomme d'après la classe du modèle (`/api/internal/db/user/list`, `course`, `user-session`, `email-outbox`…), pas d'après la table.
- **Troisième garde d'écriture** : les sessions SQLAlchemy du back-office ouvrent des transactions PostgreSQL `READ ONLY`, avec `statement_timeout` à 5 secondes. Seule l'écriture du journal (`backoffice.view`) passe par une session ordinaire.
- **Journal** : `target_type` reprend les types de l'admin du produit quand ils existent (`user`, `payment`, `review`), pour que `/studio/audit` affiche la cible ; sinon le nom de la table. L'action s'y affiche « Fiche consultée (back-office) ».
- **Limites de débit** : page libre plutôt que vue de modèle, car la clé hachée est la clé primaire et SQLAdmin l'aurait écrite en entier dans la page ; seuls 8 caractères s'affichent.
- **Tâches de fond** : page libre sur `procrastinate_jobs` ; « dernière erreur » est le dernier événement de la tâche (procrastinate ne garde pas le message).
- **Grosses tables** (`lesson_progress`, `activity_daily`) : seulement filtrées, depuis la fiche d'une inscription ou d'un utilisateur ; le comptage estimé n'a donc pas été nécessaire.
- **Liens** : chaque clé étrangère mène à sa fiche (identifiant tronqué en liste) ; les fiches de compte, cours et leçon donnent leurs compteurs et des listes liées ; « Ouvrir dans le Studio » sur les comptes, cours, leçons, paiements, avis, certificats et le journal.
- **Connexion** : `/api/internal/db/login` renvoie vers la connexion du front, qui revient au back-office après authentification ; le lien « Déconnexion » de SQLAdmin ramène au front sans fermer la session.
- **Limite de débit** : 120 pages par minute ; les fichiers statiques de SQLAdmin (une douzaine par page) ne comptent pas.
- **Variable Ansible** : `app_backoffice_allowed_cidrs` (et non `edge_…`) : ansible-lint exige le préfixe du rôle.
- **Proxy** : Caddy (`client_ip`) et Nginx (`geo`) répondent 404 sur `/api/internal/*` hors de `app_backoffice_allowed_cidrs` ; comportement de Caddy vérifié localement, rendu des trois variantes contrôlé par `infra/ansible/tests/render.yml`.
