import { certificateCode } from "@/domain/certificateCode";
import type {
  AuditEntry,
  Category,
  Certificate,
  CertificateVerification,
  Comment,
  ContentBlock,
  Course,
  CourseLevel,
  CourseStatus,
  Db,
  LessonAccess,
  Payment,
  QuizQuestion,
  ResourceKind,
  Enrollment,
  Lesson,
  LessonType,
  Module,
  Notification,
  NotificationPreferences,
  Playback,
  QuizAnswer,
  QuizAttemptResult,
  Review,
  Role,
  User,
  UserStatus,
} from "@/domain/types";
import {
  adminOverview,
  completedCount,
  courseCompletionRate,
  courseDurationMin,
  courseLearnerCount,
  courseLessons,
  courseModules,
  dayKey,
  findEnrollment,
  fullName,
  instructorCourses,
  instructorOverview,
  learnerMonthlyHours,
  learnerOverview,
  moduleDurationMin,
  moduleLessons,
  monthlyCourseActivity,
  monthlyNewUsers,
  nextLessonId,
  paidPayments,
  paymentTax,
  sumNet,
  moneyBreakdown,
  monthKey,
  type MoneyBreakdown,
  progressDistribution,
  progressPct,
} from "@/domain/selectors";
import { gradeLocally } from "@/domain/quiz";
import { mutate, newId, query } from "./mockDb";
import {
  closeMentorships,
  logAudit,
  NotFoundError,
  publicUser,
  requireUser,
  ValidationError,
  type PublicUser,
} from "./mockHelpers";

// Couche de services de la démo. Les pages n'accèdent aux données que par ces fonctions,
// ce qui permettra de les remplacer par de vrais appels HTTP sans toucher à l'interface.

export { NotFoundError, ValidationError, type PublicUser } from "./mockHelpers";
export * from "./mentoring";
export * from "./appointments";
export * from "./messages";

function requireCourse(db: Db, id: string): Course {
  const c = db.courses.find((x) => x.id === id);
  if (!c) throw new NotFoundError("Cours");
  return c;
}

function ensureNotTrashed(course: Course) {
  if (course.trashedAt)
    throw new ValidationError("Ce cours est dans la corbeille : restaurez-le pour le modifier.");
}

/** Le formateur du cours, ou un administrateur (Studio). */
function canEdit(db: Db, course: Course, userId: string): boolean {
  return course.instructorId === userId || db.users.find((u) => u.id === userId)?.role === "admin";
}

/** Un admin qui modifie le cours d'un formateur : journalisé (comme l'API). */
function auditAdminEdit(db: Db, course: Course, userId: string, action: string, details = {}) {
  if (course.instructorId === userId) return;
  if (db.users.find((u) => u.id === userId)?.role !== "admin") return;
  db.audit.unshift({
    id: newId("a"),
    actorId: userId,
    action,
    targetType: "course",
    targetId: course.id,
    details: { title: course.title, ...details },
    createdAt: new Date().toISOString(),
  });
}

/** Un cours non publié n'est visible que par son formateur, les administrateurs et les apprenants déjà inscrits. */
function canView(db: Db, course: Course, viewerId: string): boolean {
  if (course.status === "published") return true;
  if (findEnrollment(db, viewerId, course.id)) return true;
  const viewer = db.users.find((u) => u.id === viewerId);
  return Boolean(viewer && (viewer.role === "admin" || viewer.id === course.instructorId));
}

// ---------- Vues ----------

export interface CourseSummary {
  course: Course;
  instructor: PublicUser;
  lessonCount: number;
  durationMin: number;
  learnerCount: number;
}

function summarize(db: Db, course: Course): CourseSummary {
  return {
    course,
    instructor: publicUser(db, course.instructorId),
    lessonCount: courseLessons(db, course).length,
    durationMin: courseDurationMin(db, course),
    learnerCount: courseLearnerCount(db, course.id),
  };
}

export interface LearnerProgress {
  enrollment?: Enrollment;
  progress: number;
  completed: number;
  nextLessonId?: string;
}

function learnerProgress(db: Db, course: Course, userId: string): LearnerProgress {
  const ids = courseLessons(db, course).map((l) => l.id);
  const enrollment = findEnrollment(db, userId, course.id);
  return {
    enrollment,
    progress: progressPct(enrollment, ids),
    completed: completedCount(enrollment, ids),
    nextLessonId: nextLessonId(ids, enrollment),
  };
}

export interface ModuleView extends Module {
  lessons: Lesson[];
  durationMin: number;
}

export interface CourseDetail extends CourseSummary, LearnerProgress {
  modules: ModuleView[];
  lessonIds: string[];
}

// ---------- Catalogue et cours ----------

export function listCatalog(userId: string) {
  return query((db) =>
    db.courses
      .filter((c) => c.status === "published")
      .map((c) => ({ ...summarize(db, c), ...learnerProgress(db, c, userId) })),
  );
}

export function getCourseDetail(courseId: string, userId: string): Promise<CourseDetail> {
  return query((db) => {
    const course = requireCourse(db, courseId);
    if (!canView(db, course, userId)) throw new NotFoundError("Cours");
    const modules = courseModules(db, course).map((m) => ({
      ...m,
      lessons: moduleLessons(db, m),
      durationMin: moduleDurationMin(db, m),
    }));
    return {
      ...summarize(db, course),
      ...learnerProgress(db, course, userId),
      modules,
      lessonIds: modules.flatMap((m) => m.lessonIds),
    };
  });
}

export interface MyCourse extends CourseSummary, LearnerProgress {
  enrollment: Enrollment;
}

export function listMyCourses(userId: string): Promise<MyCourse[]> {
  return query((db) =>
    db.enrollments
      .filter((e) => e.userId === userId)
      .map((e) => {
        const course = db.courses.find((c) => c.id === e.courseId);
        return course
          ? ({ ...summarize(db, course), ...learnerProgress(db, course, userId), enrollment: e } as MyCourse)
          : null;
      })
      .filter((x): x is MyCourse => x !== null)
      .sort((a, b) => b.enrollment.lastActivityAt.localeCompare(a.enrollment.lastActivityAt)),
  );
}

export function enroll(userId: string, courseId: string): Promise<Enrollment> {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    if (course.priceEur && course.priceEur > 0)
      throw new ValidationError("Ce cours est payant : passez par le paiement.");
    return enrollIn(db, userId, course);
  });
}

/** Résultat de l'ouverture d'un paiement : en mode réel, la page Stripe Checkout à ouvrir. */
export interface CheckoutResult {
  redirectUrl?: string;
}

/**
 * Achat d'un cours payant. La case de renonciation au délai de rétractation est obligatoire.
 * Démo : paiement simulé, l'inscription est immédiate (TVA française de 20 % incluse dans le prix).
 */
export function startCheckout(
  userId: string,
  courseId: string,
  withdrawalWaiver: boolean,
): Promise<CheckoutResult> {
  return mutate((db) => {
    if (!withdrawalWaiver)
      throw new ValidationError(
        "Cochez la case : l'accès immédiat au cours vaut renonciation au délai de rétractation.",
      );
    const course = requireCourse(db, courseId);
    if (!course.priceEur) throw new ValidationError("Ce cours est gratuit : inscrivez-vous directement.");
    if (findEnrollment(db, userId, courseId)) throw new ValidationError("Vous êtes déjà inscrit à ce cours.");
    enrollIn(db, userId, course);
    db.payments.push({
      id: newId("p"),
      userId,
      courseId,
      amountEur: course.priceEur,
      taxEur: Math.round((course.priceEur * 100) / 6) / 100,
      paidAt: new Date().toISOString(),
    });
    return {};
  });
}

function enrollIn(db: Db, userId: string, course: Course): Enrollment {
  const courseId = course.id;
  if (course.status !== "published") throw new ValidationError("Ce cours n'est pas ouvert aux inscriptions.");
  const existing = findEnrollment(db, userId, courseId);
  if (existing) return existing;
  const now = new Date().toISOString();
  const enrollment: Enrollment = {
    id: newId("e"),
    userId,
    courseId,
    enrolledAt: now,
    completedLessonIds: [],
    lastActivityAt: now,
  };
  db.enrollments.push(enrollment);
  db.notifications.unshift({
    id: newId("n"),
    userId,
    title: "Inscription confirmée",
    message: `Vous êtes inscrit au cours « ${course.title} ». Bon apprentissage !`,
    kind: "success",
    read: false,
    createdAt: now,
    link: `/courses/${course.id}`,
  });
  touchUser(db, userId);
  return enrollment;
}

function touchUser(db: Db, userId: string) {
  const u = db.users.find((x) => x.id === userId);
  if (u) u.lastActiveAt = new Date().toISOString();
}

export interface CompletionResult {
  enrollment: Enrollment;
  courseCompleted: boolean;
  certificateId?: string;
}

export function setLessonCompleted(
  userId: string,
  courseId: string,
  lessonId: string,
  completed: boolean,
): Promise<CompletionResult> {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    const enrollment = findEnrollment(db, userId, courseId);
    if (!enrollment) throw new ValidationError("Inscrivez-vous au cours pour suivre votre progression.");
    const lessons = courseLessons(db, course);
    const lesson = lessons.find((l) => l.id === lessonId);
    if (!lesson) throw new NotFoundError("Leçon");
    const now = new Date();
    const already = enrollment.completedLessonIds.includes(lessonId);
    // Minutes comptées une seule fois par leçon (R5), même après un décochage. Données de démo
    // antérieures au champ : les leçons terminées à ce moment sont réputées comptées.
    const credited = (enrollment.creditedLessonIds ??= [...enrollment.completedLessonIds]);
    if (completed && !already) {
      enrollment.completedLessonIds.push(lessonId);
      if (!credited.includes(lessonId)) {
        credited.push(lessonId);
        const key = dayKey(now);
        const entry = db.activity.find((a) => a.userId === userId && a.date === key);
        if (entry) entry.minutes += lesson.durationMin;
        else db.activity.push({ userId, date: key, minutes: lesson.durationMin });
      }
    }
    if (!completed && already) {
      enrollment.completedLessonIds = enrollment.completedLessonIds.filter((id) => id !== lessonId);
    }
    enrollment.lastLessonId = lessonId;
    enrollment.lastActivityAt = now.toISOString();
    touchUser(db, userId);

    const allDone = lessons.every((l) => enrollment.completedLessonIds.includes(l.id));
    let certificateId: string | undefined;
    let courseCompleted = false;
    if (allDone && !enrollment.completedAt) {
      enrollment.completedAt = now.toISOString();
      courseCompleted = true;
      const existing = db.certificates.find((c) => c.userId === userId && c.courseId === courseId);
      if (existing) {
        certificateId = existing.id;
      } else {
        const cert: Certificate = {
          id: newId("cert"),
          userId,
          courseId,
          issuedAt: now.toISOString(),
          code: certificateCode(now.getFullYear(), db.certificates.length + 1),
        };
        db.certificates.push(cert);
        certificateId = cert.id;
        db.notifications.unshift({
          id: newId("n"),
          userId,
          title: "Certificat obtenu",
          message: `Félicitations ! Votre certificat « ${course.title} » est disponible.`,
          kind: "success",
          read: false,
          createdAt: now.toISOString(),
          link: `/certificates/${cert.id}`,
        });
      }
    }
    if (!allDone && enrollment.completedAt) enrollment.completedAt = undefined;
    return { enrollment, courseCompleted, certificateId };
  });
}

/** Contenu complet d'une leçon (contenu, quiz, ressources). Avec l'API réelle, le quiz arrive sans les réponses. */
export function getLesson(courseId: string, lessonId: string, userId: string): Promise<Lesson> {
  return query((db) => {
    const course = requireCourse(db, courseId);
    if (!canView(db, course, userId)) throw new NotFoundError("Leçon");
    const lesson = courseLessons(db, course).find((l) => l.id === lessonId);
    if (!lesson) throw new NotFoundError("Leçon");
    return lesson;
  });
}

/** Démonstration : la vidéo de démonstration pour toutes les leçons vidéo. */
export function getPlayback(_lessonId: string): Promise<Playback> {
  return query(() => ({ tier: "enrolled" as const, url: "/videos/lecon-demo.mp4" }));
}

/** Correction d'un quiz. Démonstration : locale ; API réelle : côté serveur. */
export function submitQuizAttempt(lessonId: string, answers: QuizAnswer[]): Promise<QuizAttemptResult> {
  return query((db) => {
    const lesson = db.lessons.find((l) => l.id === lessonId);
    if (!lesson) throw new NotFoundError("Leçon");
    return gradeLocally(lesson.quiz, answers);
  });
}

export function setLastLesson(userId: string, courseId: string, lessonId: string) {
  return mutate((db) => {
    const enrollment = findEnrollment(db, userId, courseId);
    if (enrollment) {
      enrollment.lastLessonId = lessonId;
      enrollment.lastActivityAt = new Date().toISOString();
    }
    return enrollment ?? null;
  });
}

// ---------- Certificats ----------

export interface CertificateView {
  certificate: Certificate;
  course: Course;
  instructor: PublicUser;
  learner: PublicUser;
  durationMin: number;
}

function certificateView(db: Db, cert: Certificate): CertificateView {
  const course = requireCourse(db, cert.courseId);
  return {
    certificate: cert,
    course,
    instructor: publicUser(db, course.instructorId),
    learner: publicUser(db, cert.userId),
    durationMin: courseDurationMin(db, course),
  };
}

export function listCertificates(userId: string) {
  return query((db) =>
    db.certificates
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
      .map((c) => certificateView(db, c)),
  );
}

export function getCertificate(id: string) {
  return query((db) => {
    const cert = db.certificates.find((c) => c.id === id);
    if (!cert) throw new NotFoundError("Certificat");
    return certificateView(db, cert);
  });
}

/** Vérification publique : seulement le nom du titulaire, le cours et la date. */
export function verifyCertificate(code: string): Promise<CertificateVerification> {
  return query((db) => {
    const cert = db.certificates.find((c) => c.code.toUpperCase() === code.trim().toUpperCase());
    if (!cert) throw new NotFoundError("Certificat");
    const learner = publicUser(db, cert.userId);
    return {
      valid: !cert.revoked,
      revoked: Boolean(cert.revoked),
      holderName: fullName(learner),
      courseTitle: requireCourse(db, cert.courseId).title,
      issuedAt: cert.issuedAt,
    };
  });
}

// ---------- Discussion ----------

export interface CommentView extends Comment {
  author: PublicUser;
}

export function listComments(lessonId: string): Promise<CommentView[]> {
  return query((db) =>
    db.comments
      .filter((c) => c.lessonId === lessonId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      // Un commentaire supprimé garde sa place, sans son texte.
      .map((c) => ({ ...c, body: c.deleted ? "" : c.body, author: publicUser(db, c.authorId) })),
  );
}

/** Suppression logique : par l'auteur, le formateur du cours ou un admin. */
export function deleteComment(userId: string, commentId: string) {
  return mutate((db) => {
    const comment = db.comments.find((c) => c.id === commentId);
    if (!comment) throw new NotFoundError("Commentaire");
    const lesson = db.lessons.find((l) => l.id === comment.lessonId);
    const course = lesson ? db.courses.find((c) => c.id === lesson.courseId) : undefined;
    const user = db.users.find((u) => u.id === userId);
    const allowed = comment.authorId === userId || course?.instructorId === userId || user?.role === "admin";
    if (!allowed) throw new NotFoundError("Commentaire");
    comment.deleted = true;
    return true;
  });
}

// ---------- Avis (R12) ----------

export interface ReviewView extends Review {
  author: PublicUser;
}

export interface ReviewSummary {
  /** `null` sous 3 avis visibles. */
  rating: number | null;
  reviewCount: number;
  /** Nombre d'avis par note, de 1 à 5. */
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
  items: ReviewView[];
  /** Avis de l'appelant, pour pré-remplir le formulaire. */
  mine?: ReviewView;
}

export interface ReviewInput {
  rating: number;
  body: string;
}

/** Démonstration : note et nombre d'avis du cours (chiffres de la maquette), avis affichés en extraits. */
export function listReviews(courseId: string, userId: string): Promise<ReviewSummary> {
  return query((db) => {
    const course = requireCourse(db, courseId);
    if (!canView(db, course, userId)) throw new NotFoundError("Cours");
    const items = db.reviews
      .filter((r) => r.courseId === course.id && !r.hiddenAt)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r, author: publicUser(db, r.userId) }));
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of items) distribution[r.rating as 1 | 2 | 3 | 4 | 5] += 1;
    return {
      rating: course.reviewCount >= 3 ? course.rating : null,
      reviewCount: Math.max(course.reviewCount, items.length),
      distribution,
      items,
      mine: items.find((r) => r.userId === userId),
    };
  });
}

export function saveMyReview(userId: string, courseId: string, input: ReviewInput): Promise<Review> {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    if (course.instructorId === userId)
      throw new ValidationError("Vous ne pouvez pas noter votre propre cours.");
    if (!findEnrollment(db, userId, course.id))
      throw new ValidationError("Inscrivez-vous au cours pour le noter.");
    if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)
      throw new ValidationError("Choisissez une note de 1 à 5.");
    const body = input.body.trim();
    if (body.length > 2000) throw new ValidationError("Votre avis dépasse 2 000 caractères.");
    const now = new Date().toISOString();
    const existing = db.reviews.find((r) => r.courseId === course.id && r.userId === userId);
    if (existing) {
      Object.assign(existing, { rating: input.rating, body, updatedAt: now });
      return existing;
    }
    const review: Review = {
      id: newId("r"),
      courseId: course.id,
      userId,
      rating: input.rating,
      body,
      createdAt: now,
      updatedAt: now,
    };
    db.reviews.push(review);
    return review;
  });
}

export function deleteMyReview(userId: string, courseId: string) {
  return mutate((db) => {
    const before = db.reviews.length;
    db.reviews = db.reviews.filter((r) => !(r.courseId === courseId && r.userId === userId));
    if (db.reviews.length === before) throw new NotFoundError("Avis");
    return true;
  });
}

export function addComment(userId: string, lessonId: string, body: string, parentId?: string) {
  return mutate((db) => {
    const text = body.trim();
    if (text.length < 2) throw new ValidationError("Votre message est trop court.");
    if (text.length > 2000) throw new ValidationError("Votre message dépasse 2 000 caractères.");
    if (!db.lessons.some((l) => l.id === lessonId)) throw new NotFoundError("Leçon");
    const comment: Comment = {
      id: newId("c"),
      lessonId,
      authorId: userId,
      body: text,
      createdAt: new Date().toISOString(),
      parentId,
    };
    db.comments.push(comment);
    return comment;
  });
}

// ---------- Notifications ----------

export function listNotifications(userId: string): Promise<Notification[]> {
  return query((db) =>
    db.notifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  );
}

export function markNotificationRead(id: string) {
  return mutate((db) => {
    const n = db.notifications.find((x) => x.id === id);
    if (n) n.read = true;
    return n ?? null;
  });
}

export function markAllNotificationsRead(userId: string) {
  return mutate((db) => {
    db.notifications.filter((n) => n.userId === userId).forEach((n) => (n.read = true));
    return true;
  });
}

// ---------- Profil ----------

export function getUser(id: string): Promise<User> {
  return query((db) => requireUser(db, id));
}

export interface ProfileInput {
  firstName: string;
  lastName: string;
  location: string;
  bio: string;
  interests: string[];
  avatarDataUrl?: string | null;
}

export function updateProfile(userId: string, input: ProfileInput) {
  return mutate((db) => {
    const u = requireUser(db, userId);
    u.firstName = input.firstName.trim();
    u.lastName = input.lastName.trim();
    u.location = input.location.trim();
    u.bio = input.bio.trim();
    u.interests = Array.from(new Set(input.interests.map((i) => i.trim()).filter(Boolean)));
    if (input.avatarDataUrl === null) delete u.avatarDataUrl;
    else if (input.avatarDataUrl) u.avatarDataUrl = input.avatarDataUrl;
    return u;
  });
}

export function updatePreferences(userId: string, preferences: NotificationPreferences) {
  return mutate((db) => {
    const u = requireUser(db, userId);
    u.preferences = { ...preferences };
    return u;
  });
}

// ---------- Tableaux de bord ----------

export function getLearnerDashboard(userId: string) {
  return query((db) => {
    const now = new Date();
    return {
      overview: learnerOverview(db, userId, now),
      monthly: learnerMonthlyHours(db, userId, 6, now).map((m) => ({ ...m, date: m.date.toISOString() })),
    };
  });
}

// ---------- Formateur ----------

export interface InstructorCourseRow extends CourseSummary {
  completionRate: number;
  revenue: number;
}

export function listInstructorCourses(instructorId: string): Promise<InstructorCourseRow[]> {
  return query((db) =>
    db.courses
      .filter((c) => c.instructorId === instructorId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((c) => ({
        ...summarize(db, c),
        completionRate: courseCompletionRate(db, c.id),
        revenue: sumNet(paidPayments(db).filter((p) => p.courseId === c.id)),
      })),
  );
}

export function getInstructorDashboard(instructorId: string) {
  return query((db) => {
    const now = new Date();
    const courses = instructorCourses(db, instructorId);
    const ids = new Set(courses.map((c) => c.id));
    return {
      overview: instructorOverview(db, instructorId, now, 30),
      monthly: monthlyCourseActivity(db, ids, 6, now).map((m) => ({ ...m, date: m.date.toISOString() })),
      courses: courses
        .filter((c) => c.status === "published")
        .map((c) => ({
          ...summarize(db, c),
          completionRate: courseCompletionRate(db, c.id),
        })),
      recentComments: db.comments
        .filter((cm) => {
          const lesson = db.lessons.find((l) => l.id === cm.lessonId);
          return lesson && ids.has(lesson.courseId) && cm.authorId !== instructorId;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 5)
        .map((cm) => {
          const lesson = db.lessons.find((l) => l.id === cm.lessonId) as Lesson;
          return {
            ...cm,
            author: publicUser(db, cm.authorId),
            lesson: { id: lesson.id, title: lesson.title, courseId: lesson.courseId },
          };
        }),
    };
  });
}

export function getInstructorAnalytics(instructorId: string, months: number) {
  return query((db) => {
    const now = new Date();
    const courses = instructorCourses(db, instructorId);
    const ids = new Set(courses.map((c) => c.id));
    const monthly = monthlyCourseActivity(db, ids, months, now);
    return {
      monthly: monthly.map((m) => ({ ...m, date: m.date.toISOString() })),
      totals: monthly.reduce(
        (acc, m) => ({
          enrollments: acc.enrollments + m.enrollments,
          completions: acc.completions + m.completions,
          revenue: acc.revenue + m.revenue,
        }),
        { enrollments: 0, completions: 0, revenue: 0 },
      ),
      distribution: progressDistribution(db, ids),
      perCourse: courses
        .filter((c) => c.status === "published")
        .map((c) => ({
          id: c.id,
          title: c.title,
          learners: courseLearnerCount(db, c.id),
          completionRate: courseCompletionRate(db, c.id),
          // R12 : pas de note affichée sous 3 avis.
          rating: c.reviewCount >= 3 ? c.rating : null,
        })),
    };
  });
}

export type StudentStatus = "active" | "inactive" | "completed";

export interface StudentRow {
  enrollmentId: string;
  user: PublicUser & { email: string };
  course: { id: string; title: string };
  progress: number;
  enrolledAt: string;
  lastActivityAt: string;
  status: StudentStatus;
}

export function listInstructorStudents(instructorId: string): Promise<StudentRow[]> {
  return query((db) => {
    const now = Date.now();
    const courses = instructorCourses(db, instructorId);
    const byId = new Map(courses.map((c) => [c.id, c]));
    return db.enrollments
      .filter((e) => byId.has(e.courseId))
      .map((e) => {
        const course = byId.get(e.courseId) as Course;
        const user = requireUser(db, e.userId);
        const progress = progressPct(
          e,
          courseLessons(db, course).map((l) => l.id),
        );
        const inactive = now - new Date(e.lastActivityAt).getTime() > 30 * 24 * 3600 * 1000;
        return {
          enrollmentId: e.id,
          user: { ...publicUser(db, user.id), email: user.email },
          course: { id: course.id, title: course.title },
          progress,
          enrolledAt: e.enrolledAt,
          lastActivityAt: e.lastActivityAt,
          status: (e.completedAt ? "completed" : inactive ? "inactive" : "active") as StudentStatus,
        };
      })
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  });
}

export function sendMessageToLearner(fromId: string, toId: string, body: string) {
  return mutate((db) => {
    const text = body.trim();
    if (text.length < 2) throw new ValidationError("Votre message est vide.");
    const from = publicUser(db, fromId);
    db.notifications.unshift({
      id: newId("n"),
      userId: toId,
      title: `Message de ${fullName(from)}`,
      message: text.length > 140 ? `${text.slice(0, 137)}…` : text,
      kind: "info",
      read: false,
      createdAt: new Date().toISOString(),
    });
    return true;
  });
}

// ---------- Édition de cours ----------

export interface LessonDraft {
  id?: string;
  title: string;
  type: LessonType;
  durationMin: number;
  /** Mode réel : vidéo placée sur la leçon (absent : inchangée ; null : aucune). */
  videoId?: string | null;
  video?: LessonVideoInfo | null;
  /** Ressources à télécharger (absent : inchangées). */
  resources?: ResourceDraft[];
}

/** Ressource d'une leçon dans l'éditeur : lien https, ou fichier PDF/ZIP (mode réel). */
export interface ResourceDraft {
  id?: string;
  name: string;
  kind: ResourceKind;
  /** Lien d'une ressource `link`. */
  url?: string;
  /** Fichier déjà enregistré sur la ressource. */
  hasFile?: boolean;
  /** Fichier déposé, à placer sur la ressource à l'enregistrement. */
  uploadId?: string;
  fileName?: string;
}

export interface LessonVideoInfo {
  tier: "public" | "enrolled" | "protected";
  status: "uploading" | "processing" | "awaiting_youtube" | "ready" | "failed";
  youtubeId?: string;
}

export interface ModuleDraft {
  id?: string;
  title: string;
  lessons: LessonDraft[];
}

export interface CourseDraft {
  id?: string;
  title: string;
  subtitle: string;
  description: string;
  category: Category;
  level: CourseLevel;
  tags: string[];
  priceEur: number | null;
  coverUrl: string;
  objectives: string[];
  status: Extract<CourseStatus, "draft" | "review">;
  /** Publication souhaitée (ISO 8601) ; null : dès la validation ; absent : inchangée. */
  scheduledAt?: string | null;
  modules: ModuleDraft[];
}

export function getCourseDraft(
  courseId: string,
  instructorId: string,
): Promise<CourseDraft & { status: CourseStatus; reviewNote?: string; trashedAt?: string }> {
  return query((db) => {
    const course = requireCourse(db, courseId);
    if (!canEdit(db, course, instructorId)) throw new NotFoundError("Cours");
    return {
      id: course.id,
      title: course.title,
      subtitle: course.subtitle,
      description: course.description,
      category: course.category,
      level: course.level,
      tags: course.tags,
      priceEur: course.priceEur,
      coverUrl: course.coverUrl,
      objectives: course.objectives,
      status: course.status as CourseDraft["status"],
      reviewNote: course.reviewNote,
      scheduledAt: course.scheduledAt ?? null,
      trashedAt: course.trashedAt,
      modules: courseModules(db, course).map((m) => ({
        id: m.id,
        title: m.title,
        lessons: moduleLessons(db, m).map((l) => ({
          id: l.id,
          title: l.title,
          type: l.type,
          durationMin: l.durationMin,
          resources: l.resources.map((r) =>
            r.kind === "link"
              ? { id: r.id, name: r.name, kind: r.kind, url: r.url }
              : { id: r.id, name: r.name, kind: r.kind, hasFile: true },
          ),
        })),
      })),
    };
  });
}

// ---------- Studio : leçon seule ----------

/** Leçon complète pour l'éditeur du Studio (contenu, quiz avec bonnes réponses, ressources, vidéo). */
export interface EditableLesson {
  id: string;
  title: string;
  type: LessonType;
  access: LessonAccess;
  durationMin: number;
  summary: string;
  content: ContentBlock[];
  quiz: QuizQuestion[];
  resources: ResourceDraft[];
  /** Mode réel : vidéo placée sur la leçon (null : aucune). */
  videoId?: string | null;
  video?: LessonVideoInfo | null;
}

export type LessonSave = Omit<EditableLesson, "id">;

export interface StudioLesson {
  course: { id: string; slug: string; title: string; status: CourseStatus };
  module: { id: string; title: string; position: number };
  lesson: EditableLesson;
  /** Rang dans le module, à partir de 1. */
  position: number;
  previousLessonId: string | null;
  nextLessonId: string | null;
}

function studioLesson(db: Db, course: Course, lessonId: string): StudioLesson {
  const flat = courseModules(db, course).flatMap((m, mi) =>
    moduleLessons(db, m).map((l, li) => ({ module: m, mi, li, lesson: l })),
  );
  const index = flat.findIndex((x) => x.lesson.id === lessonId);
  if (index < 0) throw new NotFoundError("Leçon");
  const { module, mi, li, lesson } = flat[index];
  return {
    course: { id: course.id, slug: course.id, title: course.title, status: course.status },
    module: { id: module.id, title: module.title, position: mi + 1 },
    lesson: {
      id: lesson.id,
      title: lesson.title,
      type: lesson.type,
      access: lesson.access ?? "enrolled",
      durationMin: lesson.durationMin,
      summary: lesson.summary,
      content: structuredClone(lesson.content),
      quiz: structuredClone(lesson.quiz),
      resources: lesson.resources.map((r) =>
        r.kind === "link"
          ? { id: r.id, name: r.name, kind: r.kind, url: r.url }
          : { id: r.id, name: r.name, kind: r.kind, hasFile: true },
      ),
    },
    position: li + 1,
    previousLessonId: flat[index - 1]?.lesson.id ?? null,
    nextLessonId: flat[index + 1]?.lesson.id ?? null,
  };
}

function lessonOfInstructor(db: Db, lessonId: string, instructorId: string) {
  const lesson = db.lessons.find((l) => l.id === lessonId);
  const course = lesson && db.courses.find((c) => c.id === lesson.courseId);
  if (!lesson || !course || !canEdit(db, course, instructorId)) throw new NotFoundError("Leçon");
  return { lesson, course };
}

export function getStudioLesson(lessonId: string, instructorId: string): Promise<StudioLesson> {
  return query((db) => {
    const { course } = lessonOfInstructor(db, lessonId, instructorId);
    return studioLesson(db, course, lessonId);
  });
}

const UNSAFE_LINK = /\]\((?!https:\/\/|mailto:)[^)\s]*\)/;

function blockTexts(block: ContentBlock): string[] {
  switch (block.type) {
    case "paragraph":
    case "callout":
    case "quote":
      return [block.text];
    case "list":
      return block.items;
    case "table":
      return block.rows.flat();
    default:
      return [];
  }
}

/** Enregistre une leçon depuis le Studio, avec les règles de l'API (démo : images en data URL). */
export function saveStudioLesson(
  lessonId: string,
  instructorId: string,
  data: LessonSave,
): Promise<StudioLesson> {
  return mutate((db) => {
    const { lesson, course } = lessonOfInstructor(db, lessonId, instructorId);
    if (course.status === "review")
      throw new ValidationError(
        "Ce cours est en cours de modération : attendez la décision pour le modifier.",
      );
    ensureNotTrashed(course);
    auditAdminEdit(db, course, instructorId, "course.edit", { lessonId });
    if (data.title.trim().length < 3) throw new ValidationError("Titre trop court (3 caractères minimum).");
    for (const block of data.content) {
      if (blockTexts(block).some((t) => UNSAFE_LINK.test(t)))
        throw new ValidationError("Un lien doit commencer par https:// ou mailto:.");
      if (block.type === "image" && (!block.alt.trim() || !block.url))
        throw new ValidationError("Chaque image doit avoir un texte alternatif.");
    }
    for (const q of data.quiz) {
      if (q.options.length < 2 || q.answerIndex < 0 || q.answerIndex >= q.options.length)
        throw new ValidationError("Chaque question a au moins deux réponses, dont la bonne.");
    }
    lesson.title = data.title.trim();
    lesson.type = data.type;
    lesson.access = data.access;
    lesson.durationMin = Math.max(1, Math.round(data.durationMin));
    lesson.summary = data.summary.trim();
    lesson.content = data.content.map((b) =>
      b.type === "image" ? { type: "image", alt: b.alt, caption: b.caption, url: b.url } : b,
    );
    lesson.quiz = data.quiz.map((q) => ({
      ...q,
      id: q.id && !q.id.startsWith("new-") ? q.id : newId(`${lesson.id}-q`),
    }));
    const previous = lesson.resources;
    lesson.resources = data.resources.map((r) => {
      const kept = r.id ? previous.find((p) => p.id === r.id) : undefined;
      return {
        ...kept,
        id: kept?.id ?? newId(`${lesson.id}-r`),
        name: r.name.trim() || "Ressource",
        kind: r.kind,
        url: r.kind === "link" ? (r.url ?? "") : (kept?.url ?? "#"),
      };
    });
    course.updatedAt = new Date().toISOString();
    return studioLesson(db, course, lesson.id);
  });
}

function defaultContent(title: string, type: LessonType): ContentBlock[] {
  if (type === "quiz") return [];
  return [{ type: "paragraph", text: `Contenu de la leçon « ${title} », à compléter par le formateur.` }];
}

function slugId(title: string, db: Db): string {
  const base =
    title
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "cours";
  let id = base;
  let i = 2;
  while (db.courses.some((c) => c.id === id)) id = `${base}-${i++}`;
  return id;
}

const SCHEDULE_MIN_MS = 5 * 60_000;
const SCHEDULE_MAX_MS = 366 * 24 * 3600_000;

/** Mêmes règles que l'API (`apply_schedule`). */
function applySchedule(db: Db, c: Course, value: string | null | undefined, userId: string) {
  if (value === undefined || value === (c.scheduledAt ?? null)) return;
  if (c.status === "published" || c.status === "archived") {
    if (value) throw new ValidationError("Un cours publié ou archivé ne se planifie pas.");
    return;
  }
  if (c.status === "scheduled" && !value)
    throw new ValidationError(
      "Pour retirer la date, annulez la planification (le cours repasse en brouillon).",
    );
  if (value) {
    const delta = new Date(value).getTime() - Date.now();
    if (Number.isNaN(delta) || delta < SCHEDULE_MIN_MS)
      throw new ValidationError("Choisissez une date dans au moins 5 minutes.");
    if (delta > SCHEDULE_MAX_MS)
      throw new ValidationError("La publication se planifie au plus un an à l'avance.");
  }
  c.scheduledAt = value ?? undefined;
  if (c.status === "scheduled") logAuditAs(db, userId, "course.schedule", c.id, { scheduledAt: value });
}

export function saveCourse(instructorId: string, draft: CourseDraft): Promise<Course> {
  return mutate((db) => {
    const now = new Date().toISOString();
    let course = draft.id ? db.courses.find((c) => c.id === draft.id) : undefined;
    if (draft.id && !course) throw new NotFoundError("Cours");
    if (course && !canEdit(db, course, instructorId)) throw new NotFoundError("Cours");
    if (course?.trashedAt)
      throw new ValidationError("Ce cours est dans la corbeille : restaurez-le pour le modifier.");
    if (course) auditAdminEdit(db, course, instructorId, "course.edit");
    if (draft.status === "review" && !draft.modules.some((m) => m.lessons.length > 0)) {
      throw new ValidationError("Ajoutez au moins une leçon avant de soumettre le cours.");
    }

    if (!course) {
      course = {
        id: slugId(draft.title, db),
        title: "",
        subtitle: "",
        description: "",
        category: draft.category,
        level: draft.level,
        tags: [],
        priceEur: null,
        status: "draft",
        instructorId,
        moduleIds: [],
        objectives: [],
        coverUrl: "",
        rating: 0,
        reviewCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      db.courses.push(course);
    }
    const c = course;
    const wasPublished = c.status === "published" || c.status === "scheduled";
    applySchedule(db, c, draft.scheduledAt, instructorId);
    Object.assign(c, {
      title: draft.title.trim(),
      subtitle: draft.subtitle.trim(),
      description: draft.description.trim(),
      category: draft.category,
      level: draft.level,
      tags: draft.tags,
      priceEur: draft.priceEur && draft.priceEur > 0 ? draft.priceEur : null,
      coverUrl: draft.coverUrl || "/images/courses/default.svg",
      objectives: draft.objectives.map((o) => o.trim()).filter(Boolean),
      updatedAt: now,
    });
    // Un cours publié modifié reste publié ; sinon le formateur choisit brouillon ou révision.
    if (!wasPublished) {
      c.status = draft.status;
      if (draft.status === "review") c.reviewNote = undefined;
    }

    // Modules et leçons : on reconstruit la structure à partir du brouillon.
    const keptModuleIds = new Set<string>();
    const keptLessonIds = new Set<string>();
    c.moduleIds = draft.modules.map((md) => {
      let mod = md.id ? db.modules.find((m) => m.id === md.id && m.courseId === c.id) : undefined;
      if (!mod) {
        mod = { id: newId(`${c.id}-m`), courseId: c.id, title: "", lessonIds: [] };
        db.modules.push(mod);
      }
      const m = mod;
      m.title = md.title.trim() || "Module sans titre";
      m.lessonIds = md.lessons.map((ld) => {
        let lesson = ld.id ? db.lessons.find((l) => l.id === ld.id && l.courseId === c.id) : undefined;
        if (!lesson) {
          lesson = {
            id: newId(`${c.id}-l`),
            courseId: c.id,
            moduleId: m.id,
            title: "",
            type: ld.type,
            durationMin: 0,
            summary: "",
            content: [],
            quiz: [],
            resources: [],
          };
          db.lessons.push(lesson);
        }
        const typeChanged = lesson.type !== ld.type;
        lesson.title = ld.title.trim() || "Leçon sans titre";
        lesson.moduleId = m.id;
        lesson.type = ld.type;
        lesson.durationMin = Math.max(1, Math.round(ld.durationMin));
        if (!lesson.summary || typeChanged) lesson.summary = `Leçon « ${lesson.title} ».`;
        if (lesson.content.length === 0 || typeChanged)
          lesson.content = defaultContent(lesson.title, ld.type);
        if (ld.resources) {
          const previous = lesson.resources;
          lesson.resources = ld.resources.map((r) => {
            const kept = r.id ? previous.find((p) => p.id === r.id) : undefined;
            if (r.kind === "link" && !r.url?.startsWith("https://"))
              throw new ValidationError("Le lien d'une ressource doit commencer par https://.");
            return {
              ...kept,
              id: kept?.id ?? newId(`${lesson.id}-r`),
              name: r.name.trim() || "Ressource",
              kind: r.kind,
              url: r.kind === "link" ? (r.url ?? "") : (kept?.url ?? "#"),
            };
          });
        }
        keptLessonIds.add(lesson.id);
        return lesson.id;
      });
      keptModuleIds.add(m.id);
      return m.id;
    });
    db.modules = db.modules.filter((m) => m.courseId !== c.id || keptModuleIds.has(m.id));
    db.lessons = db.lessons.filter((l) => l.courseId !== c.id || keptLessonIds.has(l.id));

    if (c.status === "review" && !wasPublished) {
      for (const admin of db.users.filter((u) => u.role === "admin")) {
        db.notifications.unshift({
          id: newId("n"),
          userId: admin.id,
          title: "Nouveau cours à modérer",
          message: `« ${c.title} » attend votre validation.`,
          kind: "warning",
          read: false,
          createdAt: now,
          link: "/studio/moderation",
        });
      }
    }
    return c;
  });
}

export function duplicateCourse(instructorId: string, courseId: string): Promise<Course> {
  return mutate((db) => {
    const source = requireCourse(db, courseId);
    if (!canEdit(db, source, instructorId)) throw new NotFoundError("Cours");
    ensureNotTrashed(source);
    const now = new Date().toISOString();
    const id = slugId(`${source.title} copie`, db);
    const moduleIds: string[] = [];
    for (const m of courseModules(db, source)) {
      const newModuleId = newId(`${id}-m`);
      const lessonIds = moduleLessons(db, m).map((l) => {
        const copy: Lesson = {
          ...structuredClone(l),
          id: newId(`${id}-l`),
          courseId: id,
          moduleId: newModuleId,
        };
        db.lessons.push(copy);
        return copy.id;
      });
      db.modules.push({ id: newModuleId, courseId: id, title: m.title, lessonIds });
      moduleIds.push(newModuleId);
    }
    const copy: Course = {
      ...structuredClone(source),
      id,
      title: `${source.title} (copie)`,
      status: "draft",
      moduleIds,
      rating: 0,
      reviewCount: 0,
      createdAt: now,
      updatedAt: now,
      publishedAt: undefined,
      reviewNote: undefined,
    };
    db.courses.push(copy);
    return copy;
  });
}

/** Revue facultative d'un cours publié, qui reste en ligne (R11). */
export function requestCourseReview(instructorId: string, courseId: string) {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    if (course.instructorId !== instructorId) throw new NotFoundError("Cours");
    if (course.status !== "published" || course.revisionRequestedAt)
      throw new ValidationError("Une revue ne se demande que pour un cours publié, une fois à la fois.");
    const now = new Date().toISOString();
    course.revisionRequestedAt = now;
    const instructor = publicUser(db, instructorId);
    for (const admin of db.users.filter((u) => u.role === "admin")) {
      db.notifications.unshift({
        id: newId("n"),
        userId: admin.id,
        title: "Revue de cours demandée",
        message: `${fullName(instructor)} demande une revue de « ${course.title} », qui reste en ligne.`,
        kind: "warning",
        read: false,
        createdAt: now,
        link: "/studio/moderation",
      });
    }
    return course;
  });
}

export function setCourseArchived(instructorId: string, courseId: string, archived: boolean) {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    if (!canEdit(db, course, instructorId)) throw new NotFoundError("Cours");
    ensureNotTrashed(course);
    if (course.status === "review")
      throw new ValidationError("Un cours en cours de modération ne peut pas être archivé.");
    if (archived === (course.status === "archived"))
      throw new ValidationError(archived ? "Ce cours est déjà archivé." : "Ce cours n'est pas archivé.");
    auditAdminEdit(db, course, instructorId, archived ? "course.archive" : "course.unarchive");
    course.status = archived ? "archived" : "draft";
    course.scheduledAt = undefined;
    course.updatedAt = new Date().toISOString();
    return course;
  });
}

// ---------- Administration ----------

/** Action d'une personne précise (formateur ou admin) ; `null` : la tâche de fond. */
function logAuditAs(
  db: Db,
  actorId: string | null,
  action: string,
  courseId: string,
  details: Record<string, unknown> = {},
) {
  db.audit.unshift({
    id: newId("a"),
    actorId: actorId ?? undefined,
    action,
    targetType: "course",
    targetId: courseId,
    details,
    createdAt: new Date().toISOString(),
  });
}

export interface AdminReviewRow {
  id: string;
  course: { id: string; title: string };
  author: PublicUser;
  rating: number;
  body: string;
  createdAt: string;
  updatedAt: string;
  hidden: boolean;
  hiddenReason?: string;
}

export type ReviewState = "visible" | "hidden" | "all";

export function listAdminReviews(state: ReviewState = "all"): Promise<AdminReviewRow[]> {
  return query((db) =>
    db.reviews
      .filter((r) => state === "all" || (state === "hidden") === Boolean(r.hiddenAt))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((r) => {
        const course = requireCourse(db, r.courseId);
        return {
          id: r.id,
          course: { id: course.id, title: course.title },
          author: publicUser(db, r.userId),
          rating: r.rating,
          body: r.body,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          hidden: Boolean(r.hiddenAt),
          hiddenReason: r.hiddenReason,
        };
      }),
  );
}

export function setReviewHidden(reviewId: string, hidden: boolean, reason?: string) {
  return mutate((db) => {
    const review = db.reviews.find((r) => r.id === reviewId);
    if (!review) throw new NotFoundError("Avis");
    const course = requireCourse(db, review.courseId);
    if (hidden) {
      if ((reason?.trim().length ?? 0) < 5)
        throw new ValidationError("Indiquez le motif (5 caractères au moins).");
      if (!review.hiddenAt) {
        review.hiddenAt = new Date().toISOString();
        review.hiddenReason = reason?.trim();
        logAudit(db, "review.hide", "review", review.id, {
          reason: review.hiddenReason,
          course: course.title,
        });
      }
    } else if (review.hiddenAt) {
      review.hiddenAt = undefined;
      review.hiddenReason = undefined;
      logAudit(db, "review.show", "review", review.id, { course: course.title });
    }
    return review;
  });
}

export interface AdminPaymentRow {
  id: string;
  user: { id: string; firstName: string; lastName: string; email: string };
  course: { id: string; title: string };
  /** Montant TTC et TVA comprise. */
  amountEur: number;
  taxEur: number;
  country?: string;
  status: "paid" | "refunded";
  paidAt: string;
  refundedAt?: string;
  /** Mode réel : remboursement demandé à Stripe, en attente de sa confirmation. */
  refundRequestedAt?: string;
}

function paymentRow(db: Db, p: Payment): AdminPaymentRow {
  const user = db.users.find((u) => u.id === p.userId);
  const course = requireCourse(db, p.courseId);
  return {
    id: p.id,
    user: {
      id: p.userId,
      firstName: user?.firstName ?? "",
      lastName: user?.lastName ?? "",
      email: user?.email ?? "",
    },
    course: { id: course.id, title: course.title },
    amountEur: p.amountEur,
    taxEur: paymentTax(p),
    country: "FR",
    status: p.status ?? "paid",
    paidAt: p.paidAt,
    refundedAt: p.refundedAt,
  };
}

/** Paiements, les plus récents d'abord (admin). */
export function listAdminPayments(): Promise<AdminPaymentRow[]> {
  return query((db) =>
    [...db.payments].sort((a, b) => b.paidAt.localeCompare(a.paidAt)).map((p) => paymentRow(db, p)),
  );
}

/**
 * Remboursement (R3) : accès au cours retiré, certificat révoqué, avis masqué ; l'apprenant est
 * prévenu. En mode réel, ces effets suivent la confirmation de Stripe.
 */
export function refundPayment(paymentId: string, reason: string): Promise<AdminPaymentRow> {
  return mutate((db) => {
    const payment = db.payments.find((p) => p.id === paymentId);
    if (!payment) throw new NotFoundError("Paiement");
    if (payment.status === "refunded") throw new ValidationError("Ce paiement est déjà remboursé.");
    if (reason.trim().length < 5) throw new ValidationError("Indiquez le motif (5 caractères au moins).");
    const course = requireCourse(db, payment.courseId);
    const now = new Date().toISOString();
    payment.status = "refunded";
    payment.refundedAt = now;
    db.enrollments = db.enrollments.filter(
      (e) => !(e.userId === payment.userId && e.courseId === payment.courseId),
    );
    for (const c of db.certificates) {
      if (c.userId === payment.userId && c.courseId === payment.courseId) c.revoked = true;
    }
    for (const r of db.reviews) {
      if (r.userId === payment.userId && r.courseId === payment.courseId && !r.hiddenAt) {
        r.hiddenAt = now;
        r.hiddenReason = "Cours remboursé";
      }
    }
    logAudit(db, "payment.refund", "payment", payment.id, { reason: reason.trim(), course: course.title });
    db.notifications.unshift({
      id: newId("n"),
      userId: payment.userId,
      title: "Remboursement effectué",
      message: `Votre achat du cours « ${course.title} » a été remboursé ; l'accès au cours est retiré.`,
      kind: "info",
      read: false,
      createdAt: now,
    });
    return paymentRow(db, payment);
  });
}

export interface AuditEntryView extends AuditEntry {
  actor?: PublicUser;
  /** Libellé lisible de la cible (titre du cours, nom du compte). */
  targetLabel?: string;
}

export interface AuditFilter {
  /** Préfixe d'action, par exemple « course. ». */
  action?: string;
  targetType?: string;
}

export function listAuditLog(filter: AuditFilter = {}): Promise<AuditEntryView[]> {
  return query((db) =>
    db.audit
      .filter(
        (e) =>
          (!filter.action || e.action.startsWith(filter.action)) &&
          (!filter.targetType || e.targetType === filter.targetType),
      )
      .map((e) => {
        let targetLabel: string | undefined;
        if (e.targetType === "course") targetLabel = db.courses.find((c) => c.id === e.targetId)?.title;
        if (e.targetType === "user") {
          const u = db.users.find((x) => x.id === e.targetId);
          if (u) targetLabel = `${fullName(u)} (${u.email})`;
        }
        if (e.targetType === "payment") {
          const p = db.payments.find((x) => x.id === e.targetId);
          const c = p && db.courses.find((x) => x.id === p.courseId);
          if (p && c) targetLabel = `Achat de « ${c.title} » par ${fullName(publicUser(db, p.userId))}`;
        }
        if (e.targetType === "message_report") {
          const report = db.messageReports.find((x) => x.id === e.targetId);
          const m = db.messages.find((x) => x.id === report?.messageId);
          const link = db.mentorships.find((x) => x.id === m?.mentorshipId);
          if (m && link)
            targetLabel = `Message de ${fullName(publicUser(db, m.sender === "tutor" ? link.tutorId : link.learnerId))}`;
        }
        if (e.targetType === "review") {
          const r = db.reviews.find((x) => x.id === e.targetId);
          const c = r && db.courses.find((x) => x.id === r.courseId);
          if (r && c) targetLabel = `Avis de ${fullName(publicUser(db, r.userId))} sur « ${c.title} »`;
        }
        return { ...e, actor: e.actorId ? publicUser(db, e.actorId) : undefined, targetLabel };
      }),
  );
}

export function getAdminDashboard() {
  return query((db) => {
    const now = new Date();
    const revenue = monthlyCourseActivity(db, null, 6, now);
    const users = monthlyNewUsers(db, 6, now);
    return {
      overview: adminOverview(db, now),
      monthly: revenue.map((m, i) => ({
        key: m.key,
        date: m.date.toISOString(),
        revenue: m.revenue,
        newUsers: users[i].users,
      })),
      recentUsers: [...db.users]
        .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
        .slice(0, 5)
        .map((u) => ({ ...publicUser(db, u.id), email: u.email, joinedAt: u.joinedAt })),
      latestCourses: [...db.courses]
        .filter((c) => c.status !== "archived")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 5)
        .map((c) => summarize(db, c)),
    };
  });
}

export interface AdminUserRow {
  user: User;
  enrollments: number;
  coursesOwned: number;
}

export function listUsers(): Promise<AdminUserRow[]> {
  return query((db) =>
    [...db.users]
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt))
      .map((user) => ({
        user,
        enrollments: db.enrollments.filter((e) => e.userId === user.id).length,
        coursesOwned: db.courses.filter((c) => c.instructorId === user.id).length,
      })),
  );
}

export interface NewUserInput {
  firstName: string;
  lastName: string;
  email: string;
  role: Role;
}

export function createUser(input: NewUserInput) {
  return mutate((db) => {
    const email = input.email.trim().toLowerCase();
    if (db.users.some((u) => u.email.toLowerCase() === email)) {
      throw new ValidationError("Un compte existe déjà avec cette adresse e-mail.");
    }
    const now = new Date().toISOString();
    const user: User = {
      id: newId("u"),
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      email,
      role: input.role,
      status: "active",
      joinedAt: now,
      lastActiveAt: now,
      bio: "",
      location: "",
      interests: [],
      preferences: {
        courseUpdates: true,
        learningReminders: true,
        mentoring: true,
        promotions: false,
        newsletter: false,
      },
    };
    db.users.push(user);
    logAudit(db, "user.create", "user", user.id, { role: user.role });
    return user;
  });
}

const PROTECTED_USERS = new Set(["u-marie", "u-jean", "u-camille"]);

export function setUserRole(userId: string, role: Role) {
  return mutate((db) => {
    if (PROTECTED_USERS.has(userId))
      throw new ValidationError("Les comptes de démonstration ne peuvent pas changer de rôle.");
    const u = requireUser(db, userId);
    if (u.role !== role) logAudit(db, "user.role", "user", u.id, { before: u.role, after: role });
    if (u.role !== role) closeMentorships(db, u.id);
    u.role = role;
    return u;
  });
}

export function setUserStatus(userId: string, status: UserStatus) {
  return mutate((db) => {
    if (PROTECTED_USERS.has(userId))
      throw new ValidationError("Les comptes de démonstration ne peuvent pas être suspendus.");
    const u = requireUser(db, userId);
    if (u.status !== status)
      logAudit(db, status === "suspended" ? "user.suspend" : "user.reactivate", "user", u.id);
    u.status = status;
    return u;
  });
}

export interface PendingYoutube {
  videoId: string;
  lessonTitle: string;
  /** Fichier à publier sur la chaîne LearnHub (absent tant que le stockage des médias n'est pas là). */
  downloadUrl?: string;
}

export interface ModerationItem extends CourseSummary {
  pendingYoutube: PendingYoutube[];
}

export type ModerationDecision = "publish" | "reject" | "unpublish" | "approve_revision";

export function listModerationCourses(): Promise<ModerationItem[]> {
  return query((db) =>
    db.courses
      .filter((c) => c.status !== "archived")
      .sort((a, b) => {
        // À valider, puis revues demandées, puis le reste (comme l'API).
        const rank = (c: Course) => (c.status === "review" ? 0 : c.revisionRequestedAt ? 1 : 2);
        return rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt);
      })
      .map((c) => ({ ...summarize(db, c), pendingYoutube: [] })),
  );
}

export function moderateCourse(
  courseId: string,
  decision: ModerationDecision,
  note?: string,
  _youtubeIds: { videoId: string; youtubeId: string }[] = [],
) {
  return mutate((db) => {
    const course = requireCourse(db, courseId);
    const now = new Date().toISOString();
    if ((decision === "reject" || decision === "unpublish") && (note?.trim().length ?? 0) < 10)
      throw new ValidationError("Indiquez le motif (10 caractères au moins).");
    const allowed =
      decision === "unpublish"
        ? course.status === "published" || course.status === "scheduled"
        : decision === "approve_revision"
          ? course.status === "published" && Boolean(course.revisionRequestedAt)
          : course.status === "review";
    if (!allowed) throw new ValidationError("Cette décision ne s'applique pas au statut actuel du cours.");
    const before = course.status;
    const scheduled =
      decision === "publish" && Boolean(course.scheduledAt) && new Date(course.scheduledAt ?? 0) > new Date();
    if (scheduled) {
      // Date souhaitée par le formateur : publié à l'heure (tâche de fond de l'API ; ici, à la lecture).
      course.status = "scheduled";
      course.reviewNote = undefined;
      course.revisionRequestedAt = undefined;
    } else if (decision === "publish") {
      course.status = "published";
      course.publishedAt = now;
      course.scheduledAt = undefined;
      course.reviewNote = undefined;
      course.revisionRequestedAt = undefined;
    } else if (decision === "approve_revision") {
      course.revisionRequestedAt = undefined;
    } else {
      course.status = "draft";
      course.reviewNote = note?.trim();
      course.revisionRequestedAt = undefined;
      if (decision === "unpublish") course.scheduledAt = undefined;
    }
    course.updatedAt = now;
    logAudit(db, `course.${decision}`, "course", course.id, {
      before,
      after: course.status,
      ...(note?.trim() && (decision === "reject" || decision === "unpublish") ? { note: note.trim() } : {}),
    });
    db.notifications.unshift({
      id: newId("n"),
      userId: course.instructorId,
      title: {
        publish: scheduled ? "Cours validé et planifié" : "Cours publié",
        reject: "Cours refusé",
        unpublish: "Cours retiré du catalogue",
        approve_revision: "Revue validée",
      }[decision],
      message: {
        publish: scheduled
          ? `« ${course.title} » est validé : il sera publié à la date prévue.`
          : `« ${course.title} » est maintenant visible dans le catalogue.`,
        reject: `« ${course.title} » a été refusé : ${course.reviewNote}`,
        unpublish: `« ${course.title} » a été dépublié : ${course.reviewNote}`,
        approve_revision: `La revue de « ${course.title} » est validée : le cours reste en ligne.`,
      }[decision],
      kind: decision === "publish" || decision === "approve_revision" ? "success" : "warning",
      read: false,
      createdAt: now,
      link: `/studio/courses/${course.id}/edit`,
    });
    return course;
  });
}

/** Total des montants de plusieurs mois. */
function addMoney(items: MoneyBreakdown[]): MoneyBreakdown {
  const c = (n: number) => Math.round(n * 100) / 100;
  return items.reduce<MoneyBreakdown>(
    (t, m) => ({
      sales: t.sales + m.sales,
      gross: c(t.gross + m.gross),
      tax: c(t.tax + m.tax),
      refunds: t.refunds + m.refunds,
      refundsAmount: c(t.refundsAmount + m.refundsAmount),
      net: c(t.net + m.net),
    }),
    { sales: 0, gross: 0, tax: 0, refunds: 0, refundsAmount: 0, net: 0 },
  );
}

export interface InstructorPayout {
  id: string;
  name: string;
  email: string;
  /** Un élément par mois du rapport (même ordre que `monthly`). */
  monthly: (MoneyBreakdown & { key: string })[];
  total: MoneyBreakdown;
}

export function getAdminReports(months: number) {
  return query((db) => {
    const now = new Date();
    const activity = monthlyCourseActivity(db, null, months, now);
    const users = monthlyNewUsers(db, months, now);
    const inMonth = (key: string) => (iso: string) => monthKey(new Date(iso)) === key;
    const money = activity.map((m) => moneyBreakdown(db.payments, inMonth(m.key)));
    const instructorOf = (courseId: string) => db.courses.find((c) => c.id === courseId)?.instructorId;
    const perInstructor: InstructorPayout[] = [
      ...new Set(db.payments.map((p) => instructorOf(p.courseId)).filter(Boolean) as string[]),
    ]
      .map((id) => {
        const payments = db.payments.filter((p) => instructorOf(p.courseId) === id);
        const monthly = activity.map((m) => ({ key: m.key, ...moneyBreakdown(payments, inMonth(m.key)) }));
        const user = db.users.find((u) => u.id === id);
        return {
          id,
          name: fullName(publicUser(db, id)),
          email: user?.email ?? "",
          monthly,
          total: addMoney(monthly),
        };
      })
      .filter((p) => p.total.sales > 0 || p.total.refunds > 0)
      .sort((a, b) => b.total.net - a.total.net || a.name.localeCompare(b.name));
    return {
      monthly: activity.map((m, i) => ({
        key: m.key,
        date: m.date.toISOString(),
        enrollments: m.enrollments,
        completions: m.completions,
        revenue: m.revenue,
        newUsers: users[i].users,
        money: money[i],
      })),
      totals: addMoney(money),
      perInstructor,
      perCourse: db.courses
        .filter((c) => c.status === "published")
        .map((c) => ({
          id: c.id,
          title: c.title,
          instructor: fullName(publicUser(db, c.instructorId)),
          learners: courseLearnerCount(db, c.id),
          completionRate: courseCompletionRate(db, c.id),
          revenue: sumNet(paidPayments(db).filter((p) => p.courseId === c.id)),
        }))
        .sort((a, b) => b.learners - a.learners),
    };
  });
}

// ---------- Studio : listes, actions groupées, recherche ----------

export type StudioCourseTab = "all" | "published" | "scheduled" | "draft" | "review" | "archived" | "trash";
export type StudioCourseSort = "updated" | "title" | "learners" | "created";
export type SortOrder = "asc" | "desc";
export type StudioPageSize = 10 | 25 | 50 | 100;

export interface StudioCourseQuery {
  tab?: StudioCourseTab;
  q?: string;
  category?: Category;
  instructorId?: string;
  sort?: StudioCourseSort;
  order?: SortOrder;
  page?: number;
  pageSize?: StudioPageSize;
}

export interface StudioCourseRow {
  course: Course;
  instructor: PublicUser;
  lessonCount: number;
  learnerCount: number;
  /** Chiffre d'affaires hors taxes, en euros (paiements non remboursés). */
  revenue: number;
}

/** Page d'une liste du Studio : `counts` donne le total de chaque onglet (sans la recherche). */
export interface StudioPage<T> {
  items: T[];
  total: number;
  counts: Record<string, number>;
  page: number;
  pageSize: number;
}

export type StudioLessonTab = "all" | LessonType;

export interface StudioLessonQuery {
  tab?: StudioLessonTab;
  q?: string;
  courseId?: string;
  access?: LessonAccess;
  page?: number;
  pageSize?: StudioPageSize;
}

export interface StudioLessonRow {
  id: string;
  title: string;
  type: LessonType;
  access: LessonAccess;
  durationMin: number;
  hasVideo: boolean;
  quizCount: number;
  course: { id: string; slug: string; title: string; status: CourseStatus };
  module: { id: string; title: string; position: number };
  /** Rang dans le module, à partir de 1. */
  position: number;
}

export type CourseBulkAction =
  | { action: "archive" }
  | { action: "unarchive" }
  | { action: "trash" }
  | { action: "restore" }
  | { action: "delete" }
  | { action: "set_category"; category: Category };
export type LessonBulkAction = { action: "set_access"; access: LessonAccess };

export interface BulkResult {
  id: string;
  ok: boolean;
  code?: string;
  message?: string;
}

export interface BulkOutcome {
  results: BulkResult[];
  done: number;
  failed: number;
}

export type SearchKind = "course" | "lesson" | "user" | "certificate" | "payment";

export interface SearchHit {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle: string;
  /** Adresse dans l'application. */
  href: string;
}

const STATUS_TABS: CourseStatus[] = ["published", "scheduled", "draft", "review", "archived"];
const LESSON_TYPES: LessonType[] = ["video", "reading", "quiz", "exercise"];

function inScope(db: Db, userId: string): Course[] {
  const user = requireUser(db, userId);
  return user.role === "admin" ? db.courses : db.courses.filter((c) => c.instructorId === userId);
}

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const matches = (term: string, ...texts: string[]) => texts.some((t) => fold(t).includes(fold(term)));

function paginate<T>(rows: T[], page = 1, pageSize: StudioPageSize = 25) {
  const start = (Math.max(1, page) - 1) * pageSize;
  return { items: rows.slice(start, start + pageSize), page: Math.max(1, page), pageSize };
}

export function listStudioCourses(
  userId: string,
  q: StudioCourseQuery = {},
): Promise<StudioPage<StudioCourseRow>> {
  return query((db) => {
    let scope = inScope(db, userId);
    if (q.category) scope = scope.filter((c) => c.category === q.category);
    if (q.instructorId) scope = scope.filter((c) => c.instructorId === q.instructorId);
    // La corbeille n'apparaît que dans son onglet.
    const base = scope.filter((c) => !c.trashedAt);
    const trashed = scope.filter((c) => c.trashedAt);
    const counts: Record<string, number> = {
      all: base.length,
      ...Object.fromEntries(STATUS_TABS.map((t) => [t, base.filter((c) => c.status === t).length])),
      trash: trashed.length,
    };
    const tab = q.tab ?? "all";
    const term = q.q?.trim();
    const rows = (tab === "trash" ? trashed : base)
      .filter((c) => tab === "all" || tab === "trash" || c.status === tab)
      .filter((c) => !term || matches(term, c.title, c.id))
      .map((c) => ({
        course: c,
        instructor: publicUser(db, c.instructorId),
        lessonCount: courseLessons(db, c).length,
        learnerCount: courseLearnerCount(db, c.id),
        revenue: sumNet(paidPayments(db).filter((p) => p.courseId === c.id)),
      }));
    const sort = q.sort ?? "updated";
    const key = (r: StudioCourseRow): string | number =>
      sort === "title"
        ? r.course.title.toLowerCase()
        : sort === "learners"
          ? r.learnerCount
          : sort === "created"
            ? r.course.createdAt
            : r.course.updatedAt;
    const dir = (q.order ?? (sort === "title" ? "asc" : "desc")) === "asc" ? 1 : -1;
    rows.sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : 0));
    return { ...paginate(rows, q.page, q.pageSize), total: rows.length, counts };
  });
}

export function listStudioLessons(
  userId: string,
  q: StudioLessonQuery = {},
): Promise<StudioPage<StudioLessonRow>> {
  return query((db) => {
    let courses = inScope(db, userId).filter((c) => !c.trashedAt);
    if (q.courseId) courses = courses.filter((c) => c.id === q.courseId);
    const term = q.q?.trim();
    const all: StudioLessonRow[] = [...courses]
      .sort((a, b) => a.title.localeCompare(b.title, "fr"))
      .flatMap((course) =>
        courseModules(db, course).flatMap((m, mi) =>
          moduleLessons(db, m).map((l, li) => ({
            id: l.id,
            title: l.title,
            type: l.type,
            access: l.access ?? "enrolled",
            durationMin: l.durationMin,
            hasVideo: l.type === "video",
            quizCount: l.quiz.length,
            course: { id: course.id, slug: course.id, title: course.title, status: course.status },
            module: { id: m.id, title: m.title, position: mi + 1 },
            position: li + 1,
          })),
        ),
      )
      .filter((l) => !q.access || l.access === q.access);
    const counts = Object.fromEntries([
      ["all", all.length],
      ...LESSON_TYPES.map((t) => [t, all.filter((l) => l.type === t).length]),
    ]);
    const tab = q.tab ?? "all";
    const rows = all.filter((l) => (tab === "all" || l.type === tab) && (!term || matches(term, l.title)));
    return { ...paginate(rows, q.page, q.pageSize), total: rows.length, counts };
  });
}

function bulkFailure(id: string, e: unknown): BulkResult {
  const code = e instanceof NotFoundError ? "not_found" : "validation_error";
  return { id, ok: false, code, message: e instanceof Error ? e.message : "Action impossible." };
}

function outcome(results: BulkResult[]): BulkOutcome {
  const done = results.filter((r) => r.ok).length;
  return { results, done, failed: results.length - done };
}

/** Chaque cours est traité à part : un échec n'annule pas les autres. */
export async function bulkStudioCourses(
  userId: string,
  ids: string[],
  action: CourseBulkAction,
): Promise<BulkOutcome> {
  const results: BulkResult[] = [];
  for (const id of ids) {
    try {
      if (action.action === "set_category") {
        await mutate((db) => {
          const course = requireCourse(db, id);
          if (!canEdit(db, course, userId)) throw new NotFoundError("Cours");
          ensureNotTrashed(course);
          if (course.status === "review") throw new ValidationError("Ce cours est en cours de modération.");
          auditAdminEdit(db, course, userId, "course.edit", { category: action.category });
          course.category = action.category;
          course.updatedAt = new Date().toISOString();
        });
      } else if (action.action === "trash") {
        await trashCourse(userId, id);
      } else if (action.action === "restore") {
        await restoreCourse(userId, id);
      } else if (action.action === "delete") {
        await deleteCourse(userId, id);
      } else {
        await setCourseArchived(userId, id, action.action === "archive");
      }
      results.push({ id, ok: true });
    } catch (e) {
      results.push(bulkFailure(id, e));
    }
  }
  return outcome(results);
}

export async function bulkStudioLessons(
  userId: string,
  ids: string[],
  action: LessonBulkAction,
): Promise<BulkOutcome> {
  const results: BulkResult[] = [];
  for (const id of ids) {
    try {
      await mutate((db) => {
        const { lesson, course } = lessonOfInstructor(db, id, userId);
        ensureNotTrashed(course);
        if (course.status === "review") throw new ValidationError("Ce cours est en cours de modération.");
        auditAdminEdit(db, course, userId, "course.edit", { lessonId: id, access: action.access });
        lesson.access = action.access;
        course.updatedAt = new Date().toISOString();
      });
      results.push({ id, ok: true });
    } catch (e) {
      results.push(bulkFailure(id, e));
    }
  }
  return outcome(results);
}

const SEARCH_LIMIT = 5;
const STATUS_WORDS: Record<CourseStatus, string> = {
  draft: "Brouillon",
  review: "En modération",
  scheduled: "Planifié",
  published: "Publié",
  archived: "Archivé",
};

/** Recherche globale du Studio : cours et leçons du périmètre, personnes, certificats et paiements. */
export function studioSearch(userId: string, term: string): Promise<SearchHit[]> {
  return query((db) => {
    const t = term.trim();
    if (t.length < 2) return [];
    const user = requireUser(db, userId);
    const courses = inScope(db, userId).filter((c) => !c.trashedAt);
    const hits: SearchHit[] = [];
    for (const c of courses.filter((c) => matches(t, c.title, c.id)).slice(0, SEARCH_LIMIT))
      hits.push({
        kind: "course",
        id: c.id,
        title: c.title,
        subtitle: `${STATUS_WORDS[c.status]} · ${c.category}`,
        href: `/studio/courses/${c.id}/edit`,
      });
    const lessons = courses
      .flatMap((c) => courseLessons(db, c).map((l) => ({ l, c })))
      .filter(({ l }) => matches(t, l.title))
      .slice(0, SEARCH_LIMIT);
    for (const { l, c } of lessons)
      hits.push({
        kind: "lesson",
        id: l.id,
        title: l.title,
        subtitle: c.title,
        href: `/studio/lessons/${l.id}`,
      });
    const people =
      user.role === "admin"
        ? db.users
        : db.users.filter((u) =>
            db.enrollments.some((e) => e.userId === u.id && courses.some((c) => c.id === e.courseId)),
          );
    for (const u of people.filter((u) => matches(t, fullName(u), u.email)).slice(0, SEARCH_LIMIT))
      hits.push({
        kind: "user",
        id: u.id,
        title: fullName(u),
        subtitle: u.email,
        href:
          user.role === "admin"
            ? `/studio/users?q=${encodeURIComponent(u.email)}`
            : `/studio/students?q=${encodeURIComponent(u.email)}`,
      });
    if (user.role === "admin") {
      for (const cert of db.certificates
        .filter((x) => x.code.toLowerCase().startsWith(t.toLowerCase()))
        .slice(0, SEARCH_LIMIT))
        hits.push({
          kind: "certificate",
          id: cert.id,
          title: cert.code,
          subtitle: `${fullName(publicUser(db, cert.userId))} · ${requireCourse(db, cert.courseId).title}`,
          href: `/verify/${cert.code}`,
        });
    }
    return hits;
  });
}

// ---------- Studio : planification et corbeille (lot 3) ----------

function editableCourse(db: Db, userId: string, courseId: string): Course {
  const course = requireCourse(db, courseId);
  if (!canEdit(db, course, userId)) throw new NotFoundError("Cours");
  return course;
}

/** Cours planifié (déjà validé) publié tout de suite. */
export function publishCourseNow(userId: string, courseId: string): Promise<Course> {
  return mutate((db) => {
    const course = editableCourse(db, userId, courseId);
    if (course.status !== "scheduled")
      throw new ValidationError("Seul un cours planifié peut être publié tout de suite.");
    const now = new Date().toISOString();
    logAuditAs(db, userId, "course.publish", course.id, {
      before: "scheduled",
      after: "published",
      scheduledAt: course.scheduledAt,
    });
    course.status = "published";
    course.publishedAt = now;
    course.scheduledAt = undefined;
    course.updatedAt = now;
    return course;
  });
}

/** Annule la planification : le cours repasse en brouillon, à resoumettre. */
export function unscheduleCourse(userId: string, courseId: string): Promise<Course> {
  return mutate((db) => {
    const course = editableCourse(db, userId, courseId);
    if (course.status !== "scheduled") throw new ValidationError("Ce cours n'est pas planifié.");
    logAuditAs(db, userId, "course.unschedule", course.id, { scheduledAt: course.scheduledAt });
    course.status = "draft";
    course.scheduledAt = undefined;
    course.updatedAt = new Date().toISOString();
    return course;
  });
}

export function trashCourse(userId: string, courseId: string): Promise<Course> {
  return mutate((db) => {
    const course = editableCourse(db, userId, courseId);
    ensureNotTrashed(course);
    if (course.status !== "draft" && course.status !== "archived")
      throw new ValidationError(
        "Seuls un brouillon ou un cours archivé vont à la corbeille : archivez d'abord le cours.",
      );
    const now = new Date().toISOString();
    course.trashedAt = now;
    course.updatedAt = now;
    logAuditAs(db, userId, "course.trash", course.id, { title: course.title });
    return course;
  });
}

export function restoreCourse(userId: string, courseId: string): Promise<Course> {
  return mutate((db) => {
    const course = editableCourse(db, userId, courseId);
    if (!course.trashedAt) throw new ValidationError("Ce cours n'est pas dans la corbeille.");
    course.trashedAt = undefined;
    course.updatedAt = new Date().toISOString();
    logAuditAs(db, userId, "course.restore", course.id, { title: course.title });
    return course;
  });
}

/** Suppression définitive : seulement depuis la corbeille, et jamais d'inscrit ni de paiement. */
export function deleteCourse(userId: string, courseId: string): Promise<void> {
  return mutate((db) => {
    const course = editableCourse(db, userId, courseId);
    if (!course.trashedAt) throw new ValidationError("Mettez d'abord le cours à la corbeille.");
    const history =
      db.enrollments.some((e) => e.courseId === course.id) ||
      db.payments.some((p) => p.courseId === course.id) ||
      db.certificates.some((c) => c.courseId === course.id);
    if (history)
      throw new ValidationError(
        "Ce cours a eu des inscrits ou des paiements : il ne peut pas être supprimé, seulement archivé.",
      );
    logAuditAs(db, userId, "course.delete", course.id, { title: course.title });
    const lessonIds = new Set(db.modules.filter((m) => m.courseId === course.id).flatMap((m) => m.lessonIds));
    db.lessons = db.lessons.filter((l) => !lessonIds.has(l.id));
    db.modules = db.modules.filter((m) => m.courseId !== course.id);
    db.reviews = db.reviews.filter((r) => r.courseId !== course.id);
    db.courses = db.courses.filter((c) => c.id !== course.id);
  });
}
