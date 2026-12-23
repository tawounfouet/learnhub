# LearnHub - Modèle de données v1

> Version du 8 décembre 2026. Base : PostgreSQL 16 dans les trois environnements (Docker en développement, Neon en recette, VPS Hetzner en production). Voir aussi [`STACK.md`](./STACK.md), [`ROADMAP.md`](./ROADMAP.md) et [`API.md`](./API.md).

## En bref

- **26 tables**, plus les tables techniques de procrastinate (file de tâches) et d'Alembic (migrations).
- **Identifiants** : UUID v7 générés par l'application (PostgreSQL 16 n'a pas de fonction native ; bibliothèque `uuid-utils`). Un `slug` lisible pour les URL des cours.
- **Dates** : `timestamptz`, stockées en UTC. `activity_daily.day` et `assignments.due_on` sont des dates locales, dans le fuseau de l'utilisateur (de l'élève pour un devoir).
- **Argent** : entiers en centimes (`integer`), jamais de nombre à virgule. Les prix sont TTC.
- **Valeurs dérivées** : progression, taux d'achèvement et séries de jours sont **calculés**, jamais stockés. Trois exceptions servent de cache : `activity_daily.minutes`, `courses.rating_avg` et `courses.review_count`.
- **Suppression** : un utilisateur n'est jamais supprimé physiquement, il est anonymisé. Un cours suivi n'est jamais supprimé, il est archivé.
- **Extensions PostgreSQL** : `citext` (e-mails insensibles à la casse) et `unaccent` (recherche). Les deux existent sur Neon comme en auto-hébergé.

## Schéma entité-relation

```mermaid
erDiagram
    users ||--o{ sessions : "ouvre"
    users ||--o{ email_tokens : "reçoit"
    users ||--o{ courses : "enseigne"
    users ||--o{ videos : "dépose"
    users ||--o{ media_uploads : "dépose"
    courses ||--o{ modules : "contient"
    modules ||--o{ lessons : "contient"
    lessons |o--o| videos : "affiche"
    lessons ||--o{ quiz_questions : "pose"
    lessons ||--o{ resources : "joint"
    users ||--o{ enrollments : "s'inscrit"
    courses ||--o{ enrollments : "reçoit"
    enrollments ||--o{ lesson_progress : "avance"
    lessons ||--o{ lesson_progress : "terminée dans"
    users ||--o{ activity_daily : "apprend"
    users ||--o{ certificates : "obtient"
    courses ||--o{ certificates : "certifie"
    users ||--o{ course_reviews : "note"
    courses ||--o{ course_reviews : "reçoit"
    lessons ||--o{ comments : "porte"
    users ||--o{ comments : "écrit"
    comments ||--o{ comments : "répond à"
    users ||--o{ notifications : "reçoit"
    users ||--o{ payments : "paie"
    courses ||--o{ payments : "vendu par"
    users ||--o{ audit_log : "agit"
    users ||--o{ mentorships : "accompagne ou est accompagné"
    mentorships ||--o{ assignments : "comporte"
    assignments ||--o{ assignment_submissions : "reçoit"
    courses |o--o{ assignments : "situe"
    lessons |o--o{ assignments : "situe"

    users {
        uuid id PK
        citext email UK
        user_role role
        user_status status
        text timezone
    }
    courses {
        uuid id PK
        text slug UK
        uuid instructor_id FK
        course_status status
        integer price_cents
    }
    modules {
        uuid id PK
        uuid course_id FK
        integer position
    }
    lessons {
        uuid id PK
        uuid module_id FK
        uuid course_id FK
        lesson_access access
        uuid video_id FK
    }
    videos {
        uuid id PK
        video_tier tier
        text youtube_id
        text storage_key
    }
    enrollments {
        uuid id PK
        uuid user_id FK
        uuid course_id FK
        enrollment_status status
    }
    lesson_progress {
        uuid enrollment_id PK
        uuid lesson_id PK
    }
    payments {
        uuid id PK
        uuid user_id FK
        uuid course_id FK
        payment_status status
        integer amount_cents
    }
```

Le schéma ne montre que les colonnes structurantes. Le détail de chaque table suit.

## Types énumérés

| Type | Valeurs |
| --- | --- |
| `user_role` | `learner`, `instructor`, `admin` |
| `user_status` | `active`, `suspended` |
| `email_token_purpose` | `verify`, `reset` |
| `course_level` | `beginner`, `intermediate`, `advanced` |
| `course_status` | `draft`, `review`, `scheduled` (validé, publié à `scheduled_at`), `published`, `archived` |
| `lesson_type` | `video`, `reading`, `quiz`, `exercise` |
| `lesson_access` | `public`, `enrolled` |
| `video_tier` | `public`, `enrolled`, `protected` |
| `video_status` | `uploading`, `processing`, `awaiting_youtube`, `ready`, `failed` |
| `resource_kind` | `pdf`, `zip`, `link` |
| `enrollment_status` | `active`, `revoked` |
| `payment_status` | `pending`, `paid`, `refunded` |
| `notification_kind` | `info`, `success`, `warning` |
| `upload_status` | `pending`, `ready` |
| `mentorship_status` | `pending`, `active`, `ended` |
| `assignment_kind` | `work`, `check` |
| `assignment_status` | `todo`, `submitted`, `changes_requested`, `done` |
| `submission_decision` | `approved`, `changes_requested` |
| `mentoring_side` | `tutor`, `learner` |
| `appointment_status` | `proposed`, `confirmed`, `declined`, `cancelled` |

Les 8 catégories de cours de la maquette (`Data Science`, `Développement web`, etc.) sont stockées en `text` avec une contrainte `CHECK` : en ajouter une demande une migration, ce qui est voulu en v1.

---

## Identité

### `users`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire, UUID v7 |
| `email` | `citext` | non | | Unique |
| `email_verified_at` | `timestamptz` | oui | | Nul tant que l'e-mail n'est pas vérifié |
| `password_hash` | `text` | non | | Argon2id |
| `first_name`, `last_name` | `text` | non | | 1 à 80 caractères |
| `role` | `user_role` | non | `learner` | Modifiable uniquement par un admin |
| `status` | `user_status` | non | `active` | |
| `bio` | `text` | non | `''` | 500 caractères au plus |
| `location` | `text` | non | `''` | |
| `timezone` | `text` | non | `Europe/Paris` | Nom IANA, validé par l'application |
| `interests` | `text[]` | non | `{}` | 10 éléments au plus |
| `avatar_key` | `text` | oui | | Clé R2 ; sans avatar, initiales côté front |
| `preferences` | `jsonb` | non | voir notes | `{courseUpdates: true, learningReminders: true, mentoring: true, promotions: false, newsletter: false}` |
| `joined_at` | `timestamptz` | non | `now()` | |
| `last_active_at` | `timestamptz` | non | `now()` | Mis à jour au plus une fois par minute |
| `failed_logins` | `smallint` | non | `0` | Échecs de connexion consécutifs |
| `locked_until` | `timestamptz` | oui | | Verrouillage de 15 min après 10 échecs |
| `anonymized_at` | `timestamptz` | oui | | Renseigné à la suppression du compte (RGPD) |

**Index** : unique `email` ; `(role, status)`.
**Anonymisation** : nom remplacé par « Utilisateur supprimé », e-mail par une adresse technique unique, mot de passe et avatar effacés, sessions révoquées. Les paiements restent rattachés (obligation de conservation de 10 ans).

### `sessions`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `token_hash` | `bytea` | non | Empreinte SHA-256 du jeton du cookie ; unique |
| `remember` | `boolean` | non | « Se souvenir de moi » : inactivité tolérée de 30 jours au lieu de 12 h |
| `created_at` | `timestamptz` | non | |
| `last_seen_at` | `timestamptz` | non | Sert à l'expiration glissante de 12 h |
| `expires_at` | `timestamptz` | non | 30 jours au plus après `created_at` |
| `revoked_at` | `timestamptz` | oui | Déconnexion, suspension, changement de rôle ou de mot de passe |
| `ip` | `inet` | oui | |
| `user_agent` | `text` | oui | |

**Index** : unique `token_hash` ; `user_id`. Une tâche quotidienne supprime les sessions expirées depuis plus de 7 jours.

### `email_tokens`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `purpose` | `email_token_purpose` | non | |
| `token_hash` | `bytea` | non | Unique |
| `expires_at` | `timestamptz` | non | 48 h pour `verify`, 1 h pour `reset` |
| `used_at` | `timestamptz` | oui | Usage unique |

---

## Contenu des cours

### `courses`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire |
| `slug` | `text` | non | | Unique ; généré depuis le titre, stable après publication |
| `title` | `text` | non | | 3 à 120 caractères |
| `subtitle` | `text` | non | `''` | |
| `description` | `text` | non | `''` | |
| `category` | `text` | non | | `CHECK` sur les 8 catégories |
| `level` | `course_level` | non | | |
| `tags` | `text[]` | non | `{}` | |
| `objectives` | `text[]` | non | `{}` | |
| `price_cents` | `integer` | oui | | TTC ; nul ou 0 = gratuit ; `CHECK (price_cents >= 0)` |
| `currency` | `char(3)` | non | `EUR` | |
| `stripe_tax_code` | `text` | oui | | Code fiscal Stripe du produit |
| `status` | `course_status` | non | `draft` | |
| `instructor_id` | `uuid` | non | | → `users.id`, `ON DELETE RESTRICT` |
| `cover_key` | `text` | oui | | Clé R2 ; image par défaut sinon |
| `review_note` | `text` | oui | | Motif du dernier refus |
| `revision_requested_at` | `timestamptz` | oui | | Revue facultative d'un cours publié (R11) |
| `rating_avg` | `numeric(2,1)` | oui | | Cache, recalculé à chaque avis visible ajouté, modifié ou masqué |
| `review_count` | `integer` | non | `0` | Cache, avis visibles uniquement |
| `search` | `tsvector` | non | | Mis à jour par trigger (configuration `french` et `unaccent`) sur titre, sous-titre, tags |
| `created_at`, `updated_at` | `timestamptz` | non | `now()` | |
| `published_at` | `timestamptz` | oui | | |
| `scheduled_at` | `timestamptz` | oui | | Publication souhaitée (brouillon, modération) ou planifiée (`scheduled`) ; index partiel `ix_courses_scheduled` |
| `trashed_at` | `timestamptz` | oui | | Dans la corbeille depuis ; restaurable 30 jours ; index partiel `ix_courses_trashed` |

**Index** : unique `slug` ; `(status, category)` ; `instructor_id` ; GIN sur `search` ; `(status, rating_avg desc)` pour le tri par note.

### `modules`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `course_id` | `uuid` | non | → `courses.id`, `ON DELETE CASCADE` |
| `title` | `text` | non | |
| `position` | `integer` | non | Ordre dans le cours, à partir de 0 |

**Contraintes** : unique `(course_id, position)`, différée en fin de transaction pour permettre le réordonnancement ; unique `(id, course_id)` pour la clé étrangère composite de `lessons`.

### `lessons`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire |
| `module_id` | `uuid` | non | | |
| `course_id` | `uuid` | non | | Dénormalisé pour les requêtes de progression |
| `title` | `text` | non | | |
| `type` | `lesson_type` | non | | |
| `access` | `lesson_access` | non | `enrolled` | `public` = lisible sans compte |
| `duration_min` | `integer` | non | | `CHECK (duration_min > 0)` |
| `summary` | `text` | non | `''` | |
| `content` | `jsonb` | non | `[]` | Blocs `heading`, `paragraph`, `list`, `code`, `callout`, `quote`, `divider`, `table`, `image` (clé du stockage), `embed` (YouTube), validés par Pydantic (`catalog/content.py`) ; texte au balisage restreint |
| `video_id` | `uuid` | oui | | → `videos.id`, `ON DELETE SET NULL` ; unique |
| `position` | `integer` | non | | Ordre dans le module |

**Contraintes** :
- clé étrangère composite `(module_id, course_id)` → `modules(id, course_id)`, `ON DELETE CASCADE` : une leçon ne peut pas pointer vers un module d'un autre cours ;
- unique `(module_id, position)`, différée ;
- une leçon `public` ne peut porter qu'une vidéo de niveau `public` (contrôlé par le service, car la règle traverse deux tables).

**Index** : `course_id`.

### `videos`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire |
| `owner_id` | `uuid` | non | | → `users.id`, `ON DELETE RESTRICT` |
| `tier` | `video_tier` | non | | |
| `publish_to_youtube` | `boolean` | non | `false` | Le formateur demande la publication sur la chaîne LearnHub |
| `youtube_id` | `text` | oui | | Renseigné par un admin |
| `storage_key` | `text` | oui | | Fichier MP4 dans R2 |
| `bunny_video_id` | `text` | oui | | v1.1 ; unique |
| `status` | `video_status` | non | `uploading` | |
| `duration_s` | `integer` | oui | | |
| `created_at` | `timestamptz` | non | `now()` | |

**Contrainte `CHECK` selon le niveau** :
- `public` : `youtube_id` renseigné, ou bien `publish_to_youtube` vrai avec `storage_key` renseigné (statut `awaiting_youtube`) ;
- `enrolled` : `storage_key` renseigné ;
- `protected` : `bunny_video_id` renseigné.

Un cours ne peut pas être publié tant qu'une de ses vidéos est en `awaiting_youtube`.

### `quiz_questions`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `lesson_id` | `uuid` | non | → `lessons.id`, `ON DELETE CASCADE` |
| `prompt` | `text` | non | |
| `options` | `jsonb` | non | Tableau de 2 à 6 chaînes |
| `answer_index` | `smallint` | non | **Jamais envoyé au navigateur** ; la correction se fait côté serveur |
| `explanation` | `text` | non | Renvoyée après la réponse |
| `position` | `integer` | non | |

**Contraintes** : unique `(lesson_id, position)` ; `answer_index` compris dans les bornes de `options` (vérifié par le service).

### `resources`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `lesson_id` | `uuid` | non | → `lessons.id`, `ON DELETE CASCADE` |
| `name` | `text` | non | |
| `kind` | `resource_kind` | non | |
| `storage_key` | `text` | oui | Fichier dans R2 |
| `url` | `text` | oui | Lien externe (`https` uniquement) |
| `size_bytes` | `bigint` | oui | |

**Contrainte** : `CHECK ((storage_key IS NULL) <> (url IS NULL))`, une seule des deux colonnes renseignée.

---

## Apprentissage

### `enrollments`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire |
| `user_id` | `uuid` | non | | → `users.id`, `ON DELETE RESTRICT` |
| `course_id` | `uuid` | non | | → `courses.id`, `ON DELETE RESTRICT` |
| `status` | `enrollment_status` | non | `active` | `revoked` après un remboursement |
| `enrolled_at` | `timestamptz` | non | `now()` | |
| `revoked_at` | `timestamptz` | oui | | |
| `last_lesson_id` | `uuid` | oui | | → `lessons.id`, `ON DELETE SET NULL` |
| `last_activity_at` | `timestamptz` | non | `now()` | |
| `completed_at` | `timestamptz` | oui | | Effacé si une leçon est décochée (R6) |
| `credited_lesson_ids` | `uuid[]` | non | `'{}'` | Leçons dont les minutes ont été comptées (R5) : recocher une leçon ne les ajoute pas deux fois |

**Index** : unique `(user_id, course_id)` (une inscription par apprenant et par cours, réactivée en cas de rachat) ; `(course_id, status)`.

### `lesson_progress`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `enrollment_id` | `uuid` | non | → `enrollments.id`, `ON DELETE CASCADE` |
| `lesson_id` | `uuid` | non | → `lessons.id`, **`ON DELETE RESTRICT`** |
| `completed_at` | `timestamptz` | non | |

**Clé primaire** : `(enrollment_id, lesson_id)`. Le `RESTRICT` sur `lesson_id` applique la règle R10 : supprimer une leçon déjà suivie échoue, et l'API répond 409 `lesson_in_use`.
**Progression** (calculée) : `round(count(lesson_progress) / count(lessons du cours) × 100)`.

### `activity_daily`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `day` | `date` | non | Date locale de l'utilisateur au moment de l'activité |
| `minutes` | `integer` | non | `CHECK (minutes >= 0)` |

**Clé primaire** : `(user_id, day)`. Incrémentée par `INSERT … ON CONFLICT DO UPDATE` à la première validation d'une leçon (R5), une seule fois par leçon et par inscription (`enrollments.credited_lesson_ids`). Un changement de fuseau ne réécrit pas les jours passés (R7).

### `certificates`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE RESTRICT` |
| `course_id` | `uuid` | non | → `courses.id`, `ON DELETE RESTRICT` |
| `number` | `bigint` | non | Issu de la séquence `certificate_number_seq` ; unique |
| `code` | `text` | non | `LH-AAAA-NNNNN-XXXXXX` : année d'émission, numéro et suffixe aléatoire de six caractères sans ambiguïté (le numéro seul ne permet pas de deviner un code) ; unique, vérifiable publiquement. Les codes émis sans suffixe restent valables |
| `issued_at` | `timestamptz` | non | |
| `revoked_at` | `timestamptz` | oui | Après un remboursement (R3) |
| `pdf_key` | `text` | oui | PDF généré par le worker, dans R2 |

**Index** : unique `(user_id, course_id)` (un seul certificat par cours, même après un décochage) ; unique `code`.
La séquence remplace le `count + 1` de la maquette, qui pouvait produire deux fois le même code lors de demandes simultanées. La numérotation ne repart pas à zéro chaque année.

### `course_reviews`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `course_id` | `uuid` | non | → `courses.id`, `ON DELETE CASCADE` |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `rating` | `smallint` | non | `CHECK (rating BETWEEN 1 AND 5)` |
| `body` | `text` | non | 0 à 2 000 caractères |
| `created_at`, `updated_at` | `timestamptz` | non | |
| `hidden_at` | `timestamptz` | oui | Masqué par un admin, ou après un remboursement |
| `hidden_by` | `uuid` | oui | → `users.id` ; nul si masqué automatiquement |
| `hidden_reason` | `text` | oui | |

**Index** : unique `(course_id, user_id)` ; `(course_id, created_at desc) WHERE hidden_at IS NULL`.
**Note affichée** : seulement à partir de 3 avis visibles (R12).

---

## Échanges

### `comments`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `lesson_id` | `uuid` | non | → `lessons.id`, `ON DELETE CASCADE` |
| `author_id` | `uuid` | non | → `users.id`, `ON DELETE RESTRICT` |
| `parent_id` | `uuid` | oui | → `comments.id` ; un seul niveau de réponse |
| `body` | `text` | non | 2 à 2 000 caractères |
| `created_at` | `timestamptz` | non | |
| `deleted_at` | `timestamptz` | oui | Suppression logique : « Commentaire supprimé » s'affiche, les réponses restent |

**Index** : `(lesson_id, created_at)`.

### `notifications`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `kind` | `notification_kind` | non | |
| `title` | `text` | non | |
| `message` | `text` | non | 300 caractères au plus |
| `link` | `text` | oui | Chemin interne de l'application |
| `created_at` | `timestamptz` | non | |
| `read_at` | `timestamptz` | oui | |

**Index** : `(user_id, created_at desc)` ; partiel `(user_id) WHERE read_at IS NULL` pour le compteur de non lues. Les notifications lues de plus de 6 mois sont purgées chaque nuit par le worker.

### `learning_reminders`

Rappels d'apprentissage envoyés, pour n'en envoyer qu'un par jour local.

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` ; clé primaire avec `local_day` |
| `local_day` | `date` | non | Jour dans le fuseau de l'utilisateur |
| `kind` | `text` | non | `streak` ou `inactive` |
| `sent_at` | `timestamptz` | non | |

---

## Accompagnement

Lien entre un formateur (tuteur) et un apprenant (élève), devoirs, rendus, rendez-vous et messages. Migrations `0021_mentoring`, `0022_appointments` et `0023_messages`.

### `mentorships`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `tutor_id` | `uuid` | non | → `users.id`, `ON DELETE RESTRICT` |
| `learner_id` | `uuid` | non | → `users.id`, `ON DELETE RESTRICT` ; différent de `tutor_id` |
| `status` | `mentorship_status` | non | `pending` par défaut |
| `goal` | `text` | non | 200 caractères au plus |
| `created_at` | `timestamptz` | non | |
| `accepted_at` | `timestamptz` | oui | Acceptation, et attestation de majorité de l'élève |
| `ended_at` | `timestamptz` | oui | Renseigné si et seulement si `ended` |
| `ended_by` | `uuid` | oui | → `users.id`, `ON DELETE SET NULL` ; nul pour une fermeture automatique |
| `tutor_read_at`, `learner_read_at` | `timestamptz` | oui | Messagerie : date du dernier message lu par chacun |

**Index** : unique partiel `(tutor_id, learner_id) WHERE status <> 'ended'` (un seul lien ouvert par couple) ; `(tutor_id, status)` ; `(learner_id, status)`.

### `assignments`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `mentorship_id` | `uuid` | non | → `mentorships.id`, `ON DELETE CASCADE` |
| `course_id` | `uuid` | oui | → `courses.id`, `ON DELETE SET NULL` |
| `lesson_id` | `uuid` | oui | → `lessons.id`, `ON DELETE SET NULL` : un devoir ne bloque jamais la suppression d'une leçon |
| `kind` | `assignment_kind` | non | |
| `title` | `text` | non | 3 à 120 caractères |
| `instructions` | `text` | non | 5 000 caractères au plus |
| `due_on` | `date` | oui | Jour local de l'élève, inclus ; le retard est calculé |
| `status` | `assignment_status` | non | `todo` par défaut ; seulement `todo` ou `done` pour `check` |
| `created_at`, `updated_at` | `timestamptz` | non | |
| `done_at` | `timestamptz` | oui | Renseigné si et seulement si `done` |

**Index** : `(mentorship_id, status, due_on)` ; `course_id` ; `lesson_id`.

### `assignment_submissions`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `assignment_id` | `uuid` | non | → `assignments.id`, `ON DELETE CASCADE` |
| `body` | `text` | non | 1 à 5 000 caractères |
| `link` | `text` | oui | `https://` seulement |
| `created_at` | `timestamptz` | non | |
| `decision` | `submission_decision` | oui | Nul tant que le travail n'est pas corrigé |
| `feedback` | `text` | non | 5 000 caractères au plus ; obligatoire pour une reprise |
| `reviewed_at` | `timestamptz` | oui | Renseigné avec `decision` |

**Index** : `assignment_id` ; unique partiel `(assignment_id) WHERE reviewed_at IS NULL` (un seul rendu à corriger).

### `appointments`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `mentorship_id` | `uuid` | non | → `mentorships.id`, `ON DELETE CASCADE` |
| `proposed_by` | `mentoring_side` | non | `tutor` ou `learner` : l'autre personne répond |
| `title` | `text` | non | 3 à 120 caractères |
| `starts_at` | `timestamptz` | non | |
| `duration_minutes` | `integer` | non | 15 à 180 |
| `meeting_url` | `text` | oui | `https://` seulement |
| `status` | `appointment_status` | non | `proposed` par défaut, puis `confirmed`, `declined` ou `cancelled` |
| `created_at`, `updated_at` | `timestamptz` | non | |

**Index** : `(mentorship_id, starts_at)` ; `(status, starts_at)` pour les rappels.

### `mentoring_reminders`

Rappels de la veille envoyés, au plus un par jour local et par personne.

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `user_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` ; clé primaire avec `local_day` |
| `local_day` | `date` | non | Jour d'envoi, dans le fuseau de la personne |
| `sent_at` | `timestamptz` | non | |

### `mentorship_messages`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `mentorship_id` | `uuid` | non | → `mentorships.id`, `ON DELETE CASCADE` |
| `sender` | `mentoring_side` | non | `tutor` ou `learner` |
| `body` | `text` | non | 2 000 caractères au plus ; vide si et seulement si le message a été retiré |
| `created_at` | `timestamptz` | non | |
| `removed_by` | `message_removal` | oui | `author` ou `moderation` |

**Index** : `(mentorship_id, created_at, id)`.

### `message_reports`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `message_id` | `uuid` | non | → `mentorship_messages.id`, `ON DELETE CASCADE` ; unique |
| `reason` | `text` | non | 5 à 500 caractères |
| `message_body` | `text` | non | Copie du texte au moment du signalement |
| `created_at` | `timestamptz` | non | |
| `status` | `report_status` | non | `open` par défaut, puis `removed` ou `dismissed` |
| `resolved_at` | `timestamptz` | oui | Renseigné si et seulement si le signalement est traité |
| `resolved_by` | `uuid` | oui | → `users.id`, `ON DELETE SET NULL` |

**Index** : `message_id` (unique) ; `(status, created_at)`.

**Suppression de compte** : les liens de l'élève disparaissent avec devoirs, rendus, rendez-vous, messages et signalements ; ceux du tuteur sont fermés et restent lisibles par l'élève.

**Conservation** : un lien terminé est effacé 12 mois après sa fin, avec ses devoirs, ses rendus, ses rendez-vous, ses messages et leurs signalements (tâche nocturne du worker).

---

## Argent et traçabilité

### `payments`

| Colonne | Type | Null | Défaut | Notes |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | non | | Clé primaire |
| `user_id` | `uuid` | non | | → `users.id`, `ON DELETE RESTRICT` |
| `course_id` | `uuid` | non | | → `courses.id`, `ON DELETE RESTRICT` |
| `amount_cents` | `integer` | non | | Montant TTC payé ; `CHECK (amount_cents >= 0)` |
| `tax_cents` | `integer` | non | `0` | TVA calculée par Stripe Tax ; `CHECK (tax_cents BETWEEN 0 AND amount_cents)` |
| `currency` | `char(3)` | non | `EUR` | |
| `country` | `char(2)` | oui | | Pays de facturation (code ISO) |
| `status` | `payment_status` | non | `pending` | |
| `stripe_session_id` | `text` | non | | Unique : rend le webhook idempotent |
| `stripe_payment_intent_id` | `text` | oui | | Unique ; sert au remboursement |
| `withdrawal_waived_at` | `timestamptz` | non | | Date de la renonciation au délai de rétractation |
| `created_at` | `timestamptz` | non | `now()` | Ouverture du paiement ; purge des `pending` après 48 h |
| `paid_at` | `timestamptz` | oui | | `CHECK (status <> 'paid' OR paid_at IS NOT NULL)` |
| `refunded_at` | `timestamptz` | oui | | `CHECK (status <> 'refunded' OR refunded_at IS NOT NULL)` |
| `refund_requested_at` | `timestamptz` | oui | | Remboursement demandé à Stripe par un admin, en attente du webhook |

**Index** : unique `stripe_session_id` ; unique `stripe_payment_intent_id` ; `(course_id, paid_at)` pour les rapports ; `user_id`.
**Revenu hors taxes** (calculé) : `amount_cents − tax_cents`. Par mois, en trésorerie : hors taxes des paiements encaissés (`paid_at`) moins celui des paiements remboursés (`refunded_at`) dans le mois ; c'est la base du reversement mensuel aux formateurs. En total : paiements encore `paid`. Conservation : 10 ans.

### `audit_log`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `actor_id` | `uuid` | oui | → `users.id` ; nul pour une action système (webhook) |
| `action` | `text` | non | Par exemple `course.publish`, `user.suspend`, `payment.refund` |
| `target_type` | `text` | non | |
| `target_id` | `uuid` | non | |
| `details` | `jsonb` | non | Valeurs avant et après, motif |
| `created_at` | `timestamptz` | non | |

**Ajout seul** : le rôle applicatif n'a pas les droits `UPDATE` ni `DELETE` sur cette table. **Index** : `(target_type, target_id)` ; `created_at`. Conservation : 12 mois.

### `media_uploads`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | non | Clé primaire |
| `owner_id` | `uuid` | non | → `users.id`, `ON DELETE CASCADE` |
| `storage_key` | `text` | non | Unique |
| `content_type` | `text` | non | Vérifié sur la signature du fichier à la finalisation |
| `size_bytes` | `bigint` | oui | Limites : image 5 Mo, PDF 50 Mo, vidéo 4 Go |
| `status` | `upload_status` | non | `pending` à la création de l'URL, `ready` après vérification |
| `created_at` | `timestamptz` | non | |

Une tâche quotidienne supprime de R2 et de la table les dépôts restés `pending` plus de 24 h.

### `storage_garbage`

| Colonne | Type | Null | Notes |
| --- | --- | --- | --- |
| `key` | `text` | non | Clé primaire : fichier remplacé ou retiré (photo, couverture, ressource) |
| `discarded_at` | `timestamptz` | non | `now()`, indexé |

Écrite dans la transaction qui retire le fichier. La tâche de nuit efface du stockage les fichiers notés depuis plus de 24 h (durée des URL signées des images), sauf ceux encore référencés par `users.avatar_key`, `courses.cover_key`, `resources.storage_key`, `videos.storage_key` ou une image du contenu d'une leçon (un cours dupliqué partage les fichiers de l'original) ; un échec laisse la ligne pour la nuit suivante.

---

## Correspondance avec la maquette

| Maquette (`src/domain/types.ts`) | Modèle v1 |
| --- | --- |
| Identifiants textuels (`react-typescript`, `u-marie`) | UUID v7, plus `courses.slug` |
| `Course.moduleIds`, `Module.lessonIds` | Colonnes `position` sur `modules` et `lessons` |
| `Enrollment.completedLessonIds` | Table `lesson_progress` |
| `Course.priceEur` (nombre décimal) | `courses.price_cents` (entier, TTC) |
| `Course.rating`, `Course.reviewCount` figés | Cache calculé depuis `course_reviews` |
| `Lesson.quiz[].answerIndex` envoyé au navigateur | Reste en base ; correction côté serveur |
| `User.avatarDataUrl`, `Course.coverUrl` en data URL | Clés R2 (`avatar_key`, `cover_key`) |
| `Certificate.code` calculé avec `count + 1` | Séquence `certificate_number_seq` |
| `ActivityEntry.date` sans fuseau | `activity_daily.day` dans le fuseau de l'utilisateur |
| `Payment.amountEur` | `payments.amount_cents` et `tax_cents` |
| Absent | `sessions`, `email_tokens`, `videos`, `course_reviews`, `audit_log`, `media_uploads` |

## Ordre des migrations initiales

1. Extensions `citext` et `unaccent`, types énumérés, séquence `certificate_number_seq`
2. `users`, `sessions`, `email_tokens` (jalon J1)
3. `courses`, `modules`, `videos`, `lessons`, `quiz_questions`, `resources`, `media_uploads`, trigger de recherche (jalon J1)
4. `enrollments`, `lesson_progress`, `activity_daily`, `certificates`, `course_reviews`, `comments`, `notifications`, `learning_reminders` (jalon J2)
5. `audit_log` (jalon J3)
6. `payments` (jalon J4)
7. Tables de procrastinate : schéma du paquet installé, appliqué par la migration `0010_procrastinate`

Chaque migration est testée en CI par `alembic upgrade` puis `downgrade` sur une base peuplée, et appliquée sur la branche Neon de la pull request.
