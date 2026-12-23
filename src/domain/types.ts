// Types métier de la démo LearnHub.
// Toutes les valeurs dérivées (progression, statistiques…) sont calculées dans `selectors.ts`
// et ne sont jamais stockées.

export type Role = "learner" | "instructor" | "admin";
export type UserStatus = "active" | "suspended";

export interface User {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: Role;
  status: UserStatus;
  joinedAt: string; // ISO 8601
  lastActiveAt: string;
  bio: string;
  location: string;
  interests: string[];
  /** Photo choisie par l'utilisateur (data URL). Sans photo : avatar à initiales. */
  avatarDataUrl?: string;
  /** Préférences de notification. */
  preferences: NotificationPreferences;
}

export interface NotificationPreferences {
  courseUpdates: boolean;
  learningReminders: boolean;
  /** Accompagnement : propositions, devoirs, corrections. */
  mentoring: boolean;
  promotions: boolean;
  newsletter: boolean;
}

export const CATEGORIES = [
  "Data Science",
  "Développement web",
  "Design",
  "Intelligence artificielle",
  "Marketing",
  "Cloud",
  "Cybersécurité",
  "Business",
] as const;
export type Category = (typeof CATEGORIES)[number];

export type CourseLevel = "beginner" | "intermediate" | "advanced";
export type CourseStatus = "draft" | "review" | "scheduled" | "published" | "archived";
export type LessonType = "video" | "reading" | "quiz" | "exercise";
/** Leçon consultable sans inscription (aperçu gratuit) ou réservée aux inscrits. */
export type LessonAccess = "public" | "enrolled";

/**
 * Bloc de contenu d'une leçon. Le texte accepte un balisage restreint, sans HTML : **gras**,
 * *italique*, `code` et [lien](https://…) (voir `lib/inline.ts`).
 */
export type ContentBlock =
  | { type: "heading"; text: string; level?: 2 | 3 }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[]; ordered?: boolean }
  | { type: "code"; language: string; code: string }
  | { type: "callout"; text: string; variant?: CalloutVariant }
  | { type: "quote"; text: string }
  | { type: "divider" }
  | { type: "table"; header?: boolean; rows: string[][] }
  | ImageBlock
  | { type: "embed"; provider: "youtube"; videoId: string };

export type CalloutVariant = "info" | "tip" | "warning";

/**
 * Image du contenu. À la lecture : `url` (signée en mode réel). À l'écriture en mode réel : `key`
 * pour garder une image de la leçon, ou `uploadId` pour un fichier qui vient d'être déposé.
 */
export interface ImageBlock {
  type: "image";
  alt: string;
  caption?: string;
  url?: string;
  key?: string;
  uploadId?: string;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  /** Avec l'API réelle, la bonne réponse n'arrive qu'après une tentative (-1 avant). */
  answerIndex: number;
  explanation: string;
}

export interface QuizAnswer {
  questionId: string;
  optionIndex: number;
}

/** Correction d'un quiz : côté serveur avec l'API réelle, locale en démonstration. */
export interface QuizAttemptResult {
  score: number;
  total: number;
  results: { questionId: string; correct: boolean; answerIndex: number; explanation: string }[];
}

/** De quoi lire la vidéo d'une leçon, selon son niveau. */
export type Playback = { tier: "public"; youtubeId: string } | { tier: "enrolled"; url: string };

export type ResourceKind = "pdf" | "zip" | "link";

export interface Resource {
  id: string;
  name: string;
  kind: ResourceKind;
  url: string;
  sizeLabel?: string;
}

export interface Lesson {
  id: string;
  courseId: string;
  moduleId: string;
  title: string;
  type: LessonType;
  durationMin: number;
  summary: string;
  content: ContentBlock[];
  quiz: QuizQuestion[];
  resources: Resource[];
  /** Absent en démonstration : réservée aux inscrits. */
  access?: LessonAccess;
}

export interface Module {
  id: string;
  courseId: string;
  title: string;
  lessonIds: string[];
}

export interface Course {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  category: Category;
  level: CourseLevel;
  tags: string[];
  /** `null` ou 0 : cours gratuit. */
  priceEur: number | null;
  status: CourseStatus;
  instructorId: string;
  moduleIds: string[];
  objectives: string[];
  /** Image de couverture : chemin public ou data URL. */
  coverUrl: string;
  rating: number;
  reviewCount: number;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
  /** Motif du dernier refus (ou de la dépublication) en modération. */
  reviewNote?: string;
  /** Revue facultative demandée par le formateur sur un cours publié (R11). */
  revisionRequestedAt?: string;
  /** Publication souhaitée (brouillon, modération) ou planifiée (statut `scheduled`). */
  scheduledAt?: string;
  /** Dans la corbeille depuis cette date (restaurable 30 jours). */
  trashedAt?: string;
}

export interface Enrollment {
  id: string;
  userId: string;
  courseId: string;
  enrolledAt: string;
  completedLessonIds: string[];
  /** Démo : leçons dont les minutes ont déjà été comptées (R5) ; absent des anciennes données. */
  creditedLessonIds?: string[];
  lastLessonId?: string;
  lastActivityAt: string;
  completedAt?: string;
}

export interface Certificate {
  id: string;
  userId: string;
  courseId: string;
  issuedAt: string;
  code: string;
  /** Après un remboursement : le certificat reste vérifiable mais n'est plus valide. */
  revoked?: boolean;
}

/** Vérification publique d'un certificat par son code. */
export interface CertificateVerification {
  valid: boolean;
  revoked: boolean;
  holderName: string;
  courseTitle: string;
  issuedAt: string;
}

export interface Comment {
  id: string;
  lessonId: string;
  authorId: string;
  body: string;
  createdAt: string;
  parentId?: string;
  /** Suppression logique : le commentaire garde sa place, ses réponses restent. */
  deleted?: boolean;
}

/** Avis d'un apprenant sur un cours (un par apprenant et par cours, R12). */
export interface Review {
  id: string;
  courseId: string;
  userId: string;
  rating: number;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** Avis masqué par un admin : absent de la fiche du cours et de la note (R12). */
  hiddenAt?: string;
  hiddenReason?: string;
}

/** Ligne du journal d'audit des actions d'administration. */
export interface AuditEntry {
  id: string;
  /** Absent : action système. */
  actorId?: string;
  action: string;
  targetType: "course" | "user" | "review" | string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export type NotificationKind = "info" | "success" | "warning";

export interface Notification {
  id: string;
  userId: string;
  title: string;
  message: string;
  kind: NotificationKind;
  read: boolean;
  createdAt: string;
  link?: string;
}

/** Minutes d'apprentissage d'un utilisateur pour une journée (YYYY-MM-DD). */
export interface ActivityEntry {
  userId: string;
  date: string;
  minutes: number;
}

export interface Payment {
  id: string;
  userId: string;
  courseId: string;
  /** Montant TTC. */
  amountEur: number;
  /** TVA comprise dans le montant (TVA française dans la démo). */
  taxEur?: number;
  paidAt: string;
  /** Absent : payé. */
  status?: "paid" | "refunded";
  refundedAt?: string;
}

// ---------- Accompagnement ----------

/** `pending` : proposé par le tuteur ; `ended` : refusé, retiré ou terminé. */
export type MentorshipStatus = "pending" | "active" | "ended";
/** Travail à rendre, corrigé par le tuteur, ou simple case à cocher. */
export type AssignmentKind = "work" | "check";
export type AssignmentStatus = "todo" | "submitted" | "changes_requested" | "done";
export type SubmissionDecision = "approved" | "changes_requested";

/** Lien entre un formateur (tuteur) et un apprenant (élève). */
export interface Mentorship {
  id: string;
  tutorId: string;
  learnerId: string;
  goal: string;
  status: MentorshipStatus;
  createdAt: string;
  acceptedAt?: string;
  endedAt?: string;
  /** Absent : fermé automatiquement (changement de rôle). */
  endedById?: string;
  /** Messagerie : date du dernier message lu par chacun. */
  tutorReadAt?: string;
  learnerReadAt?: string;
}

export interface Submission {
  id: string;
  body: string;
  link?: string;
  createdAt: string;
  /** Absent tant que le travail n'est pas corrigé. */
  decision?: SubmissionDecision;
  feedback: string;
  reviewedAt?: string;
}

export interface Assignment {
  id: string;
  mentorshipId: string;
  courseId?: string;
  lessonId?: string;
  kind: AssignmentKind;
  title: string;
  instructions: string;
  /** Jour local de l'élève (AAAA-MM-JJ), inclus. */
  dueOn?: string;
  status: AssignmentStatus;
  createdAt: string;
  /** Du plus ancien au plus récent : chaque reprise s'ajoute, rien n'est écrasé. */
  submissions: Submission[];
}

/** `declined` : refusé par l'autre personne ; `cancelled` : retiré ou annulé. */
export type AppointmentStatus = "proposed" | "confirmed" | "declined" | "cancelled";
export type MentoringSide = "tutor" | "learner";

export interface Appointment {
  id: string;
  mentorshipId: string;
  proposedBy: MentoringSide;
  title: string;
  startsAt: string;
  durationMinutes: number;
  /** Visioconférence choisie par les participants. */
  meetingUrl?: string;
  status: AppointmentStatus;
  createdAt: string;
}

/** Message de la conversation d'un accompagnement. Retiré : `body` est vide. */
export interface MentorshipMessage {
  id: string;
  mentorshipId: string;
  sender: MentoringSide;
  body: string;
  createdAt: string;
  removedBy?: MessageRemoval;
}

export type MessageRemoval = "author" | "moderation";
export type ReportStatus = "open" | "removed" | "dismissed";

export interface MessageReport {
  id: string;
  messageId: string;
  reason: string;
  /** Copie : lisible par la modération même si l'auteur supprime son message. */
  messageBody: string;
  createdAt: string;
  status: ReportStatus;
  resolvedAt?: string;
}

export interface Db {
  version: number;
  users: User[];
  courses: Course[];
  modules: Module[];
  lessons: Lesson[];
  enrollments: Enrollment[];
  certificates: Certificate[];
  comments: Comment[];
  reviews: Review[];
  notifications: Notification[];
  activity: ActivityEntry[];
  payments: Payment[];
  audit: AuditEntry[];
  mentorships: Mentorship[];
  assignments: Assignment[];
  appointments: Appointment[];
  messages: MentorshipMessage[];
  messageReports: MessageReport[];
}
