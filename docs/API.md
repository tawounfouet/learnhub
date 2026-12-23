# LearnHub - API REST v1

> Version du 8 décembre 2026. Le contrat qui fait foi est le fichier `openapi.json` généré par FastAPI ; ce document en donne la conception. Voir aussi [`DATA_MODEL.md`](./DATA_MODEL.md), [`STACK.md`](./STACK.md) et [`ROADMAP.md`](./ROADMAP.md).

## En bref

- **105 endpoints** sous `/api/v1` (supervision et webhook compris), répartis en 6 domaines.
- Chacune des **34 fonctions** de `src/data/api.ts` (maquette) a son équivalent ; la colonne « Remplace » l'indique.
- Le front utilise un **client TypeScript généré** depuis `openapi.json` ; les noms de champs restent ceux des types de la maquette.

| Domaine | Endpoints | Jalon |
| --- | --- | --- |
| [Authentification et compte](#1-authentification-et-compte) | 12 | J1 |
| [Catalogue et contenu](#2-catalogue-et-contenu) | 11 | J1, J2 |
| [Apprentissage](#3-apprentissage-certificats-et-notifications) | 14 | J2, J4 |
| [Formateur](#4-formateur) | 17 | J3, J4, v1.1 |
| [Administration](#5-administration) | 12 | J3, J4 |
| [Accompagnement](#6-accompagnement) | 38 | après la v1 |

---

## Conventions

### Format

- Requêtes et réponses en JSON (`application/json`), champs en `camelCase`.
- Dates en ISO 8601 UTC (`2027-01-04T09:30:00Z`) ; jours locaux en `YYYY-MM-DD`.
- Montants en centimes, entiers (`priceCents: 4900` = 49,00 €), toujours TTC.
- Identifiants : UUID v7 en texte. Les cours acceptent aussi leur `slug` en lecture.

### Authentification

- Session par cookie `lh_session` en local et `__Host-lh_session` en environnement exposé (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, sans `Domain`), posé par `POST /auth/login`.
- Un administrateur doit valider un TOTP ou un code de secours avant que son rôle soit accepté côté serveur. La session en attente expire après 10 minutes.
- Toute requête qui modifie des données (`POST`, `PUT`, `PATCH`, `DELETE`) envoie l'en-tête **`X-CSRF-Token`**, dont la valeur est renvoyée par `GET /me` et par `POST /auth/login`. L'en-tête `Origin` est aussi vérifié.
- Exceptions : les webhooks (`/webhooks/*`), authentifiés par signature.

### Niveaux d'accès

| Niveau | Signification |
| --- | --- |
| public | Aucune session nécessaire |
| connecté | Session valide, compte actif |
| vérifié | Connecté **et** e-mail vérifié |
| inscrit actif | Inscription `active` au cours concerné |
| propriétaire | La ressource appartient à l'utilisateur |
| formateur du cours | Le cours appartient au formateur connecté |
| admin | Rôle `admin` |

Une ressource à laquelle l'utilisateur n'a pas droit répond **404** et non 403, pour ne pas en révéler l'existence.

### Pagination

Listes paginées par curseur : `?limit=20&cursor=…` (20 par défaut, 50 au maximum).

```json
{ "items": [ ... ], "nextCursor": "eyJpZCI6Ij..." }
```

`nextCursor` vaut `null` sur la dernière page.

### Idempotence

L'en-tête `Idempotency-Key` (UUID choisi par le client) est accepté sur `POST /courses/{id}/enrollments` et `POST /courses/{id}/checkout`. Rejouer la même clé dans les 24 h renvoie la première réponse.

### Erreurs

Format RFC 9457 (`application/problem+json`) :

```json
{
  "type": "https://learnhub.example/errors/validation_error",
  "title": "Données invalides",
  "status": 422,
  "code": "validation_error",
  "detail": "Ajoutez au moins une leçon avant de soumettre le cours.",
  "errors": [{ "field": "modules", "message": "Au moins une leçon est requise." }]
}
```

| Code | Statut | Cas |
| --- | --- | --- |
| `unauthenticated` | 401 | Pas de session, ou session expirée |
| `invalid_credentials` | 401 | E-mail ou mot de passe incorrect |
| `invalid_password` | 403 | Mot de passe de confirmation incorrect ; la session reste ouverte |
| `account_suspended` | 401 | Compte suspendu |
| `csrf_failed` | 403 | En-tête `X-CSRF-Token` absent ou invalide |
| `email_not_verified` | 403 | Action réservée aux comptes vérifiés |
| `forbidden` | 403 | Rôle insuffisant sur une ressource dont l'existence est publique |
| `not_found` | 404 | Ressource absente ou non accessible |
| `payment_required` | 402 | Inscription directe à un cours payant |
| `conflict` | 409 | Conflit générique (e-mail déjà utilisé, etc.) |
| `lesson_in_use` | 409 | Suppression d'une leçon déjà suivie (R10) |
| `course_in_review` | 409 | Modification d'un cours en cours de modération |
| `youtube_pending` | 409 | Publication d'un cours dont une vidéo attend son identifiant YouTube |
| `last_admin` | 409 | Rétrograder, suspendre ou supprimer le dernier admin actif |
| `validation_error` | 422 | Corps ou paramètres invalides, détail par champ |
| `withdrawal_waiver_required` | 422 | Paiement sans renonciation au délai de rétractation |
| `invalid_signature` | 400 | Signature de webhook absente, fausse ou trop ancienne |
| `payment_provider_error` | 502 | Stripe injoignable ou en erreur |
| `payments_unavailable` | 503 | Paiement en ligne non configuré (aperçu sans clés Stripe) |
| `unsupported_media` | 415 | Type ou taille de fichier refusé |
| `rate_limited` | 429 | Limite de débit dépassée (en-tête `Retry-After`) |
| `storage_unavailable` | 503 | Stockage des médias non configuré (développement sans s3rver) |

### Limites de débit

| Route | Limite |
| --- | --- |
| `POST /auth/login` | 10 par minute et par IP ; verrouillage temporaire après 10 échecs sur un compte |
| `POST /auth/register`, `/auth/password/forgot` | 5 par heure et par IP |
| `POST /auth/verify-email/resend` | 3 par heure et par compte |
| Toutes les autres routes | 120 par minute et par session |

---

## Schémas communs

Notation TypeScript, identique au client généré. Les champs facultatifs portent `?`.

```ts
type Role = "learner" | "instructor" | "admin";
type CourseStatus = "draft" | "review" | "published" | "archived";
type CourseLevel = "beginner" | "intermediate" | "advanced";
type LessonType = "video" | "reading" | "quiz" | "exercise";
type LessonAccess = "public" | "enrolled";
type VideoTier = "public" | "enrolled" | "protected";

interface PublicUser {
  id: string;
  firstName: string;
  lastName: string;
  role: Role;
  bio: string;
  avatarUrl?: string;          // URL R2 pré-signée
}

interface Me extends PublicUser {
  email: string;
  emailVerified: boolean;
  status: "active" | "suspended";
  location: string;
  timezone: string;            // IANA, ex. "Europe/Paris"
  interests: string[];
  preferences: { courseUpdates: boolean; learningReminders: boolean; mentoring: boolean; promotions: boolean; newsletter: boolean };
  joinedAt: string;
  csrfToken: string;
}

interface Course {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  level: CourseLevel;
  tags: string[];
  objectives: string[];
  priceCents: number | null;   // null ou 0 : gratuit ; TTC
  currency: "EUR";
  status: CourseStatus;
  coverUrl: string;
  rating: number | null;       // null sous 3 avis visibles
  reviewCount: number;
  publishedAt?: string;
}

interface CourseSummary {
  course: Course;
  instructor: PublicUser;
  lessonCount: number;
  durationMin: number;
  learnerCount: number;
}

interface LearnerProgress {
  enrollment?: { id: string; status: "active" | "revoked"; enrolledAt: string; completedAt?: string; lastLessonId?: string };
  progress: number;            // 0 à 100
  completed: number;           // leçons terminées
  nextLessonId?: string;
}

interface LessonOutline {
  id: string;
  title: string;
  type: LessonType;
  access: LessonAccess;
  durationMin: number;
  completed: boolean;          // false si non connecté
}

interface CourseDetail extends CourseSummary, LearnerProgress {
  modules: { id: string; title: string; durationMin: number; lessons: LessonOutline[] }[];
  lessonIds: string[];
}

interface Lesson extends LessonOutline {
  courseId: string;
  moduleId: string;
  summary: string;
  content: ContentBlock[];     // heading | paragraph | list | code | callout
  quiz: { id: string; prompt: string; options: string[] }[];   // sans answerIndex
  resources: { id: string; name: string; kind: "pdf" | "zip" | "link"; url: string; sizeBytes?: number }[];
  video?: { tier: VideoTier; durationS?: number };
  prevLessonId?: string;
  nextLessonId?: string;
}

interface Page<T> { items: T[]; nextCursor: string | null }
```

---

## 1. Authentification et compte

| Méthode et chemin | Accès | Remplace | Succès |
| --- | --- | --- | --- |
| `GET /auth/captcha` | public | - | 200 |
| `POST /auth/register` | public | - | 202 |
| `POST /auth/login` | public | `DemoSession` | 200 |
| `POST /auth/logout` | connecté | `clearDemoRole` | 204 |
| `POST /auth/mfa/enroll` | admin en attente | - | 200 |
| `POST /auth/mfa/enroll/confirm` | admin en attente | - | 200 |
| `POST /auth/mfa/verify` | admin en attente | - | 200 |
| `POST /auth/mfa/recovery-codes` | admin MFA | - | 200 |
| `POST /auth/verify-email` | public | - | 204 |
| `POST /auth/verify-email/resend` | connecté | - | 202 |
| `POST /auth/password/forgot` | public | - | 202 |
| `POST /auth/password/reset` | public | - | 204 |
| `GET /me` | connecté | `getUser` | 200 |
| `PATCH /me` | connecté | `updateProfile` | 200 |
| `PUT /me/preferences` | connecté | `updatePreferences` | 200 |
| `PUT /me/password` | connecté | - | 204 |
| `GET /me/sessions` | connecté | - | 200 |
| `DELETE /me/sessions` | connecté | - | 204 |
| `DELETE /me/sessions/{id}` | connecté | - | 204 |
| `GET /me/export` | connecté | - | 200 |
| `DELETE /me` | connecté | - | 204 |

### `GET /auth/captcha`

Réglages publics du widget Friendly Captcha de l'inscription. Un même build du front sert la recette et la production, la clé de site vient donc de l'API.

```ts
// Réponse 200 ; sitekey nul : pas de contrôle (développement, tests, aperçus)
{ sitekey: string | null; endpoint: "eu" | "global" }
```

### `POST /auth/register`

Accepte une demande de compte `learner`. La réponse reste identique si l'adresse existe déjà afin de ne pas révéler les comptes. Un nouveau compte reçoit l'e-mail de vérification, puis se connecte séparément.

```ts
// Requête
{ firstName: string; lastName: string; email: string; password: string;  // 12 caractères au moins
  timezone: string; captchaToken: string | null }  // jeton du widget, exigé quand GET /auth/captcha donne une clé
// Réponse 202, sans cookie : { accepted: true }
```

Erreurs : `validation_error` (mot de passe trop court ou trop courant, fuseau inconnu, CAPTCHA refusé), `rate_limited`.

### `POST /auth/login`

```ts
// Requête
{ email: string; password: string; rememberMe?: boolean }
// Réponse 200 : Me (cookie de session posé)
```

Erreurs : `invalid_credentials`, `account_suspended`, `rate_limited`.

Pour un administrateur, la réponse `Me` indique `mfaEnrollmentRequired` ou `mfaRequired`. Tant que l'un de ces champs vaut `true`, seules les routes MFA, `GET /me` et la déconnexion acceptent la session.

### MFA administrateur

- `POST /auth/mfa/enroll` crée un secret TOTP chiffré et renvoie le secret ainsi que l'URI `otpauth`.
- `POST /auth/mfa/enroll/confirm` vérifie le premier code, active le MFA et renvoie 10 codes de secours une seule fois.
- `POST /auth/mfa/verify` accepte un TOTP ou un code de secours. Un code de secours consommé ne peut plus être rejoué.
- `POST /auth/mfa/recovery-codes` exige un TOTP et remplace tous les codes de secours précédents.

### `POST /auth/logout`

Révoque la session courante et efface le cookie. Réponse 204.

### `POST /auth/verify-email`

```ts
// Requête
{ token: string }   // reçu par e-mail, valable 48 h, usage unique
```

Erreurs : `validation_error` (jeton invalide, expiré ou déjà utilisé).

### `POST /auth/verify-email/resend`

Renvoie l'e-mail de vérification. Réponse 202. Erreurs : `rate_limited`.

### `POST /auth/password/forgot`

```ts
{ email: string }
```

Réponse 202 **identique que le compte existe ou non**, pour ne pas révéler les adresses inscrites.

### `POST /auth/password/reset`

```ts
{ token: string; password: string }   // jeton valable 1 h
```

Change le mot de passe et **révoque toutes les sessions** du compte. Erreurs : `validation_error`.

### `GET /me`

Réponse 200 : `Me`. Sert aussi à récupérer le `csrfToken` au chargement de l'application.

### `PATCH /me`

```ts
// Requête, tous les champs facultatifs
{ firstName?: string; lastName?: string; bio?: string; location?: string;
  interests?: string[]; timezone?: string;
  avatarUploadId?: string | null }   // dépôt finalisé via POST /uploads ; null retire l'avatar
// Réponse 200 : Me
```

### `PUT /me/preferences`

```ts
{ courseUpdates: boolean; learningReminders: boolean; mentoring?: boolean; promotions: boolean; newsletter: boolean }
// Réponse 200 : Me
```

`mentoring` absent : préférence inchangée.

### Mot de passe et sessions

`PUT /me/password` vérifie le mot de passe actuel, applique la politique complète au nouveau mot de passe, conserve la session courante et révoque toutes les autres.

`GET /me/sessions` ne retourne que les sessions encore actives. `DELETE /me/sessions` révoque toutes les autres sessions. `DELETE /me/sessions/{id}` peut aussi cibler la session courante, auquel cas le cookie est effacé et l'utilisateur est déconnecté.

### `GET /me/export`

Réponse 200 : export JSON de toutes les données personnelles (profil, inscriptions, progression, avis, commentaires, paiements, notifications). Droit d'accès RGPD.

### `DELETE /me`

```ts
{ password: string }   // confirmation
```

Anonymise le compte (voir `DATA_MODEL.md`) et révoque toutes les sessions. Erreurs : `invalid_password` (403 et non 401 : la session reste valide), `last_admin`, `rate_limited` (5 essais par 15 minutes).

---

## 2. Catalogue et contenu

| Méthode et chemin | Accès | Remplace | Succès |
| --- | --- | --- | --- |
| `GET /courses` | public | `listCatalog` | 200 |
| `GET /courses/{idOrSlug}` | public | `getCourseDetail` | 200 |
| `GET /courses/{id}/lessons/{lessonId}` | public si la leçon est publique ; sinon inscrit actif, formateur du cours, admin | `LessonPlayer` | 200 |
| `POST /lessons/{id}/playback` | mêmes règles que la leçon | - | 200 |
| `POST /lessons/{id}/quiz-attempts` | inscrit actif | correction côté client | 200 |
| `GET /lessons/{id}/comments` | inscrit actif, formateur du cours, admin | `listComments` | 200 |
| `POST /lessons/{id}/comments` | vérifié, inscrit actif ou formateur du cours | `addComment` | 201 |
| `DELETE /comments/{id}` | auteur, formateur du cours, admin | `deleteComment` | 204 |
| `GET /courses/{id}/reviews` | public | `listReviews` | 200 |
| `PUT /courses/{id}/reviews/me` | vérifié, inscrit actif | `saveMyReview` | 200 |
| `DELETE /courses/{id}/reviews/me` | auteur | `deleteMyReview` | 204 |

### `GET /courses`

Cours publiés uniquement.

| Paramètre | Type | Description |
| --- | --- | --- |
| `q` | texte | Recherche plein texte (titre, sous-titre, tags), insensible aux accents |
| `category` | texte | Une des 8 catégories |
| `level` | `CourseLevel` | |
| `free` | booléen | Cours gratuits uniquement |
| `minRating` | 1 à 5 | Note moyenne minimale |
| `sort` | `popular` \| `recent` \| `rating` \| `price_asc` \| `price_desc` | `popular` par défaut |
| `limit`, `cursor` | | Pagination |

Réponse 200 : `Page<CourseSummary & LearnerProgress>` (la progression est vide si l'appelant n'est pas connecté).

### `GET /courses/{idOrSlug}`

Réponse 200 : `CourseDetail`. Les leçons n'ont pas de contenu ; leur champ `access` signale celles visibles sans compte. Un cours non publié n'est visible que par son formateur, un admin et ses inscrits (R1).

### `GET /courses/{id}/lessons/{lessonId}`

Réponse 200 : `Lesson`. Pour un utilisateur inscrit, l'appel met aussi à jour la dernière leçon ouverte (remplace `setLastLesson`, voir aussi la section 3).

Erreurs : `unauthenticated` (leçon réservée, appelant non connecté), `forbidden` (connecté mais non inscrit), `not_found` (cours non visible, ou leçon d'un autre cours).

### `POST /lessons/{id}/playback`

Renvoie de quoi lire la vidéo, selon son niveau.

```ts
// Réponse 200
| { tier: "public"; youtubeId: string }
| { tier: "enrolled"; url: string; expiresAt: string }                   // URL R2 pré-signée, 2 h
| { tier: "protected"; playlistUrl: string; drmToken: string; expiresAt: string }   // v1.1, Bunny, 2 h
```

Le niveau de la vidéo s'ajoute à celui de la leçon : une leçon publique peut porter une vidéo réservée aux inscrits.

Erreurs : `unauthenticated` ou `forbidden` (vidéo réservée aux inscrits), `not_found` (pas de vidéo, pas d'accès à la leçon, ou fichier pas encore lisible : URL R2 signées au jalon J4).

### `POST /lessons/{id}/quiz-attempts`

```ts
// Requête
{ answers: { questionId: string; optionIndex: number }[] }
// Réponse 200
{ score: number; total: number;
  results: { questionId: string; correct: boolean; answerIndex: number; explanation: string }[] }
```

La bonne réponse n'est révélée qu'ici, après la tentative. Accès : inscrit actif, formateur du cours ou admin. Une question sans réponse compte comme fausse ; une question d'une autre leçon donne `validation_error`.

### `GET /lessons/{id}/comments`

Réponse 200 : `Page<{ id: string; author: PublicUser; body: string; createdAt: string; parentId?: string; deleted: boolean }>`, du plus ancien au plus récent. Un commentaire supprimé garde sa place, avec `body` vide et `deleted: true`.

### `POST /lessons/{id}/comments`

```ts
{ body: string; parentId?: string }   // 2 à 2 000 caractères ; un seul niveau de réponse
// Réponse 201 : le commentaire créé
```

Erreurs : `email_not_verified`, `forbidden` (ni inscrit actif ni formateur du cours ; l'admin modère sans publier), `validation_error` (réponse à une réponse, ou parent d'une autre leçon), `rate_limited` (20 commentaires par 10 minutes).

### `DELETE /comments/{id}`

Suppression logique, idempotente : le fil des réponses reste lisible. Réponse 204 ; `not_found` pour qui n'a pas le droit de supprimer.

### `GET /courses/{id}/reviews`

```ts
// Réponse 200
{ rating: number | null; reviewCount: number;
  distribution: { 1: number; 2: number; 3: number; 4: number; 5: number };
  items: { id: string; author: PublicUser; rating: number; body: string; createdAt: string; updatedAt: string }[];
  nextCursor: string | null;
  mine?: Review }   // l'avis de l'utilisateur connecté, s'il existe
```

Avis visibles uniquement, les plus récents d'abord. `rating` vaut `null` sous 3 avis visibles (R12) ; la note et `reviewCount` sont recalculés à chaque écriture et recopiés sur le cours (`rating_avg`, `review_count`), arrondis au dixième.

### `PUT /courses/{id}/reviews/me`

```ts
{ rating: 1 | 2 | 3 | 4 | 5; body?: string }   // 2 000 caractères au plus
// Réponse 200 : l'avis créé ou modifié
```

Un avis par apprenant et par cours (R12) : un second envoi modifie le premier. Erreurs : `email_not_verified`, `forbidden` (pas inscrit actif, ou formateur de son propre cours), `rate_limited` (20 écritures par 10 minutes).

### `DELETE /courses/{id}/reviews/me`

Réponse 204.

---

## 3. Apprentissage, certificats et notifications

| Méthode et chemin | Accès | Remplace | Succès |
| --- | --- | --- | --- |
| `POST /courses/{id}/enrollments` | vérifié | `enroll` (gratuit) | 201 ou 200 |
| `POST /courses/{id}/checkout` | vérifié | `enroll` (payant) | 201 |
| `POST /webhooks/stripe` | Stripe (signature) | - | 200 |
| `GET /me/courses` | connecté | `listMyCourses` | 200 |
| `PUT /me/courses/{id}/lessons/{lessonId}/completion` | inscrit actif | `setLessonCompleted` | 200 |
| `PUT /me/courses/{id}/last-lesson` | inscrit actif | `setLastLesson` | 204 |
| `GET /me/dashboard` | connecté | `getLearnerDashboard` | 200 |
| `GET /me/certificates` | connecté | `listCertificates` | 200 |
| `GET /certificates/{id}` | propriétaire, admin | `getCertificate` | 200 |
| `GET /certificates/{id}/pdf` | propriétaire, admin | - | 302 |
| `GET /certificates/verify/{code}` | public | - | 200 |
| `GET /me/notifications` | connecté | `listNotifications` | 200 |
| `POST /notifications/{id}/read` | propriétaire | `markNotificationRead` | 204 |
| `POST /me/notifications/read-all` | connecté | `markAllNotificationsRead` | 204 |

### `POST /courses/{id}/enrollments`

Inscription à un **cours gratuit publié**. Réponse 201 à la création, 200 si l'inscription existe déjà (idempotent, R2).

```ts
// Réponse : { id: string; courseId: string; status: "active"; enrolledAt: string }
```

Erreurs : `payment_required` (cours payant : utiliser `checkout`), `not_found` (cours non publié), `email_not_verified`.

### `POST /courses/{id}/checkout`

```ts
// Requête
{ withdrawalWaiver: true }   // case obligatoire : accès immédiat et renonciation au délai de rétractation
// Réponse 201
{ checkoutUrl: string; sessionId: string }
```

Le front redirige vers `checkoutUrl` (Stripe Checkout, prix saisi TTC : `tax_behavior: inclusive` et Stripe Tax, adresse de facturation demandée pour situer la TVA). **Aucune inscription n'est créée à ce stade** : un paiement `pending` garde le montant attendu et la date de la renonciation. Retour sur `/courses/{slug}?checkout=success` (ou `cancelled`) ; le front interroge `GET /courses/{id}` toutes les 2 secondes, une minute au plus, jusqu'à voir l'inscription active.

Sans clés Stripe en développement et en test, le paiement est **simulé** : `checkoutUrl` vaut `/api/v1/dev/checkout/{sessionId}`, page de l'API qui valide aussitôt l'achat (même code que le webhook, TVA française de 20 % incluse) puis redirige vers le cours. Cette route n'existe pas hors de ce mode. En aperçu sans clés : `payments_unavailable`.

Erreurs : `withdrawal_waiver_required`, `conflict` (déjà inscrit), `validation_error` (cours gratuit : utiliser `enrollments`), `not_found`, `payments_unavailable` (503), `payment_provider_error` (502, Stripe injoignable), `rate_limited` (20 par heure).

### `POST /webhooks/stripe`

Vérifie la signature `Stripe-Signature`, puis traite l'événement de façon idempotente :

| Événement | Effet |
| --- | --- |
| `checkout.session.completed`, `checkout.session.async_payment_succeeded` | Si `payment_status` vaut `paid` : paiement `paid` (montant TTC, TVA, pays et `payment_intent` lus dans la session) et inscription `active` (réactivée après un remboursement) dans la même transaction ; notification « Paiement confirmé » |
| `checkout.session.expired` | Supprime le paiement `pending` de la session |
| `charge.refunded` | Remboursement total seulement (un partiel est ignoré) : paiement `refunded`, inscription `revoked`, certificat révoqué, avis masqué (note recalculée) ; journal `payment.refunded` ; notification à l'apprenant (R3) |

Signature vérifiée avec 5 minutes de tolérance (`invalid_signature`, 400). Répond 200 une fois l'événement traité ; rejouer un événement ne change rien (statut du paiement, verrou de ligne). Une session payée sans paiement local (échec juste après l'ouverture chez Stripe) est recréée d'après ses métadonnées. Les paiements `pending` sont purgés après 48 h par la tâche de nuit.

### `GET /me/courses`

Réponse 200 : `(CourseSummary & LearnerProgress)[]`, inscriptions actives uniquement, la plus récemment suivie en premier.

### `PUT /me/courses/{id}/lessons/{lessonId}/completion`

```ts
// Requête
{ completed: boolean }
// Réponse 200
{ progress: number; completed: number; nextLessonId?: string;
  courseCompleted: boolean;     // vrai seulement à l'instant où le cours vient d'être terminé
  certificateId?: string }
```

Effets (R5, R6) : ajoute les minutes de la leçon au jour local de l'utilisateur à la première validation, une seule fois (décocher puis recocher ne les compte pas de nouveau) ; émet le certificat une seule fois quand toutes les leçons sont terminées. Décocher une leçon efface `completedAt` mais conserve le certificat. Accès : inscrit actif (`forbidden` sinon) ; une leçon d'un autre cours donne `not_found`. Deux validations simultanées ne terminent le cours qu'une fois (verrou sur l'inscription). Le certificat arrive au lot 4 du jalon J2 : d'ici là, `certificateId` est absent.

### `PUT /me/courses/{id}/last-lesson`

```ts
{ lessonId: string }
```

Réponse 204. Gardé pour compatibilité ; `GET /courses/{id}/lessons/{lessonId}` fait déjà ce travail.

### `GET /me/dashboard`

```ts
// Réponse 200
{ overview: { inProgress: number; completed: number; averageProgress: number;
              minutesThisMonth: number; minutesTrend: number | null;
              streak: number;            // jours consécutifs, dans le fuseau de l'utilisateur (R7)
              certificates: number };
  monthlyHours: { month: string; hours: number }[] }  // "AAAA-MM", 6 derniers mois, le plus ancien d'abord
```

Tout est calculé dans le fuseau de l'utilisateur, sur les jours locaux enregistrés (R5, R7). `minutesThisMonth` va du 1er du mois à aujourd'hui ; `minutesTrend` la compare, en %, à la même période du mois précédent (`null` si celle-ci est vide). `averageProgress` porte sur les cours en cours ; `certificates` ne compte pas les certificats révoqués. Le cours à reprendre vient de `GET /me/courses`.

### `GET /me/certificates`

Réponse 200 : `{ id: string; code: string; issuedAt: string; revoked: boolean; course: { id: string; title: string }; instructor: PublicUser; durationMin: number }[]`, le plus récent en premier.

### `GET /certificates/{id}`

Réponse 200 : le certificat, avec le titulaire (`holder`), le cours, la durée totale et l'URL de vérification publique (`verifyUrl`, page `/verify/{code}` du front). Accès : titulaire ou admin ; `not_found` sinon.

### `GET /certificates/{id}/pdf`

Réponse 302 vers une URL R2 pré-signée (10 min). Si le PDF n'est pas encore généré par le worker : 202 avec `Retry-After`.

**En attendant R2 (jalon J4)** : le PDF (A4 paysage) est rendu à la demande et renvoyé directement, en 200 `application/pdf` avec `Content-Disposition: attachment`.

### `GET /certificates/verify/{code}`

```ts
// Réponse 200
{ valid: boolean; revoked: boolean; holderName: string; courseTitle: string; issuedAt: string }
```

Aucune autre donnée personnelle. `not_found` si le code n'existe pas. Le code est insensible à la casse. Format `LH-AAAA-NNNNN-XXXXXX` : le suffixe aléatoire empêche de deviner un code à partir du numéro de séquence. Limite : 30 vérifications par minute et par adresse IP, pour empêcher de lister les titulaires.

### `GET /me/notifications`

Réponse 200 : `Page<{ id: string; kind: "info" | "success" | "warning"; title: string; message: string; link?: string; createdAt: string; read: boolean }>`, plus `unreadCount: number` (toutes les non lues). Les plus récentes d'abord, 50 par page ; `link` est un chemin interne du front.

Événements notifiés (R14) - toujours in-app, par e-mail seulement si la préférence indiquée est active, l'adresse vérifiée et le compte actif :

| Événement | Destinataire | E-mail |
| --- | --- | --- |
| Inscription créée | l'apprenant | non |
| Certificat émis (une seule fois, même après décochage) | l'apprenant | `courseUpdates` |
| Réponse à un commentaire (sauf à soi-même) | l'auteur du commentaire | `courseUpdates` |
| Nouveau commentaire racine | le formateur du cours | non |
| Nouvel avis (pas une modification) | le formateur du cours | non |
| Inscription sur la plateforme | le nouvel utilisateur | non |
| Accompagnement proposé, devoir assigné, travail validé ou à reprendre | l'élève | `mentoring` |
| Travail rendu | le tuteur | `mentoring` |
| Rendez-vous proposé, confirmé, décliné ou annulé | l'autre personne | `mentoring` |
| Lien de visio modifié ou retiré | l'autre personne | non |
| Rendez-vous et devoirs du lendemain (la veille à 18 h) | chaque personne concernée | `mentoring` |
| Nouveau message d'accompagnement (un seul avis avant lecture, sans le texte) | l'autre personne | `mentoring`, un seul pour les messages non lus, aucun si l'auteur a déjà écrit dans les 15 dernières minutes |
| Message signalé | les administrateurs actifs | non |
| Signalement traité ; message retiré par la modération | la personne qui a signalé ; l'auteur | non |
| Proposition acceptée ou refusée, accompagnement terminé | l'autre personne | non |

Les e-mails passent par l'outbox, dans la transaction de l'action. Les rappels d'apprentissage (`learningReminders`) attendent le worker planifié ; les notifications lues depuis plus de 6 mois seront purgées par lui (`purge_old`).

### `POST /notifications/{id}/read` et `POST /me/notifications/read-all`

Réponse 204. `not_found` pour la notification d'un autre utilisateur.

---

## 4. Formateur

Toutes ces routes exigent le rôle `instructor` (ou `admin` pour la lecture).

| Méthode et chemin | Accès | Remplace | Succès |
| --- | --- | --- | --- |
| `GET /instructor/dashboard` | formateur | `getInstructorDashboard` | 200 |
| `GET /instructor/analytics?months=` | formateur | `getInstructorAnalytics` | 200 |
| `GET /instructor/courses` | formateur | `listInstructorCourses` | 200 |
| `POST /instructor/courses` | formateur | `saveCourse` (création) | 201 |
| `GET /instructor/courses/{id}` | formateur du cours | `getCourseDraft` | 200 |
| `PUT /instructor/courses/{id}` | formateur du cours | `saveCourse` (mise à jour) | 200 |
| `POST /instructor/courses/{id}/submit` | formateur du cours | `saveCourse` (statut `review`) | 200 |
| `POST /instructor/courses/{id}/request-review` | formateur du cours | - | 200 |
| `POST /instructor/courses/{id}/duplicate` | formateur du cours | `duplicateCourse` | 201 |
| `POST /instructor/courses/{id}/archive` | formateur du cours | `setCourseArchived(true)` | 200 |
| `POST /instructor/courses/{id}/unarchive` | formateur du cours | `setCourseArchived(false)` | 200 |
| `GET /instructor/students` | formateur | `listInstructorStudents` | 200 |
| `POST /instructor/students/{userId}/messages` | formateur | `sendMessageToLearner` | 202 |
| `POST /uploads` | formateur ; connecté pour l'avatar | - | 201 |
| `POST /uploads/{id}/complete` | auteur du dépôt | - | 200 |
| `POST /instructor/videos` | formateur | - | 201 |
| `GET /studio/lessons/{id}` | formateur du cours ou admin | `getStudioLesson` | 200 |
| `PUT /studio/lessons/{id}` | formateur du cours ou admin | `saveStudioLesson` | 200 |
| `GET /studio/courses` | formateur (ses cours) ou admin (tous) | `listStudioCourses` | 200 |
| `POST /studio/courses/bulk` | formateur du cours ou admin | `bulkStudioCourses` | 200 |
| `GET /studio/lessons` | formateur (ses leçons) ou admin (toutes) | `listStudioLessons` | 200 |
| `POST /studio/lessons/bulk` | formateur du cours ou admin | `bulkStudioLessons` | 200 |
| `GET /studio/search?q=` | formateur ou admin | `studioSearch` | 200 |
| `POST /studio/courses/{id}/publish-now` | formateur du cours ou admin | `publishCourseNow` | 200 |
| `POST /studio/courses/{id}/unschedule` | formateur du cours ou admin | `unscheduleCourse` | 200 |
| `POST /studio/courses/{id}/trash` | formateur du cours ou admin | `trashCourse` | 200 |
| `POST /studio/courses/{id}/restore` | formateur du cours ou admin | `restoreCourse` | 200 |
| `DELETE /studio/courses/{id}` | formateur du cours ou admin | `deleteCourse` | 204 |
| `POST /webhooks/bunny` | Bunny (signature) | - | 200 (v1.1) |

### `GET /instructor/dashboard`

```ts
// Réponse 200 (cours archivés exclus)
{ overview: { totalCourses; publishedCourses; totalLearners; activeLearners;   // actifs : 30 derniers jours
              averageRating: number | null;   // moyenne pondérée par le nombre d'avis visibles
              revenueCents; revenueInPeriodCents; completionRate };
  monthly: { month: "AAAA-MM"; enrollments; completions; revenueCents }[];   // 6 mois, fuseau du formateur
  courses: (CourseSummary & { completionRate; revenueCents; reviewNote? })[];   // cours publiés
  recentComments: { id; body; createdAt; author: PublicUser; lesson: { id; title; courseId } }[] }   // 5 derniers, hors formateur
```

### `GET /instructor/analytics?months=6`

```ts
// Réponse 200
{ monthly: { month: string; enrollments: number; completions: number; revenueCents: number }[];   // hors taxes
  totals: { enrollments: number; completions: number; revenueCents: number };   // sur la période
  distribution: { label: "0–24 %" | "25–49 %" | "50–74 %" | "75–99 %" | "Terminé"; count: number }[];
  perCourse: { id: string; title: string; learners: number; completionRate: number; rating: number | null; revenueCents: number }[] }
```

`months` : 3, 6 ou 12 (`validation_error` sinon). `rating` est nul sous 3 avis visibles (R12). Revenus hors taxes (montant TTC moins la TVA) : par mois, ventes encaissées moins remboursements du mois, comme les rapports de l'admin ; par cours et en total, paiements encore payés.

### `GET /instructor/courses`

Réponse 200 : `(CourseSummary & { completionRate: number; revenueCents: number; reviewNote?: string })[]`, tous statuts.

### `POST /instructor/courses` et `PUT /instructor/courses/{id}`

Le corps décrit le cours complet, modules et leçons compris (même forme que le `CourseDraft` de la maquette). Un élément **avec** `id` est mis à jour, un élément **sans** `id` est créé, un élément existant absent est supprimé. Dans une leçon, `access`, `summary`, `content`, `quiz`, `resources` et `videoId` laissés **absents** gardent leur valeur : l'éditeur actuel n'envoie que titre, type et durée sans rien effacer. `videoId: null` retire la vidéo.

```ts
interface CourseDraft {
  title: string; subtitle: string; description: string;
  category: string; level: CourseLevel; tags: string[]; objectives: string[];
  priceCents: number | null; coverUploadId?: string | null;
  modules: {
    id?: string; title: string;
    lessons: { id?: string; title: string; type: LessonType; access: LessonAccess; durationMin: number;
               summary?: string; content?: ContentBlock[];
               quiz?: { id?: string; prompt: string; options: string[]; answerIndex: number; explanation: string }[];
               resources?: { id?: string; name: string; kind: "pdf" | "zip" | "link"; uploadId?: string; url?: string }[];
               videoId?: string | null }[];
  }[];
}
// Réponse : 201 (création) ou 200 (mise à jour) avec le cours complet, identifiants compris :
// { course: Course; reviewNote: string | null; revisionRequestedAt: string | null;
//   modules: { id; title; lessons: { id; …; quiz: { id; …; answerIndex }[]; resources: { id; name; kind; url?; hasFile }[] }[] }[] }
```

Limites : 30 modules, 50 leçons par module, 50 questions et 20 ressources par leçon, contenu de 100 Ko et 200 blocs par leçon (voir « Blocs de contenu » ci-dessous). Prix TTC de 0 à 999 € ; 0 vaut gratuit. Une ressource nouvelle a un lien `https://` (`url`) ou un fichier déposé (`uploadId`, PDF ou ZIP, de type accordé à `kind`) ; une ressource existante envoyée sans l'un ni l'autre garde sa source ; `resources` absent laisse les ressources inchangées. Une vidéo se retire par `removeVideo: true`.

Règles :
- un cours créé est toujours en `draft` ;
- un cours publié reste publié après modification (R10) ;
- supprimer une leçon déjà suivie par un apprenant : `lesson_in_use` (409), et rien n'est enregistré ;
- modifier un cours en `review` : `course_in_review` (409) ;
- un identifiant de module, de leçon, de question ou de ressource qui n'appartient pas au cours : `validation_error` ;
- le slug est tiré du titre à la création (suffixe `-2`, `-3`… s'il est pris) et ne change plus ensuite.

### `GET /instructor/courses/{id}`

Réponse 200 : le `CourseDraft` complet, avec `status` et `reviewNote` (motif du dernier refus).

### `POST /instructor/courses/{id}/submit`

Passe un brouillon en `review` et notifie les admins (in-app). Réponse 200 : le cours complet, comme `GET`. Erreurs : `validation_error` (aucune leçon), `conflict` (statut autre que `draft`).

### `POST /instructor/courses/{id}/request-review`

Revue facultative d'un cours **publié** : le cours reste en ligne, `revisionRequestedAt` est renseigné et les admins sont notifiés (R11). Erreurs : `conflict` (cours non publié ou revue déjà demandée).

### `POST /instructor/courses/{id}/duplicate`

Réponse 201 : la copie, en `draft`, titre suffixé « (copie) ». Avis, inscriptions et note ne sont pas copiés.

### `POST /instructor/courses/{id}/archive` et `/unarchive`

Archive le cours (hors catalogue, les inscrits gardent l'accès) ou le remet en `draft`. Réponse 200 : le cours complet. Erreurs : `course_in_review`, `conflict` (déjà archivé, ou pas archivé).

Toutes ces routes répondent `not_found` pour le cours d'un autre formateur ; un admin peut lire un brouillon (`GET`), pas le modifier. La duplication copie aussi quiz, ressources et une fiche vidéo par leçon (même fichier).

### `GET /instructor/students`

| Paramètre | Description |
| --- | --- |
| `courseId` | Filtre sur un cours |
| `status` | `active`, `inactive` (aucune activité depuis 30 jours) ou `completed` (R8) |
| `q` | Recherche par nom ou e-mail |

Paramètre supplémentaire : `cursor`. Réponse 200 : `Page<{ enrollmentId: string; user: PublicUser & { email: string }; course: { id: string; title: string }; progress: number; enrolledAt: string; lastActivityAt: string; status: "active" | "inactive" | "completed" }>`, 50 par page, inscriptions actives seulement, les plus récemment actives d'abord. Seuls les cours du formateur appelant sont couverts.

### `POST /instructor/students/{userId}/messages`

```ts
{ body: string }   // 2 à 2 000 caractères
```

Réponse 202 : notification in-app (message abrégé à 300 caractères) et e-mail avec le texte complet si l'apprenant garde `courseUpdates`, envoyé par l'outbox. `not_found` si l'utilisateur n'a d'inscription active à aucun cours du formateur. Limite : 30 messages par heure et par formateur.

### `POST /uploads`

```ts
// Requête
{ purpose: "avatar" | "cover" | "resource" | "video";
  contentType: string; sizeBytes: number; fileName: string }
// Réponse 201
{ uploadId: string;
  url?: string;                                  // dépôt simple : PUT direct vers R2, valable 10 min
  multipart?: { partSize: number; partUrls: string[] } }   // vidéos de plus de 100 Mo
```

| `purpose` | Types acceptés | Taille maximale |
| --- | --- | --- |
| `avatar`, `cover` | JPEG, PNG, WebP | 5 Mo |
| `image` | JPEG, PNG, WebP | 5 Mo |
| `resource` | PDF, ZIP | 50 Mo |
| `video` | MP4 (H.264) | 4 Go |

Seule la photo de profil est ouverte à tous ; les autres usages demandent le rôle formateur ou admin (`forbidden`). Le dépôt simple signe le type et la taille annoncés : le PUT doit porter le même `Content-Type`. En plusieurs parties (parts de 64 Mo, URL valables 6 h), le navigateur garde l'en-tête `ETag` de chaque part (le compartiment l'expose par CORS). Un dépôt non finalisé est supprimé après 24 h par la purge nocturne ; un fichier remplacé ou retiré (photo, couverture, ressource) est effacé du stockage par la même tâche au moins 24 h plus tard, sauf s'il sert encore (un cours dupliqué partage les fichiers de l'original). Limite : 60 dépôts par heure. Erreurs : `unsupported_media`, `forbidden`, `storage_unavailable`, `rate_limited`.

Un dépôt prêt s'utilise une fois, par son `uploadId` : `avatarUploadId` dans `PATCH /me` (`null` retire la photo), `coverUploadId` dans le brouillon d'un cours (`null` : couverture par défaut), `uploadId` d'une ressource de leçon (son type doit correspondre au fichier), ou `POST /instructor/videos`. Un dépôt d'un autre usage ou d'un autre utilisateur est refusé (`validation_error`).

### `POST /uploads/{id}/complete`

```ts
// Requête (dépôt en plusieurs parties uniquement)
{ parts?: { partNumber: number; etag: string }[] }
// Réponse 200
{ uploadId: string; status: "ready"; sizeBytes: number }
```

Vérifie le type réel du fichier (signature, pas l'extension) et sa taille. Idempotent une fois prêt. Erreurs : `not_found` (dépôt d'un autre utilisateur), `validation_error` (fichier absent du stockage), `unsupported_media` (le fichier est supprimé, le dépôt est à recommencer).

### `POST /instructor/videos`

Enregistre une vidéo et renvoie son `videoId`, à placer ensuite sur une leçon.

```ts
// Requête : une des trois formes
| { tier: "enrolled"; uploadId: string }                              // MP4 déjà déposé dans R2
| { tier: "public"; uploadId: string; publishToYoutube: true }        // l'équipe LearnHub la publiera
| { tier: "protected"; fileName: string; sizeBytes: number }          // v1.1
// Réponse 201
{ videoId: string; tier: "enrolled" | "public" | "protected";
  status: "ready" | "awaiting_youtube" | "uploading";
  tusUpload?: { endpoint: string; headers: Record<string, string> } }   // v1.1 : dépôt direct chez Bunny
```

Seul un admin renseigne l'identifiant YouTube, pendant la modération (section 5). La vidéo se place sur une leçon par `videoId` dans le brouillon du cours (absent : inchangée, `null` : retirée) ; le brouillon renvoie `video: { tier, status, youtubeId? }` pour chaque leçon.

### `GET /studio/lessons/{id}` et `PUT /studio/lessons/{id}`

Éditeur de leçon du Studio (`docs/STUDIO.md`, section 4.4) : une leçon seule, sans tout le cours.

```ts
// Réponse 200 (lecture et enregistrement)
{ course: { id; slug; title; status; updatedAt };
  module: { id; title; position };           // position à partir de 1
  lesson: LessonDraft;                       // comme dans GET /instructor/courses/{id} : contenu, quiz avec answerIndex, ressources, vidéo
  position: number;                          // rang dans le module, à partir de 1
  previousLessonId: string | null; nextLessonId: string | null }

// Corps de PUT : celui d'une leçon de PUT /instructor/courses/{id} (id ignoré)
{ title; type; durationMin; access?; summary?; content?: Block[]; quiz?; resources?; videoId?; removeVideo? }
```

Mêmes règles que l'enregistrement du cours : un cours en modération ne se modifie pas (`course_in_review`, 409) ; un cours publié reste publié. Un cours d'un autre formateur répond `not_found` (sauf pour l'admin, voir plus bas).

#### Blocs de contenu

| `type` | Champs | Notes |
| --- | --- | --- |
| `heading` | `text` (1 à 300), `level` : 2 ou 3 (2 par défaut) | |
| `paragraph` | `text` (5 000 au plus) | |
| `list` | `items` (1 à 100, 1 000 caractères chacun), `ordered` (faux par défaut) | |
| `code` | `language` (`[a-z0-9+#.-]`, 30 au plus), `code` (20 000 au plus) | Texte brut, sans balisage |
| `callout` | `text` (1 à 2 000), `variant` : `info`, `tip` ou `warning` | |
| `quote` | `text` (1 à 2 000) | |
| `divider` | - | |
| `table` | `header` (vrai par défaut), `rows` : 1 à 30 lignes de 1 à 8 cellules (500 caractères), même largeur partout | |
| `image` | `alt` (1 à 300, obligatoire), `caption` (300 au plus) ; à l'écriture `uploadId` (dépôt d'usage `image`) ou `key` (image déjà dans la leçon) | À la lecture : `url` signée (24 h) ; `key` seulement pour l'éditeur |
| `embed` | `provider` : `youtube`, `videoId` (11 caractères) | Le front ne charge YouTube qu'au clic |

Le texte des blocs (sauf `code`) accepte un balisage restreint, sans HTML : `**gras**`, `*italique*`, `` `code` `` et `[lien](https://…)` ; `\` échappe un caractère spécial. Seuls les liens `https://` et `mailto:` sont acceptés. Les champs inconnus sont refusés ; les valeurs par défaut sont ajoutées à l'enregistrement. Une image retirée est effacée du stockage par la tâche de nuit, sauf si elle sert encore (cours dupliqué).

### Listes du Studio : `GET /studio/courses` et `GET /studio/lessons`

```ts
// GET /studio/courses?tab=all|published|draft|review|archived&q=&category=&instructorId=&sort=updated|title|learners|created&order=asc|desc&page=1&pageSize=10|25|50|100
{ items: { course: Course; instructor: PublicUser; lessonCount; learnerCount; revenueCents;   // HT, non remboursé
           reviewNote: string | null; revisionRequestedAt: string | null }[];
  total: number;                       // avec tous les filtres
  counts: Record<tab, number>;         // par onglet, avec catégorie et formateur, sans statut ni recherche
  page: number; pageSize: number }

// GET /studio/lessons?tab=all|video|reading|quiz|exercise&q=&courseId=&access=public|enrolled&page=&pageSize=
{ items: { id; title; type; access; durationMin; hasVideo; quizCount;
           course: { id; slug; title; status; updatedAt }; module: { id; title; position }; position }[];
  total; counts: Record<tab, number>; page; pageSize }   // tri : cours (titre), module, leçon
```

Un formateur ne voit que ses cours ; l'admin voit tout et peut filtrer par formateur. `pageSize` hors des valeurs permises : `validation_error` (422).

### Actions groupées : `POST /studio/courses/bulk` et `POST /studio/lessons/bulk`

```ts
// Cours : 1 à 100 identifiants
{ ids: string[]; action: "archive" | "unarchive" | "set_category"; category?: Category }
// Leçons : 1 à 200 identifiants
{ ids: string[]; action: "set_access"; access: "public" | "enrolled" }

// Réponse 200 : chaque élément est traité à part, un échec n'annule pas les autres
{ results: { id; ok: boolean; code: string | null; message: string | null }[]; done: number; failed: number }
```

Codes d'échec par élément : `not_found` (cours d'un autre formateur), `course_in_review`, `validation_error`. Une catégorie inconnue refuse toute la requête (422).

### Recherche globale : `GET /studio/search?q=`

```ts
{ hits: { kind: "course" | "lesson" | "user" | "certificate" | "payment"; id; title; subtitle; href }[] }
```

Deux caractères au moins ; cinq résultats au plus par sorte ; 120 requêtes par minute. Cours et leçons du périmètre ; apprenants du formateur (`href` vers `/studio/students?q=`) ou tous les comptes pour l'admin (`/studio/users?q=`) ; pour l'admin, certificats par début de code (`/verify/{code}`) et paiements par identifiant Stripe commençant par `cs_` ou `pi_` (`/studio/payments?q=`).

### Planification et corbeille (Studio, lot 3)

- `scheduledAt` (avec fuseau, ISO 8601) dans `PUT /instructor/courses/{id}` et à la création : date de publication souhaitée. Absent : inchangée ; `null` : dès la validation. Entre 5 minutes et un an à l'avance (`validation_error`). Refusée sur un cours publié ou archivé ; sur un cours `scheduled`, elle se change mais ne se retire pas (annuler la planification).
- Modération `publish` : si `scheduledAt` est futur, le cours passe à `scheduled` (« Cours validé et planifié ») ; sinon il est publié. `unpublish` s'applique aussi à un cours planifié.
- `publish-now` (cours `scheduled` seulement) et `unschedule` (retour en `draft`, `scheduledAt` effacé) ; sinon `conflict` (409).
- `trash` : brouillon ou archivé seulement (`course_not_trashable`, 409). Un cours à la corbeille se lit mais ne se modifie pas (`course_trashed`, 409, sur le cours, ses leçons, l'archivage, la duplication et les actions groupées). `restore` : `conflict` s'il n'y est pas. `DELETE` : depuis la corbeille seulement (`conflict`), jamais pour un cours qui a eu une inscription, un paiement ou un certificat (`course_has_learners`, 409).
- Listes : onglets `scheduled` et `trash` ; `counts.trash` ; les autres onglets, la liste des leçons et la recherche ignorent la corbeille. Actions groupées des cours : `trash`, `restore`, `delete`.
- `CourseOut` porte `scheduledAt` et `trashedAt`.
- Tâches : `publish_scheduled` toutes les 5 minutes ; la purge de la corbeille (30 jours) dans la tâche de nuit, avant la collecte des fichiers.

### Admin et cours d'un formateur

L'admin lit et modifie un cours d'un formateur avec les mêmes routes (`/instructor/courses/{id}`, `/studio/lessons/{id}`, archivage, duplication, actions groupées). Le cours reste au formateur, la copie d'une duplication aussi. Chaque écriture de l'admin sur le cours d'un autre est journalisée : `course.edit` (avec `lessonId` pour une leçon), `course.archive`, `course.unarchive`.

### `POST /webhooks/bunny` (v1.1)

Vérifie la signature, puis met à jour le statut d'encodage (`processing`, `ready`, `failed`) et la durée de la vidéo protégée.

---

## 5. Administration

Toutes ces routes exigent le rôle `admin`. Chaque action d'écriture ajoute une ligne à `audit_log`.

| Méthode et chemin | Accès | Remplace | Succès |
| --- | --- | --- | --- |
| `GET /admin/dashboard` | admin | `getAdminDashboard` | 200 |
| `GET /admin/reports?months=` | admin | `getAdminReports` | 200 |
| `GET /admin/users` | admin | `listUsers` | 200 |
| `POST /admin/users` | admin | `createUser` | 201 |
| `PATCH /admin/users/{id}` | admin | `setUserRole`, `setUserStatus` | 200 |
| `GET /admin/moderation/courses` | admin | `listModerationCourses` | 200 |
| `POST /admin/courses/{id}/moderation` | admin | `moderateCourse` | 200 |
| `GET /admin/payments` | admin | `listAdminPayments` | 200 |
| `POST /admin/payments/{id}/refund` | admin | `refundPayment` | 202 |
| `GET /admin/reviews` | admin | `listAdminReviews` | 200 |
| `GET /admin/message-reports` | admin | `listMessageReports` | 200 |
| `POST /admin/message-reports/{id}/open` | admin | `openMessageReport` | 200 |
| `POST /admin/message-reports/{id}/resolve` | admin | `resolveMessageReport` | 200 |
| `PATCH /admin/reviews/{id}` | admin | `setReviewHidden` | 200 |
| `GET /admin/audit-log` | admin | `listAuditLog` | 200 |

### `GET /admin/dashboard`

```ts
// Réponse 200
{ overview: { totalUsers; newUsersThisMonth; newUsersTrend: number | null;   // même période du mois précédent
              publishedCourses; publishedThisMonth; activeUsers30d;
              revenueTotalCents; revenueThisMonthCents; revenueTrend: number | null;
              pendingReviews };   // cours en attente de modération
  monthly: { month: "AAAA-MM"; revenueCents; newUsers }[];   // 6 mois, fuseau de l'admin
  recentUsers: (PublicUser & { email; joinedAt })[];          // 5 derniers comptes
  latestCourses: CourseSummary[] }                            // 5 derniers cours modifiés, hors archives
```

### `GET /admin/reports?months=6`

```ts
// Réponse 200
type Money = { sales: number; grossCents: number; taxCents: number;      // ventes encaissées, TTC et TVA
                refunds: number; refundsCents: number;                   // remboursements, TTC
                netCents: number };                                      // (brut − TVA) − (remboursé − sa TVA)
{ monthly: { month: string; enrollments: number; completions: number; newUsers: number;
             revenueCents: number;                     // = money.netCents
             money: Money & { month: string } }[];
  totals: Money;                                       // sur la période
  perCourse: { id: string; title: string; instructor: string; learners: number; completionRate: number;
               revenueCents: number }[];               // cours publiés, les plus suivis d'abord ; HT payé, toutes périodes
  perInstructor: { id; name; email;                    // formateurs ayant vendu ou remboursé sur la période
                   monthly: (Money & { month: string })[];   // mêmes mois que `monthly`
                   total: Money }[] }                  // net décroissant
```

`months` : 3, 6 ou 12. Montants en trésorerie, au mois local de l'admin : une vente compte au mois de l'encaissement, un remboursement au mois où il a lieu. Le net d'un mois d'un formateur (`perInstructor[].monthly[].netCents`) est la base de son reversement mensuel ; la part reversée dépend de son contrat (virement manuel en v1). Sur toute la durée, la somme des nets égale le hors taxes des paiements encore payés. Comptes anonymisés exclus des nouveaux comptes.

### `GET /admin/users`

Paramètres : `q` (nom ou e-mail, sans tenir compte de la casse), `role`, `status`, `cursor`. Réponse 200 : `Page<{ user: Me sans csrfToken; enrollments: number; coursesOwned: number; lastActiveAt: string }>`, 50 par page, les comptes les plus récents d'abord ; les comptes anonymisés n'apparaissent pas. `enrollments` compte les inscriptions actives.

### `POST /admin/users`

```ts
{ firstName: string; lastName: string; email: string; role: Role }
// Réponse 201 : la ligne de l'utilisateur (même forme que la liste) ; un e-mail d'invitation lui permet de choisir son mot de passe
```

Le compte est créé sans mot de passe. L'invitation contient un lien `/reset-password?token=…` valable 7 jours ; choisir son mot de passe confirme aussi l'adresse. Passé ce délai, « Mot de passe oublié » envoie un nouveau lien. Erreurs : `conflict` (e-mail déjà utilisé).

### `PATCH /admin/users/{id}`

```ts
{ role?: Role; status?: "active" | "suspended" }
```

Changer le rôle ou suspendre **révoque immédiatement toutes les sessions** du compte ; réactiver remet aussi à zéro le verrouillage après échecs de connexion. Réponse 200 : la ligne de l'utilisateur. Journal d'audit : `user.create`, `user.role` (avant, après), `user.suspend`, `user.reactivate`. Erreurs : `last_admin` (dernier admin actif, ou l'admin lui-même), `not_found`.

### `GET /admin/moderation/courses`

Réponse 200 : `(CourseSummary & { reviewNote?: string; revisionRequestedAt?: string; pendingYoutube: { videoId: string; lessonTitle: string; downloadUrl?: string }[] })[]`, cours archivés exclus. Ordre : cours en `review`, puis revues demandées, puis le reste par date de modification. Liste complète, sans pagination en v1.

`pendingYoutube` liste les vidéos publiques sans identifiant YouTube, à publier sur la chaîne LearnHub. `downloadUrl` : fichier de démonstration du front pour l'instant, URL R2 temporaire au jalon J4.

### `POST /admin/courses/{id}/moderation`

```ts
{ decision: "publish" | "reject" | "unpublish" | "approve_revision";
  note?: string;                                  // obligatoire pour "reject" et "unpublish"
  youtubeIds?: { videoId: string; youtubeId: string }[] }   // vidéos publiées sur la chaîne
// Réponse 200 : la ligne de la file de modération pour ce cours (même forme que GET)
```

Motif : 10 à 1 000 caractères ; il est enregistré dans `reviewNote` (refus et dépublication) et repris dans la notification. Identifiant YouTube : 11 caractères `[A-Za-z0-9_-]`.

| Décision | Statut de départ | Effet |
| --- | --- | --- |
| `publish` | `review` | `published`, `publishedAt` renseigné, motif effacé |
| `reject` | `review` | `draft`, motif envoyé au formateur |
| `unpublish` | `published` | `draft`, motif envoyé au formateur |
| `approve_revision` | `published` avec revue demandée | Reste publié, `revisionRequestedAt` effacé |

Chaque décision notifie le formateur (in-app, et e-mail selon `courseUpdates`, R14) et ajoute une ligne à `audit_log` (`course.publish`, `course.reject`, `course.unpublish`, `course.approve_revision`, avec statut avant et après, motif et vidéos renseignées). Publier ou dépublier efface aussi une revue demandée. Erreurs : `validation_error` (motif manquant, vidéo inconnue), `conflict` (statut de départ incorrect), `youtube_pending` (une vidéo publique attend encore son identifiant).

### `GET /admin/payments`

Paramètres : `status` (`paid`, `refunded` ou `all`, par défaut), `q` (nom, e-mail de l'apprenant ou titre du cours), `cursor`. Réponse 200 : `Page<AdminPayment>`, 50 par page, les plus récents d'abord ; les sessions non payées n'y figurent pas.

```ts
type AdminPayment = { id; user: { id; firstName; lastName; email }; course: { id; slug; title };
  amountCents: number; taxCents: number; currency: "EUR"; country: string | null;   // TTC et TVA comprise
  status: "paid" | "refunded"; paidAt; refundedAt: string | null;
  refundRequestedAt: string | null;   // demandé à Stripe, en attente du webhook
  withdrawalWaivedAt: string }
```

### `POST /admin/payments/{id}/refund`

```ts
{ reason: string }   // 5 à 500 caractères
// Réponse 202 : AdminPayment
```

Lance le remboursement chez Stripe (clé d'idempotence `refund-{id}`) et note `refundRequestedAt` ; journal `payment.refund` avec le motif. Le retrait d'accès, la révocation du certificat et le masquage de l'avis n'ont lieu qu'à réception du webhook `charge.refunded`, qu'un remboursement fait depuis le tableau de bord Stripe déclenche aussi. En mode simulé, ces effets sont immédiats. Erreurs : `not_found` (inconnu ou non payé), `conflict` (déjà remboursé ou remboursement en cours), `payment_provider_error`.

### `GET /admin/reviews`

Paramètres : `state` (`visible`, `hidden` ou `all`, par défaut), `q` (texte, titre du cours ou nom de l'auteur), `cursor`. Réponse 200 : `Page<{ id; course: { id; slug; title }; author: PublicUser; rating; body; createdAt; updatedAt; hidden: boolean; hiddenAt?; hiddenReason? }>`, 50 par page, les plus récemment modifiés d'abord.

### `PATCH /admin/reviews/{id}`

```ts
{ hidden: boolean; reason?: string }   // motif obligatoire pour masquer (5 à 500 caractères)
// Réponse 200 : l'avis, même forme que la liste
```

La note moyenne et le nombre d'avis du cours sont recalculés sur les avis visibles (R12) ; l'avis masqué disparaît de `GET /courses/{id}/reviews`. Idempotent. Journal d'audit : `review.hide` (motif), `review.show`.

### `GET /admin/audit-log`

Paramètres : `action` (préfixe, par exemple `course.`), `targetType` (`course`, `user`, `review`), `cursor`. Réponse 200 : `Page<{ id; actor: PublicUser | null; action; targetType; targetId; targetLabel?: string; details: object; createdAt }>`, 50 par page, les plus récentes d'abord. `targetLabel` est calculé à la lecture (titre du cours, nom et e-mail du compte, auteur et cours de l'avis). Lecture seule : aucune route ne modifie le journal.

---

## 6. Accompagnement

Un formateur (le tuteur) suit un apprenant inscrit à l'un de ses cours (l'élève) et lui confie des devoirs. Aucun rôle nouveau ([ADR 0011](./adr/0011-tuteur-formateur-existant.md)) : les routes `/instructor/…` exigent le rôle `instructor` ou `admin`, les routes `/me/…` une session. Seules les deux personnes du lien accèdent à ses devoirs ; toute autre personne, administrateur compris, reçoit 404.

| Méthode et chemin | Accès | Succès |
| --- | --- | --- |
| `GET /instructor/mentees` | formateur | 200 |
| `POST /instructor/mentees` | formateur | 201 |
| `POST /instructor/mentees/{id}/end` | tuteur du lien | 204 |
| `POST /instructor/mentees/{id}/assignments` | tuteur du lien | 201 |
| `GET /instructor/assignments` | formateur | 200 |
| `GET /instructor/assignments/{id}` | tuteur du lien | 200 |
| `PATCH /instructor/assignments/{id}` | tuteur du lien | 200 |
| `DELETE /instructor/assignments/{id}` | tuteur du lien | 204 |
| `POST /instructor/assignments/{id}/review` | tuteur du lien | 200 |
| `GET /me/mentorships` | connecté | 200 |
| `POST /me/mentorships/{id}/accept` | élève du lien | 200 |
| `POST /me/mentorships/{id}/end` | élève du lien | 204 |
| `GET /me/assignments` | connecté | 200 |
| `GET /me/assignments/{id}` | élève du lien | 200 |
| `POST /me/assignments/{id}/submissions` | élève du lien | 201 |
| `PUT /me/assignments/{id}/completion` | élève du lien | 200 |
| `GET /instructor/appointments`, `GET /me/appointments` | formateur ; connecté | 200 |
| `POST /instructor/mentees/{id}/appointments`, `POST /me/mentorships/{id}/appointments` | tuteur ; élève du lien | 201 |
| `POST /instructor/appointments/{id}/answer`, `POST /me/appointments/{id}/answer` | la personne qui n'a pas proposé | 200 |
| `POST /instructor/appointments/{id}/cancel`, `POST /me/appointments/{id}/cancel` | tuteur ; élève du lien | 200 |
| `PUT /instructor/appointments/{id}/meeting-url`, `PUT /me/appointments/{id}/meeting-url` | tuteur ; élève du lien | 200 |
| `GET /instructor/conversations`, `GET /me/conversations` | formateur ; connecté | 200 |
| `GET /instructor/conversations/{id}/messages`, `GET /me/conversations/{id}/messages` | tuteur ; élève du lien | 200 |
| `POST /instructor/conversations/{id}/messages`, `POST /me/conversations/{id}/messages` | tuteur ; élève du lien | 201 |
| `PUT /instructor/conversations/{id}/read`, `PUT /me/conversations/{id}/read` | tuteur ; élève du lien | 204 |
| `DELETE /instructor/messages/{id}`, `DELETE /me/messages/{id}` | auteur du message | 204 |
| `POST /instructor/messages/{id}/report`, `POST /me/messages/{id}/report` | la personne qui l'a reçu | 204 |

### Schémas

```ts
type MentorshipStatus = "pending" | "active" | "ended";
type AssignmentKind = "work" | "check";          // travail à rendre, ou simple case à cocher
type AssignmentStatus = "todo" | "submitted" | "changes_requested" | "done";

type Mentee = { id; learner: PublicUser; goal: string; status: MentorshipStatus; createdAt; acceptedAt: string | null;
                courses: { id; slug; title; progress: number }[];   // cours du tuteur suivis par l'élève
                lastActivityAt: string | null;                      // dans ces cours seulement
                assignments: { open: number; toReview: number; overdue: number } };
type Mentorship = { id; tutor: PublicUser; goal; status: MentorshipStatus; createdAt; acceptedAt: string | null; endedAt: string | null };
type Assignment = { id; mentorshipId; tutor: PublicUser; learner: PublicUser;
                    course: { id; slug; title } | null; lesson: { id; title } | null;
                    kind: AssignmentKind; title: string; dueOn: "AAAA-MM-JJ" | null; overdue: boolean;
                    status: AssignmentStatus; createdAt };
type AssignmentDetail = Assignment & { instructions: string;
                    submissions: { id; body: string; link: string | null; createdAt;
                                   decision: "approved" | "changes_requested" | null; feedback: string;
                                   reviewedAt: string | null }[] };   // du plus ancien au plus récent
type Appointment = { id; mentorshipId; tutor: PublicUser; learner: PublicUser; proposedBy: "tutor" | "learner";
                     title: string; startsAt: string; durationMinutes: number; meetingUrl: string | null;
                     status: "proposed" | "confirmed" | "declined" | "cancelled"; createdAt };
type Message = { id; sender: "tutor" | "learner"; body: string;   // vide si le message a été retiré
                 createdAt; removedBy: "author" | "moderation" | null; reported: boolean };
type Conversation = { mentorshipId; tutor: PublicUser; learner: PublicUser; status: MentorshipStatus;
                      unreadCount: number; lastMessage: Message | null };
type MessageReport = { id; author: PublicUser; reporter: PublicUser; reason: string;
                       status: "open" | "removed" | "dismissed"; createdAt; resolvedAt: string | null };
type MessageReportDetail = MessageReport & { messageBody: string; messageSentAt: string;
                       messageRemovedBy: "author" | "moderation" | null };
```

### Lien tuteur-élève

- `POST /instructor/mentees`, corps `{ learnerId: string; goal?: string }` (objectif de 200 caractères au plus). Crée une proposition `pending`. Erreurs : `not_found` (la personne n'est pas un apprenant actif inscrit à un cours du formateur), `conflict` (lien déjà proposé ou en cours ; élève ayant refusé ou arrêté il y a moins de 30 jours ; 50 liens ouverts). Limite : 20 par heure et par formateur.
- `POST /me/mentorships/{id}/accept`, corps `{ adultConfirmed: boolean }`. L'accompagnement est réservé aux adultes : sans `true`, `validation_error`. Proposition déjà traitée : `conflict`.
- `POST …/end` : refuse ou retire une proposition, ou termine le lien. Idempotent. Le tuteur perd alors l'accès aux devoirs ; l'élève les garde en lecture.
- `GET /instructor/mentees` liste les liens ouverts ; `GET /me/mentorships` liste tous les liens, terminés compris.
- Un changement de rôle ou la suppression du compte ferme les liens. La suppression du compte de l'élève efface aussi ses devoirs et ses rendus.
- Un lien terminé est effacé 12 mois après sa fin, avec ses devoirs, ses rendus, ses rendez-vous et ses messages.
- La fin d'un lien, quelle qu'en soit la cause, annule ses rendez-vous à venir.

### Devoirs

- **Création** : `{ kind?: "work" | "check"; title: string; instructions?: string; dueOn?: string | null; courseId?: string | null; lessonId?: string | null }` ; titre de 3 à 120 caractères, consignes de 5 000 au plus. Le cours est un cours du tuteur suivi par l'élève ; une leçon seule suffit. Proposition pas encore acceptée : `conflict`. Limite : 60 par heure et par formateur.
- **Échéance** : jour local de l'élève, inclus ; une date passée est refusée. `overdue` est calculé et ne concerne que les devoirs à faire ou à reprendre.
- **Modification** : `{ title?; instructions?; dueOn? }`, tant que le devoir n'est ni rendu ni terminé, sinon `conflict`. `dueOn: null` retire l'échéance.
- **Suppression** : seulement si rien n'a été rendu, sinon `conflict`.
- **Listes** : `Page<Assignment>`, 50 par page, les plus récents d'abord. Paramètres `status` (répétable), `cursor` et, côté tuteur, `mentorshipId`.
- **Rendu** (`work`) : `{ body: string; link?: string | null }`, texte de 1 à 5 000 caractères et lien `https://` facultatif ; aucun fichier. Limite : 30 par heure et par élève.
- **Correction** : `{ decision: "approved" | "changes_requested"; feedback?: string }`, retour obligatoire pour demander une reprise. Chaque reprise ajoute un rendu : l'historique reste entier.
- **Case à cocher** (`check`) : `{ completed: boolean }`. Sans effet sur la progression du cours ni sur le certificat.

### Rendez-vous

Le tuteur et l'élève ont les mêmes droits. L'un propose, l'autre confirme ou décline. Réponse de chaque écriture : `Appointment`.

- **Proposition** : `{ title: string; startsAt: string; durationMinutes?: number; meetingUrl?: string | null }` ; objet de 3 à 120 caractères, début à venir dans les 180 jours et avec fuseau, durée de 15 à 180 minutes (30 par défaut), lien `https://` facultatif. LearnHub ne fournit pas la visioconférence. Lien pas encore accepté, ou 20 rendez-vous à venir : `conflict`. Limite : 30 par heure et par personne, changements de lien compris.
- **Réponse** : `{ accepted: boolean }`, avant l'heure du rendez-vous. Répondre à sa propre proposition ou à un rendez-vous déjà traité : `conflict`. Une proposition sans réponse garde le statut `proposed` une fois l'heure passée.
- **Annulation** : retire sa propre proposition, ou annule un rendez-vous confirmé, avant son début. Pour changer d'horaire, annuler puis proposer.
- **Lien de visio** : `{ meetingUrl: string | null }`, modifiable par les deux personnes jusqu'à la fin du rendez-vous.
- **Listes** : `Page<Appointment>`, 50 par page, dans l'ordre chronologique. Paramètres `from` (date et heure) et `cursor`. Après la fin du lien, le tuteur ne voit plus ses rendez-vous ; l'élève les garde en lecture.
- **Rappel** : la veille à 18 h, dans le fuseau de chacun, un seul message réunit les rendez-vous confirmés du lendemain et, pour l'élève, les devoirs à terminer.

### Messagerie

Une conversation par accompagnement accepté ; `{id}` d'une conversation est celui de l'accompagnement.

- **Conversations** : les accompagnements en cours et, pour l'élève, ceux qui sont terminés et contiennent des messages. Après la fin du lien, le tuteur n'y a plus accès et l'élève les garde en lecture.
- **Messages** : `Page<Message>`, 50 par page, les plus récents d'abord. Pas de temps réel : le front relit la conversation ouverte toutes les 10 secondes.
- **Envoi** : `{ body: string }`, texte seul de 1 à 2 000 caractères, sans pièce jointe. Lien terminé : `conflict`. Limite : 120 par heure et par personne.
- **Lecture** : `{ messageId: string }`, dernier message affiché ; ceux qui le suivent restent non lus. La date de lecture n'est pas communiquée à l'autre personne.
- **Suppression** : par l'auteur, sans limite de temps. Le texte est effacé pour les deux personnes et le message garde sa place. Idempotent.
- **Signalement** : `{ reason: string }`, 5 à 500 caractères, une fois par message. Le texte est copié à ce moment : la modération peut le lire même si l'auteur le supprime ensuite. L'auteur ne voit pas le signalement. Limite : 20 par heure et par personne.

**Modération** (section 5) : `GET /admin/message-reports?state=open|resolved` donne une `Page<MessageReport>`, sans le texte. `POST …/open` renvoie `MessageReportDetail`, avec le seul message signalé, et écrit `message.view` au journal d'audit à chaque lecture. `POST …/resolve`, corps `{ decision: "removed" | "dismissed" }`, retire le message ou classe le signalement (`message.remove`, `message.dismiss`) ; déjà traité : `conflict`. Un administrateur qui participe à la conversation ne peut ni lire ni traiter le signalement (`conflict`). Aucune route ne donne à un administrateur le reste d'une conversation.

`POST /instructor/students/{userId}/messages` (section 4) reste un envoi à sens unique, pour les apprenants qui ne sont pas accompagnés.

---

## Supervision

Publiques, sans authentification (`docs/operations/MONITORING.md`).

| Route | Réponse |
| --- | --- |
| `GET /health` | `{ status: "ok" }` si l'API joint la base (vivacité) |
| `GET /health/ready` | `{ status: "ok" \| "degraded"; checks: { database, worker, mail } }` avec chaque contrôle à `ok`, `late` ou `error` ; 503 si l'un échoue |
| `GET /telemetry` | `{ sentryDsn: string \| null; environment: string; release: string \| null }` : réglages de supervision du front |

Chaque réponse porte un en-tête `X-Request-ID`, repris de la requête s'il est fourni et valide (8 à 64 caractères parmi lettres, chiffres, `.`, `_` et `-`).

## Back-office technique (hors contrat)

`/api/internal/db/` sert le back-office SQLAdmin en lecture seule (`docs/BACKOFFICE.md`) : pages HTML, absentes du schéma OpenAPI, réservées aux comptes admin par la session de l'application, et, en recette et en production, aux adresses autorisées par le proxy. Toute méthode autre que `GET` ou `HEAD` sur `/api/internal/*` répond 405 ; désactivé, l'adresse répond 404. La consultation d'une fiche à données personnelles écrit `backoffice.view` au journal d'audit.

## Correspondance avec `src/data/api.ts`

| Fonction de la maquette | Endpoint |
| --- | --- |
| `listCatalog` | `GET /courses` |
| `getCourseDetail` | `GET /courses/{idOrSlug}` |
| `listMyCourses` | `GET /me/courses` |
| `enroll` | `POST /courses/{id}/enrollments` (gratuit) ou `POST /courses/{id}/checkout` (payant) |
| `setLessonCompleted` | `PUT /me/courses/{id}/lessons/{lessonId}/completion` |
| `setLastLesson` | `PUT /me/courses/{id}/last-lesson` |
| `listCertificates` | `GET /me/certificates` |
| `getCertificate` | `GET /certificates/{id}` |
| `listComments` | `GET /lessons/{id}/comments` |
| `addComment` | `POST /lessons/{id}/comments` |
| `listNotifications` | `GET /me/notifications` |
| `markNotificationRead` | `POST /notifications/{id}/read` |
| `markAllNotificationsRead` | `POST /me/notifications/read-all` |
| `getUser` | `GET /me` |
| `updateProfile` | `PATCH /me` |
| `updatePreferences` | `PUT /me/preferences` |
| `getLearnerDashboard` | `GET /me/dashboard` |
| `listInstructorCourses` | `GET /instructor/courses` |
| `getInstructorDashboard` | `GET /instructor/dashboard` |
| `getInstructorAnalytics` | `GET /instructor/analytics` |
| `listInstructorStudents` | `GET /instructor/students` |
| `sendMessageToLearner` | `POST /instructor/students/{userId}/messages` |
| `getCourseDraft` | `GET /instructor/courses/{id}` |
| `saveCourse` | `POST /instructor/courses`, `PUT /instructor/courses/{id}`, `POST …/submit` |
| `duplicateCourse` | `POST /instructor/courses/{id}/duplicate` |
| `setCourseArchived` | `POST /instructor/courses/{id}/archive` ou `/unarchive` |
| `getAdminDashboard` | `GET /admin/dashboard` |
| `listUsers` | `GET /admin/users` |
| `createUser` | `POST /admin/users` |
| `setUserRole` | `PATCH /admin/users/{id}` avec `{ role }` |
| `setUserStatus` | `PATCH /admin/users/{id}` avec `{ status }` |
| `listModerationCourses` | `GET /admin/moderation/courses` |
| `moderateCourse` | `POST /admin/courses/{id}/moderation` |
| `getAdminReports` | `GET /admin/reports` |
| `listMentees` | `GET /instructor/mentees` |
| `proposeMentorship` | `POST /instructor/mentees` |
| `endMentorshipAsTutor` | `POST /instructor/mentees/{id}/end` |
| `listGivenAssignments` | `GET /instructor/assignments` |
| `getGivenAssignment` | `GET /instructor/assignments/{id}` |
| `createAssignment` | `POST /instructor/mentees/{id}/assignments` |
| `updateAssignment` | `PATCH /instructor/assignments/{id}` |
| `deleteAssignment` | `DELETE /instructor/assignments/{id}` |
| `reviewAssignment` | `POST /instructor/assignments/{id}/review` |
| `listMentorships` | `GET /me/mentorships` |
| `acceptMentorship` | `POST /me/mentorships/{id}/accept` |
| `endMentorshipAsLearner` | `POST /me/mentorships/{id}/end` |
| `listMyAssignments` | `GET /me/assignments` |
| `getMyAssignment` | `GET /me/assignments/{id}` |
| `submitAssignment` | `POST /me/assignments/{id}/submissions` |
| `checkAssignment` | `PUT /me/assignments/{id}/completion` |
| `listAppointments`, `proposeAppointment`, `answerAppointment`, `cancelAppointment`, `setMeetingUrl` | Routes des rendez-vous, `/instructor/…` ou `/me/…` selon le côté |
| `listConversations`, `listMessages`, `sendMentoringMessage`, `markConversationRead`, `deleteMessage`, `reportMessage` | Routes de la messagerie, `/instructor/…` ou `/me/…` selon le côté |
| `listMessageReports`, `openMessageReport`, `resolveMessageReport` | `GET /admin/message-reports`, `POST …/{id}/open`, `POST …/{id}/resolve` |

## Vérifications automatiques

- **Contrôles d'accès** : un test parcourt `openapi.json` et échoue si une route d'écriture n'a ni dépendance d'authentification ni signature de webhook.
- **Compatibilité** : `oasdiff` en CI refuse tout changement incompatible sans nouvelle version de chemin (`/api/v2`).
- **Spécification exécutable** : les tests Vitest de la couche données de la maquette sont rejoués contre l'API réelle.
