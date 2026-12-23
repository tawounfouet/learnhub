import * as mock from "@/data/api";
import type {
  CertificateView,
  CommentView,
  CompletionResult,
  CourseDraft,
  CourseDetail,
  CourseSummary,
  AdminPaymentRow,
  AdminReviewRow,
  CheckoutResult,
  LessonSave,
  StudioLesson,
  BulkOutcome,
  CourseBulkAction,
  LessonBulkAction,
  SearchHit,
  StudioCourseQuery,
  StudioCourseRow,
  StudioLessonQuery,
  StudioLessonRow,
  StudioPage,
  AdminUserRow,
  AuditEntryView,
  AuditFilter,
  InstructorCourseRow,
  LearnerProgress,
  NewUserInput,
  ModerationDecision,
  ModerationItem,
  MyCourse,
  ProfileInput,
  ReviewInput,
  ReviewState,
  StudentRow,
  ReviewSummary,
  ReviewView,
} from "@/data/api";
import type {
  ContentBlock,
  Category,
  CertificateVerification,
  Comment,
  Notification,
  Course,
  Enrollment,
  Lesson,
  NotificationPreferences,
  Playback,
  QuizAnswer,
  QuizAttemptResult,
  Review,
  Role,
  User,
  UserStatus,
} from "@/domain/types";
import type { MoneyBreakdown } from "@/domain/selectors";
import { NotAvailableError } from "@/lib/errors";
import { dataUrlToBlob, extensionFor, uploadFile } from "./uploads";
import { client, setCsrfToken, unwrap, type Schemas } from "./client";
import {
  toPublicUser,
  listMentees,
  proposeMentorship,
  endMentorshipAsTutor,
  listGivenAssignments,
  getGivenAssignment,
  createAssignment,
  updateAssignment,
  deleteAssignment,
  reviewAssignment,
  listMentorships,
  acceptMentorship,
  endMentorshipAsLearner,
  listMyAssignments,
  getMyAssignment,
  submitAssignment,
  checkAssignment,
} from "./mentoring";
import {
  listAppointments,
  proposeAppointment,
  answerAppointment,
  cancelAppointment,
  setMeetingUrl,
} from "./appointments";
import {
  listConversations,
  listMessages,
  sendMentoringMessage,
  markConversationRead,
  deleteMessage,
  reportMessage,
  listMessageReports,
  openMessageReport,
  resolveMessageReport,
} from "./messages";

// Adaptateur HTTP : mêmes signatures que la couche de démo (`src/data/api.ts`), pour que les écrans
// ne changent pas. Les fonctions dont l'API n'existe pas encore lèvent `NotAvailableError`.

type ApiFunctions = {
  [
    K in keyof typeof mock as (typeof mock)[K] extends (...args: never[]) => Promise<unknown> ? K : never
  ]: (typeof mock)[K];
};

// ---------- Conversions API → types du domaine ----------

function toCourse(c: Schemas["CourseOut"], moduleIds: string[] = []): Course {
  return {
    id: c.id,
    title: c.title,
    subtitle: c.subtitle,
    description: c.description,
    category: c.category as Category,
    level: c.level,
    tags: c.tags,
    priceEur: c.priceCents ? c.priceCents / 100 : null,
    status: c.status,
    instructorId: c.instructorId,
    moduleIds,
    objectives: c.objectives,
    coverUrl: c.coverUrl,
    rating: c.rating ?? 0,
    reviewCount: c.reviewCount,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    publishedAt: c.publishedAt ?? undefined,
    scheduledAt: c.scheduledAt ?? undefined,
    trashedAt: c.trashedAt ?? undefined,
  };
}

function toEnrollment(
  e: Schemas["EnrollmentOut"],
  courseId: string,
  completedLessonIds: string[] = [],
): Enrollment {
  return {
    id: e.id,
    userId: "",
    courseId,
    enrolledAt: e.enrolledAt,
    // Connues seulement avec le détail du cours (`completed` de chaque leçon) ; ailleurs, le nombre suffit.
    completedLessonIds,
    lastLessonId: e.lastLessonId ?? undefined,
    lastActivityAt: e.enrolledAt,
    completedAt: e.completedAt ?? undefined,
  };
}

function toSummary(
  card: Schemas["CourseCardOut"],
  moduleIds?: string[],
  completedLessonIds?: string[],
): CourseSummary & LearnerProgress {
  return {
    course: toCourse(card.course, moduleIds),
    instructor: toPublicUser(card.instructor),
    lessonCount: card.lessonCount,
    durationMin: card.durationMin,
    learnerCount: card.learnerCount,
    enrollment:
      card.enrollment && card.enrollment.status === "active"
        ? toEnrollment(card.enrollment, card.course.id, completedLessonIds)
        : undefined,
    progress: card.progress ?? 0,
    completed: card.completed ?? 0,
    nextLessonId: card.nextLessonId ?? undefined,
  };
}

export function toUser(me: Schemas["MeOut"] | Schemas["ProfileOut"]): User {
  return {
    id: me.id,
    firstName: me.firstName,
    lastName: me.lastName,
    email: me.email,
    role: me.role,
    status: me.status,
    joinedAt: me.joinedAt,
    lastActiveAt: me.joinedAt,
    bio: me.bio,
    location: me.location,
    interests: me.interests,
    preferences: me.preferences,
    avatarDataUrl: me.avatarUrl ?? undefined,
  };
}

// ---------- Fonctions disponibles ----------

export interface CatalogPageFilters {
  q?: string;
  category?: string;
  level?: "beginner" | "intermediate" | "advanced";
  free?: boolean;
  sort?: "popular" | "rating" | "recent" | "price_asc" | "price_desc";
  cursor?: string;
}

export async function fetchCatalogPage(filters: CatalogPageFilters) {
  const page = await unwrap(
    client.GET("/api/v1/courses", {
      params: {
        query: {
          limit: 20,
          cursor: filters.cursor,
          q: filters.q,
          category: filters.category,
          level: filters.level,
          free: filters.free,
          sort: filters.sort,
        },
      },
    }),
  );
  return {
    items: page.items.map((card) => toSummary(card)),
    nextCursor: page.nextCursor ?? undefined,
  };
}

async function listCatalog() {
  // Le catalogue est filtré côté écran : on charge toutes les pages (50 cours par page).
  const items: (CourseSummary & LearnerProgress)[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(client.GET("/api/v1/courses", { params: { query: { limit: 50, cursor } } }));
    items.push(...page.items.map((card) => toSummary(card)));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

async function getCourseDetail(courseId: string): Promise<CourseDetail> {
  const d = await unwrap(
    client.GET("/api/v1/courses/{id_or_slug}", { params: { path: { id_or_slug: courseId } } }),
  );
  const courseIdReal = d.course.id;
  const modules = d.modules.map((m) => ({
    id: m.id,
    courseId: courseIdReal,
    title: m.title,
    lessonIds: m.lessons.map((l) => l.id),
    durationMin: m.durationMin,
    lessons: m.lessons.map((l): Lesson => ({
      id: l.id,
      courseId: courseIdReal,
      moduleId: m.id,
      title: l.title,
      type: l.type,
      durationMin: l.durationMin,
      access: l.access,
      // Contenu, quiz et ressources : getLesson (GET /courses/{id}/lessons/{lessonId}).
      summary: "",
      content: [],
      quiz: [],
      resources: [],
    })),
  }));
  const completedLessonIds = d.modules.flatMap((m) => m.lessons.filter((l) => l.completed).map((l) => l.id));
  return {
    ...toSummary(
      d,
      modules.map((m) => m.id),
      completedLessonIds,
    ),
    modules,
    lessonIds: d.lessonIds,
  };
}

export async function fetchMe(): Promise<Schemas["MeOut"]> {
  const me = await unwrap(client.GET("/api/v1/me"));
  setCsrfToken(me.csrfToken);
  return me;
}

async function getUser(): Promise<User> {
  return toUser(await fetchMe());
}

/** Photo : une nouvelle image (data URL) est déposée ; null la retire ; l'URL actuelle ne change rien. */
async function updateProfile(_userId: string, input: ProfileInput): Promise<User> {
  let avatarUploadId: string | null | undefined;
  if (input.avatarDataUrl === null) avatarUploadId = null;
  else if (input.avatarDataUrl?.startsWith("data:")) {
    const blob = dataUrlToBlob(input.avatarDataUrl);
    avatarUploadId = await uploadFile(blob, "avatar", `photo.${extensionFor(blob.type)}`);
  }
  const me = await unwrap(
    client.PATCH("/api/v1/me", {
      body: {
        firstName: input.firstName,
        lastName: input.lastName,
        location: input.location,
        bio: input.bio,
        interests: Array.from(new Set(input.interests.map((i) => i.trim()).filter(Boolean))),
        ...(avatarUploadId !== undefined ? { avatarUploadId } : {}),
      },
    }),
  );
  return toUser(me);
}

async function updatePreferences(_userId: string, preferences: NotificationPreferences): Promise<User> {
  return toUser(await unwrap(client.PUT("/api/v1/me/preferences", { body: preferences })));
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} Mo`;
}

async function getLesson(courseId: string, lessonId: string): Promise<Lesson> {
  const l = await unwrap(
    client.GET("/api/v1/courses/{course_ref}/lessons/{lesson_id}", {
      params: { path: { course_ref: courseId, lesson_id: lessonId } },
    }),
  );
  return {
    id: l.id,
    courseId: l.courseId,
    moduleId: l.moduleId,
    title: l.title,
    type: l.type,
    durationMin: l.durationMin,
    access: l.access,
    summary: l.summary,
    content: l.content as unknown as Lesson["content"],
    // La bonne réponse et l'explication n'arrivent qu'avec la correction (submitQuizAttempt).
    quiz: l.quiz.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      options: q.options,
      answerIndex: -1,
      explanation: "",
    })),
    resources: l.resources.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      url: r.url,
      sizeLabel: r.sizeBytes ? formatSize(r.sizeBytes) : undefined,
    })),
  };
}

async function getPlayback(lessonId: string): Promise<Playback> {
  const p = await unwrap(
    client.POST("/api/v1/lessons/{lesson_id}/playback", { params: { path: { lesson_id: lessonId } } }),
  );
  return p.tier === "public" ? { tier: "public", youtubeId: p.youtubeId } : { tier: "enrolled", url: p.url };
}

async function submitQuizAttempt(lessonId: string, answers: QuizAnswer[]): Promise<QuizAttemptResult> {
  return unwrap(
    client.POST("/api/v1/lessons/{lesson_id}/quiz-attempts", {
      params: { path: { lesson_id: lessonId } },
      body: { answers },
    }),
  );
}

async function enroll(_userId: string, courseId: string): Promise<Enrollment> {
  const e = await unwrap(
    client.POST("/api/v1/courses/{course_id}/enrollments", { params: { path: { course_id: courseId } } }),
  );
  return toEnrollment({ ...e, completedAt: null, lastLessonId: null }, e.courseId);
}

async function listMyCourses(): Promise<MyCourse[]> {
  const cards = await unwrap(client.GET("/api/v1/me/courses"));
  return cards.map((card) => toSummary(card)).filter((c): c is MyCourse => Boolean(c.enrollment));
}

async function setLastLesson(_userId: string, courseId: string, lessonId: string) {
  await unwrap(
    client.PUT("/api/v1/me/courses/{course_ref}/last-lesson", {
      params: { path: { course_ref: courseId } },
      body: { lessonId },
    }),
  );
  return null;
}

async function setLessonCompleted(
  _userId: string,
  courseId: string,
  lessonId: string,
  completed: boolean,
): Promise<CompletionResult> {
  const r = await unwrap(
    client.PUT("/api/v1/me/courses/{course_ref}/lessons/{lesson_id}/completion", {
      params: { path: { course_ref: courseId, lesson_id: lessonId } },
      body: { completed },
    }),
  );
  // L'inscription complète se relit avec le cours (toutes les requêtes sont invalidées après une mutation).
  const enrollment: Enrollment = {
    id: "",
    userId: "",
    courseId,
    enrolledAt: "",
    completedLessonIds: [],
    lastLessonId: lessonId,
    lastActivityAt: new Date().toISOString(),
  };
  return { enrollment, courseCompleted: r.courseCompleted, certificateId: r.certificateId ?? undefined };
}

/** Cours réduit à ce que l'API renvoie avec un certificat (identifiant et titre). */
function courseStub(id: string, title: string): Course {
  return {
    id,
    title,
    subtitle: "",
    description: "",
    category: "Business",
    level: "beginner",
    tags: [],
    priceEur: null,
    status: "published",
    instructorId: "",
    moduleIds: [],
    objectives: [],
    coverUrl: "",
    rating: 0,
    reviewCount: 0,
    createdAt: "",
    updatedAt: "",
  };
}

function toCertificateView(c: Schemas["CertificateOut"], holder?: Schemas["PublicUserOut"]): CertificateView {
  return {
    certificate: {
      id: c.id,
      userId: holder?.id ?? "",
      courseId: c.course.id,
      issuedAt: c.issuedAt,
      code: c.code,
      revoked: c.revoked,
    },
    course: courseStub(c.course.id, c.course.title),
    instructor: toPublicUser(c.instructor),
    learner: holder
      ? toPublicUser(holder)
      : { id: "", firstName: "", lastName: "", role: "learner", bio: "" },
    durationMin: c.durationMin,
  };
}

async function listCertificates(): Promise<CertificateView[]> {
  return (await unwrap(client.GET("/api/v1/me/certificates"))).map((c) => toCertificateView(c));
}

async function getCertificate(id: string): Promise<CertificateView> {
  const c = await unwrap(
    client.GET("/api/v1/certificates/{certificate_id}", { params: { path: { certificate_id: id } } }),
  );
  return toCertificateView(c, c.holder);
}

async function verifyCertificate(code: string): Promise<CertificateVerification> {
  return unwrap(client.GET("/api/v1/certificates/verify/{code}", { params: { path: { code } } }));
}

/** PDF officiel (API réelle) : même origine, la session suffit. */
export function certificatePdfUrl(id: string): string {
  return `/api/v1/certificates/${encodeURIComponent(id)}/pdf`;
}

// ---------- Espace formateur : éditeur de cours ----------

function toDraftCourse(d: Schemas["CourseDraftOut"]): Course {
  return {
    ...toCourse(
      d.course,
      d.modules.map((m) => m.id),
    ),
    reviewNote: d.reviewNote ?? undefined,
  };
}

async function listInstructorCourses(_instructorId: string): Promise<InstructorCourseRow[]> {
  const rows = await unwrap(client.GET("/api/v1/instructor/courses"));
  return rows.map((r) => {
    const summary = toSummary(r);
    return {
      course: {
        ...summary.course,
        reviewNote: r.reviewNote ?? undefined,
        revisionRequestedAt: r.revisionRequestedAt ?? undefined,
      },
      instructor: summary.instructor,
      lessonCount: summary.lessonCount,
      durationMin: summary.durationMin,
      learnerCount: summary.learnerCount,
      completionRate: r.completionRate,
      revenue: r.revenueCents / 100,
    };
  });
}

async function getCourseDraft(courseId: string, _instructorId: string) {
  const d = await unwrap(
    client.GET("/api/v1/instructor/courses/{course_id}", { params: { path: { course_id: courseId } } }),
  );
  const c = d.course;
  return {
    id: c.id,
    title: c.title,
    subtitle: c.subtitle,
    description: c.description,
    category: c.category as Category,
    level: c.level,
    tags: c.tags,
    priceEur: c.priceCents ? c.priceCents / 100 : null,
    coverUrl: c.coverUrl,
    objectives: c.objectives,
    // Comme la maquette : le statut réel (publié, archivé…) sert à l'affichage de l'éditeur.
    status: c.status as CourseDraft["status"],
    reviewNote: d.reviewNote ?? undefined,
    scheduledAt: c.scheduledAt ?? null,
    trashedAt: c.trashedAt ?? undefined,
    modules: d.modules.map((m) => ({
      id: m.id,
      title: m.title,
      lessons: m.lessons.map((l) => ({
        id: l.id,
        title: l.title,
        type: l.type,
        durationMin: l.durationMin,
        videoId: l.videoId ?? null,
        video: l.video
          ? { tier: l.video.tier, status: l.video.status, youtubeId: l.video.youtubeId ?? undefined }
          : null,
        resources: l.resources.map((r) => ({
          id: r.id,
          name: r.name,
          kind: r.kind,
          url: r.url ?? undefined,
          hasFile: r.hasFile,
        })),
      })),
    })),
  };
}

/** Enregistre le cours (les contenus détaillés des leçons existantes sont conservés), puis le soumet
 * à la modération si le formateur l'a demandé. */
async function saveCourse(_instructorId: string, draft: CourseDraft): Promise<Course> {
  // Couverture : nouvelle image (data URL) déposée ; chaîne vide = couverture par défaut.
  let coverUploadId: string | null | undefined;
  if (draft.coverUrl === "") coverUploadId = null;
  else if (draft.coverUrl.startsWith("data:")) {
    const blob = dataUrlToBlob(draft.coverUrl);
    coverUploadId = await uploadFile(blob, "cover", `couverture.${extensionFor(blob.type)}`);
  }
  const body = {
    title: draft.title,
    subtitle: draft.subtitle,
    description: draft.description,
    category: draft.category,
    level: draft.level,
    tags: draft.tags,
    objectives: draft.objectives,
    priceCents: draft.priceEur ? Math.round(draft.priceEur * 100) : null,
    ...(coverUploadId !== undefined ? { coverUploadId } : {}),
    // Absent : date inchangée ; null : publication dès la validation.
    ...(draft.scheduledAt !== undefined ? { scheduledAt: draft.scheduledAt } : {}),
    modules: draft.modules.map((m) => ({
      id: m.id,
      title: m.title,
      lessons: m.lessons.map((l) => ({
        id: l.id,
        title: l.title,
        type: l.type,
        durationMin: l.durationMin,
        // Absent : vidéo inchangée ; null : retirée.
        ...(l.videoId === null ? { removeVideo: true } : l.videoId ? { videoId: l.videoId } : {}),
        // Liste complète (absente : ressources inchangées). Un fichier existant garde sa source.
        ...(l.resources
          ? {
              resources: l.resources.map((r) => ({
                ...(r.id ? { id: r.id } : {}),
                name: r.name,
                kind: r.kind,
                ...(r.kind === "link" ? { url: r.url } : {}),
                ...(r.uploadId ? { uploadId: r.uploadId } : {}),
              })),
            }
          : {}),
      })),
    })),
  };
  let saved = draft.id
    ? await unwrap(
        client.PUT("/api/v1/instructor/courses/{course_id}", {
          params: { path: { course_id: draft.id } },
          body,
        }),
      )
    : await unwrap(client.POST("/api/v1/instructor/courses", { body }));
  if (draft.status === "review" && saved.course.status === "draft") {
    saved = await unwrap(
      client.POST("/api/v1/instructor/courses/{course_id}/submit", {
        params: { path: { course_id: saved.course.id } },
      }),
    );
  }
  return toDraftCourse(saved);
}

async function duplicateCourse(_instructorId: string, courseId: string): Promise<Course> {
  const copy = await unwrap(
    client.POST("/api/v1/instructor/courses/{course_id}/duplicate", {
      params: { path: { course_id: courseId } },
    }),
  );
  return toDraftCourse(copy);
}

async function setCourseArchived(
  _instructorId: string,
  courseId: string,
  archived: boolean,
): Promise<Course> {
  const params = { params: { path: { course_id: courseId } } };
  const out = archived
    ? await unwrap(client.POST("/api/v1/instructor/courses/{course_id}/archive", params))
    : await unwrap(client.POST("/api/v1/instructor/courses/{course_id}/unarchive", params));
  return toDraftCourse(out);
}

async function requestCourseReview(_instructorId: string, courseId: string): Promise<Course> {
  const out = await unwrap(
    client.POST("/api/v1/instructor/courses/{course_id}/request-review", {
      params: { path: { course_id: courseId } },
    }),
  );
  return { ...toDraftCourse(out), revisionRequestedAt: out.revisionRequestedAt ?? undefined };
}

// ---------- Espace formateur : apprenants ----------

/** Toutes les inscriptions aux cours du formateur (pages de 50 enchaînées) : l'écran filtre lui-même. */
async function listInstructorStudents(_instructorId: string): Promise<StudentRow[]> {
  const rows: StudentRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(client.GET("/api/v1/instructor/students", { params: { query: { cursor } } }));
    rows.push(
      ...page.items.map((r) => ({
        enrollmentId: r.enrollmentId,
        user: { ...toPublicUser(r.user), email: r.user.email },
        course: r.course,
        progress: r.progress,
        enrolledAt: r.enrolledAt,
        lastActivityAt: r.lastActivityAt,
        status: r.status,
      })),
    );
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

/** Notification in-app, et e-mail avec le texte complet si l'apprenant l'accepte. */
async function sendMessageToLearner(_fromId: string, toId: string, body: string) {
  await unwrap(
    client.POST("/api/v1/instructor/students/{user_id}/messages", {
      params: { path: { user_id: toId } },
      body: { body },
    }),
  );
  return true;
}

// ---------- Administration : modération ----------

function toModerationItem(m: Schemas["ModerationCourseOut"]): ModerationItem {
  const summary = toSummary(m);
  return {
    course: {
      ...summary.course,
      reviewNote: m.reviewNote ?? undefined,
      revisionRequestedAt: m.revisionRequestedAt ?? undefined,
    },
    instructor: summary.instructor,
    lessonCount: summary.lessonCount,
    durationMin: summary.durationMin,
    learnerCount: summary.learnerCount,
    pendingYoutube: (m.pendingYoutube ?? []).map((v) => ({
      videoId: v.videoId,
      lessonTitle: v.lessonTitle,
      downloadUrl: v.downloadUrl ?? undefined,
    })),
  };
}

async function listModerationCourses(): Promise<ModerationItem[]> {
  const rows = await unwrap(client.GET("/api/v1/admin/moderation/courses"));
  return rows.map(toModerationItem);
}

async function moderateCourse(
  courseId: string,
  decision: ModerationDecision,
  note?: string,
  youtubeIds: { videoId: string; youtubeId: string }[] = [],
): Promise<Course> {
  const out = await unwrap(
    client.POST("/api/v1/admin/courses/{course_id}/moderation", {
      params: { path: { course_id: courseId } },
      body: { decision, note: note ?? null, youtubeIds },
    }),
  );
  return toModerationItem(out).course;
}

// ---------- Administration : comptes ----------

function toAdminRow(r: Schemas["AdminUserOut"]): AdminUserRow {
  return {
    user: { ...toUser(r.user), lastActiveAt: r.lastActiveAt },
    enrollments: r.enrollments,
    coursesOwned: r.coursesOwned,
  };
}

/** Tous les comptes (pages de 50 enchaînées) : l'écran filtre et pagine lui-même. */
async function listUsers(): Promise<AdminUserRow[]> {
  const rows: AdminUserRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(client.GET("/api/v1/admin/users", { params: { query: { cursor } } }));
    rows.push(...page.items.map(toAdminRow));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

/** Le compte reçoit une invitation par e-mail pour choisir son mot de passe. */
async function createUser(input: NewUserInput): Promise<User> {
  const row = await unwrap(client.POST("/api/v1/admin/users", { body: input }));
  return toAdminRow(row).user;
}

async function patchUser(userId: string, body: { role?: Role; status?: UserStatus }): Promise<User> {
  const row = await unwrap(
    client.PATCH("/api/v1/admin/users/{user_id}", { params: { path: { user_id: userId } }, body }),
  );
  return toAdminRow(row).user;
}

const setUserRole = (userId: string, role: Role) => patchUser(userId, { role });
const setUserStatus = (userId: string, status: UserStatus) => patchUser(userId, { status });

// ---------- Administration : avis et journal d'audit ----------

function toAdminReview(r: Schemas["AdminReviewOut"]): AdminReviewRow {
  return {
    id: r.id,
    course: { id: r.course.id, title: r.course.title },
    author: toPublicUser(r.author),
    rating: r.rating,
    body: r.body,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    hidden: r.hidden,
    hiddenReason: r.hiddenReason ?? undefined,
  };
}

async function listAdminReviews(state: ReviewState = "all"): Promise<AdminReviewRow[]> {
  const rows: AdminReviewRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(client.GET("/api/v1/admin/reviews", { params: { query: { state, cursor } } }));
    rows.push(...page.items.map(toAdminReview));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

// ---------- Studio : leçon seule ----------

function toStudioLesson(d: Schemas["StudioLessonOut"]): StudioLesson {
  const l = d.lesson;
  return {
    course: { id: d.course.id, slug: d.course.slug, title: d.course.title, status: d.course.status },
    module: d.module,
    position: d.position,
    previousLessonId: d.previousLessonId ?? null,
    nextLessonId: d.nextLessonId ?? null,
    lesson: {
      id: l.id,
      title: l.title,
      type: l.type,
      access: l.access,
      durationMin: l.durationMin,
      summary: l.summary,
      content: l.content as unknown as ContentBlock[],
      quiz: l.quiz.map((q) => ({
        id: q.id,
        prompt: q.prompt,
        options: q.options,
        answerIndex: q.answerIndex,
        explanation: q.explanation,
      })),
      resources: l.resources.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        url: r.url ?? undefined,
        hasFile: r.hasFile,
      })),
      videoId: l.videoId ?? null,
      video: l.video
        ? { tier: l.video.tier, status: l.video.status, youtubeId: l.video.youtubeId ?? undefined }
        : null,
    },
  };
}

async function getStudioLesson(lessonId: string, _instructorId: string): Promise<StudioLesson> {
  return toStudioLesson(
    await unwrap(
      client.GET("/api/v1/studio/lessons/{lesson_id}", { params: { path: { lesson_id: lessonId } } }),
    ),
  );
}

/** Images : une image de la leçon garde sa clé ; une nouvelle est envoyée par son dépôt. */
function contentForApi(blocks: ContentBlock[]): Record<string, unknown>[] {
  return blocks.map((b) => {
    if (b.type !== "image") return b as unknown as Record<string, unknown>;
    const source = b.uploadId ? { uploadId: b.uploadId } : { key: b.key };
    return { type: "image", alt: b.alt, caption: b.caption ?? "", ...source };
  });
}

async function saveStudioLesson(
  lessonId: string,
  _instructorId: string,
  data: LessonSave,
): Promise<StudioLesson> {
  return toStudioLesson(
    await unwrap(
      client.PUT("/api/v1/studio/lessons/{lesson_id}", {
        params: { path: { lesson_id: lessonId } },
        body: {
          title: data.title,
          type: data.type,
          access: data.access,
          durationMin: data.durationMin,
          summary: data.summary,
          content: contentForApi(data.content),
          quiz: data.quiz.map((q) => ({
            ...(q.id && !q.id.startsWith("new-") ? { id: q.id } : {}),
            prompt: q.prompt,
            options: q.options,
            answerIndex: q.answerIndex,
            explanation: q.explanation,
          })),
          resources: data.resources.map((r) => ({
            ...(r.id ? { id: r.id } : {}),
            name: r.name,
            kind: r.kind,
            ...(r.kind === "link" ? { url: r.url } : {}),
            ...(r.uploadId ? { uploadId: r.uploadId } : {}),
          })),
          ...(data.videoId === null ? { removeVideo: true } : data.videoId ? { videoId: data.videoId } : {}),
        },
      }),
    ),
  );
}

// ---------- Paiements ----------

/** Ouvre la page de paiement Stripe Checkout (ou la page simulée en développement). */
async function startCheckout(
  _userId: string,
  courseId: string,
  withdrawalWaiver: boolean,
): Promise<CheckoutResult> {
  const r = await unwrap(
    client.POST("/api/v1/courses/{course_id}/checkout", {
      params: { path: { course_id: courseId } },
      body: { withdrawalWaiver },
    }),
  );
  return { redirectUrl: r.checkoutUrl };
}

function toAdminPayment(p: Schemas["AdminPaymentOut"]): AdminPaymentRow {
  return {
    id: p.id,
    user: p.user,
    course: { id: p.course.slug, title: p.course.title },
    amountEur: p.amountCents / 100,
    taxEur: p.taxCents / 100,
    country: p.country ?? undefined,
    status: p.status,
    paidAt: p.paidAt,
    refundedAt: p.refundedAt ?? undefined,
    refundRequestedAt: p.refundRequestedAt ?? undefined,
  };
}

async function listAdminPayments(): Promise<AdminPaymentRow[]> {
  const rows: AdminPaymentRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(client.GET("/api/v1/admin/payments", { params: { query: { cursor } } }));
    rows.push(...page.items.map(toAdminPayment));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

async function refundPayment(paymentId: string, reason: string): Promise<AdminPaymentRow> {
  return toAdminPayment(
    await unwrap(
      client.POST("/api/v1/admin/payments/{payment_id}/refund", {
        params: { path: { payment_id: paymentId } },
        body: { reason },
      }),
    ),
  );
}

async function setReviewHidden(reviewId: string, hidden: boolean, reason?: string): Promise<Review> {
  const r = await unwrap(
    client.PATCH("/api/v1/admin/reviews/{review_id}", {
      params: { path: { review_id: reviewId } },
      body: { hidden, reason: reason ?? null },
    }),
  );
  return {
    id: r.id,
    courseId: r.course.id,
    userId: r.author.id,
    rating: r.rating,
    body: r.body,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    hiddenAt: r.hiddenAt ?? undefined,
    hiddenReason: r.hiddenReason ?? undefined,
  };
}

/** Les 200 actions les plus récentes (4 pages) : au-delà, le journal se consulte en base. */
const AUDIT_PAGES = 4;

async function listAuditLog(filter: AuditFilter = {}): Promise<AuditEntryView[]> {
  const entries: AuditEntryView[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < AUDIT_PAGES; page += 1) {
    const data = await unwrap(
      client.GET("/api/v1/admin/audit-log", {
        params: { query: { action: filter.action, targetType: filter.targetType, cursor } },
      }),
    );
    entries.push(
      ...data.items.map((e) => ({
        id: e.id,
        actorId: e.actor?.id,
        actor: e.actor ? toPublicUser(e.actor) : undefined,
        action: e.action,
        targetType: e.targetType,
        targetId: e.targetId,
        targetLabel: e.targetLabel ?? undefined,
        details: e.details,
        createdAt: e.createdAt,
      })),
    );
    cursor = data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return entries;
}

// ---------- Tableaux de bord et statistiques (formateur, admin) ----------

/** « AAAA-MM » → début du mois en heure locale, comme la maquette. */
function monthDate(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(year, m - 1, 1).toISOString();
}

const euros = (cents: number) => cents / 100;

async function getInstructorDashboard(_instructorId: string) {
  const d = await unwrap(client.GET("/api/v1/instructor/dashboard"));
  return {
    overview: {
      totalCourses: d.overview.totalCourses,
      publishedCourses: d.overview.publishedCourses,
      totalLearners: d.overview.totalLearners,
      activeLearners: d.overview.activeLearners,
      averageRating: d.overview.averageRating ?? null,
      revenue: euros(d.overview.revenueCents),
      revenueInPeriod: euros(d.overview.revenueInPeriodCents),
      completionRate: d.overview.completionRate,
    },
    monthly: d.monthly.map((m) => ({
      key: m.month,
      date: monthDate(m.month),
      enrollments: m.enrollments,
      completions: m.completions,
      revenue: euros(m.revenueCents),
    })),
    courses: d.courses.map((r) => {
      const summary = toSummary(r);
      return {
        course: summary.course,
        instructor: summary.instructor,
        lessonCount: summary.lessonCount,
        durationMin: summary.durationMin,
        learnerCount: summary.learnerCount,
        completionRate: r.completionRate,
      };
    }),
    recentComments: d.recentComments.map((c) => ({
      id: c.id,
      lessonId: c.lesson.id,
      authorId: c.author.id,
      body: c.body,
      createdAt: c.createdAt,
      author: toPublicUser(c.author),
      lesson: { id: c.lesson.id, title: c.lesson.title, courseId: c.lesson.courseId },
    })),
  };
}

async function getInstructorAnalytics(_instructorId: string, months: number) {
  const d = await unwrap(client.GET("/api/v1/instructor/analytics", { params: { query: { months } } }));
  return {
    monthly: d.monthly.map((m) => ({
      key: m.month,
      date: monthDate(m.month),
      enrollments: m.enrollments,
      completions: m.completions,
      revenue: euros(m.revenueCents),
    })),
    totals: {
      enrollments: d.totals.enrollments,
      completions: d.totals.completions,
      revenue: euros(d.totals.revenueCents),
    },
    distribution: d.distribution,
    perCourse: d.perCourse.map((c) => ({
      id: c.id,
      title: c.title,
      learners: c.learners,
      completionRate: c.completionRate,
      rating: c.rating ?? null,
    })),
  };
}

async function getAdminDashboard() {
  const d = await unwrap(client.GET("/api/v1/admin/dashboard"));
  const o = d.overview;
  return {
    overview: {
      totalUsers: o.totalUsers,
      newUsersThisMonth: o.newUsersThisMonth,
      newUsersTrend: o.newUsersTrend ?? null,
      publishedCourses: o.publishedCourses,
      publishedThisMonth: o.publishedThisMonth,
      activeUsers30d: o.activeUsers30d,
      revenueTotal: euros(o.revenueTotalCents),
      revenueThisMonth: euros(o.revenueThisMonthCents),
      revenueTrend: o.revenueTrend ?? null,
      pendingReviews: o.pendingReviews,
    },
    monthly: d.monthly.map((m) => ({
      key: m.month,
      date: monthDate(m.month),
      revenue: euros(m.revenueCents),
      newUsers: m.newUsers,
    })),
    recentUsers: d.recentUsers.map((u) => ({ ...toPublicUser(u), email: u.email, joinedAt: u.joinedAt })),
    latestCourses: d.latestCourses.map((c) => {
      const summary = toSummary(c);
      return {
        course: summary.course,
        instructor: summary.instructor,
        lessonCount: summary.lessonCount,
        durationMin: summary.durationMin,
        learnerCount: summary.learnerCount,
      };
    }),
  };
}

function toMoney(m: Schemas["ReportTotalOut"]): MoneyBreakdown {
  return {
    sales: m.sales,
    gross: euros(m.grossCents),
    tax: euros(m.taxCents),
    refunds: m.refunds,
    refundsAmount: euros(m.refundsCents),
    net: euros(m.netCents),
  };
}

async function getAdminReports(months: number) {
  const d = await unwrap(client.GET("/api/v1/admin/reports", { params: { query: { months } } }));
  return {
    monthly: d.monthly.map((m) => ({
      key: m.month,
      date: monthDate(m.month),
      enrollments: m.enrollments,
      completions: m.completions,
      revenue: euros(m.revenueCents),
      newUsers: m.newUsers,
      money: toMoney(m.money),
    })),
    totals: toMoney(d.totals),
    perInstructor: d.perInstructor.map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email,
      monthly: p.monthly.map((m) => ({ key: m.month, ...toMoney(m) })),
      total: toMoney(p.total),
    })),
    perCourse: d.perCourse.map((c) => ({
      id: c.id,
      title: c.title,
      instructor: c.instructor,
      learners: c.learners,
      completionRate: c.completionRate,
      revenue: euros(c.revenueCents),
    })),
  };
}

// ---------- Tableau de bord et notifications ----------

async function getLearnerDashboard(_userId: string) {
  const data = await unwrap(client.GET("/api/v1/me/dashboard"));
  return {
    overview: data.overview,
    monthly: data.monthlyHours.map((m) => {
      const [year, month] = m.month.split("-").map(Number);
      // Début du mois en heure locale, comme la maquette (libellé « déc. », etc.).
      return { key: m.month, date: new Date(year, month - 1, 1).toISOString(), hours: m.hours };
    }),
  };
}

async function listNotifications(userId: string): Promise<Notification[]> {
  // Première page (50 plus récentes) : le menu n'en affiche pas davantage.
  const page = await unwrap(client.GET("/api/v1/me/notifications"));
  return page.items.map((n) => ({
    id: n.id,
    userId,
    title: n.title,
    message: n.message,
    kind: n.kind,
    read: n.read,
    createdAt: n.createdAt,
    link: n.link ?? undefined,
  }));
}

async function markNotificationRead(id: string) {
  await unwrap(
    client.POST("/api/v1/notifications/{notification_id}/read", {
      params: { path: { notification_id: id } },
    }),
  );
  return null;
}

async function markAllNotificationsRead(_userId: string) {
  await unwrap(client.POST("/api/v1/me/notifications/read-all"));
  return true;
}

// ---------- Discussion et avis ----------

function toComment(c: Schemas["CommentOut"], lessonId: string): CommentView {
  return {
    id: c.id,
    lessonId,
    authorId: c.author.id,
    author: toPublicUser(c.author),
    body: c.body,
    createdAt: c.createdAt,
    parentId: c.parentId ?? undefined,
    deleted: c.deleted,
  };
}

async function listComments(lessonId: string): Promise<CommentView[]> {
  const items: CommentView[] = [];
  let cursor: string | undefined;
  do {
    const page = await unwrap(
      client.GET("/api/v1/lessons/{lesson_id}/comments", {
        params: { path: { lesson_id: lessonId }, query: { cursor } },
      }),
    );
    items.push(...page.items.map((c) => toComment(c, lessonId)));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}

async function addComment(
  _userId: string,
  lessonId: string,
  body: string,
  parentId?: string,
): Promise<Comment> {
  const c = await unwrap(
    client.POST("/api/v1/lessons/{lesson_id}/comments", {
      params: { path: { lesson_id: lessonId } },
      body: { body, parentId: parentId ?? null },
    }),
  );
  return toComment(c, lessonId);
}

async function deleteComment(_userId: string, commentId: string) {
  await unwrap(
    client.DELETE("/api/v1/comments/{comment_id}", { params: { path: { comment_id: commentId } } }),
  );
  return true;
}

function toReview(r: Schemas["ReviewOut"], courseId: string): ReviewView {
  return {
    id: r.id,
    courseId,
    userId: r.author.id,
    author: toPublicUser(r.author),
    rating: r.rating,
    body: r.body,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

async function listReviews(courseId: string): Promise<ReviewSummary> {
  const page = await unwrap(
    client.GET("/api/v1/courses/{course_ref}/reviews", { params: { path: { course_ref: courseId } } }),
  );
  return {
    rating: page.rating ?? null,
    reviewCount: page.reviewCount,
    distribution: page.distribution,
    items: page.items.map((r) => toReview(r, courseId)),
    mine: page.mine ? toReview(page.mine, courseId) : undefined,
  };
}

async function saveMyReview(_userId: string, courseId: string, input: ReviewInput): Promise<Review> {
  const r = await unwrap(
    client.PUT("/api/v1/courses/{course_ref}/reviews/me", {
      params: { path: { course_ref: courseId } },
      body: input,
    }),
  );
  return toReview(r, courseId);
}

async function deleteMyReview(_userId: string, courseId: string) {
  await unwrap(
    client.DELETE("/api/v1/courses/{course_ref}/reviews/me", { params: { path: { course_ref: courseId } } }),
  );
  return true;
}

const AVAILABLE = {
  listCatalog,
  getCourseDetail,
  getUser,
  updateProfile,
  updatePreferences,
  enroll,
  listMyCourses,
  setLastLesson,
  getLesson,
  getPlayback,
  submitQuizAttempt,
  setLessonCompleted,
  listCertificates,
  getCertificate,
  verifyCertificate,
  listComments,
  addComment,
  deleteComment,
  listReviews,
  saveMyReview,
  deleteMyReview,
  getLearnerDashboard,
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  listInstructorCourses,
  getCourseDraft,
  saveCourse,
  duplicateCourse,
  setCourseArchived,
  requestCourseReview,
  listModerationCourses,
  moderateCourse,
  listUsers,
  createUser,
  setUserRole,
  setUserStatus,
  listAdminReviews,
  setReviewHidden,
  listAuditLog,
  startCheckout,
  listAdminPayments,
  refundPayment,
  getStudioLesson,
  saveStudioLesson,
  listInstructorStudents,
  sendMessageToLearner,
  getInstructorDashboard,
  getInstructorAnalytics,
  getAdminDashboard,
  getAdminReports,
  listStudioCourses,
  listStudioLessons,
  bulkStudioCourses,
  bulkStudioLessons,
  studioSearch,
  publishCourseNow,
  unscheduleCourse,
  trashCourse,
  restoreCourse,
  deleteCourse,
  listMentees,
  proposeMentorship,
  endMentorshipAsTutor,
  listGivenAssignments,
  getGivenAssignment,
  createAssignment,
  updateAssignment,
  deleteAssignment,
  reviewAssignment,
  listMentorships,
  acceptMentorship,
  endMentorshipAsLearner,
  listMyAssignments,
  getMyAssignment,
  submitAssignment,
  checkAssignment,
  listAppointments,
  proposeAppointment,
  answerAppointment,
  cancelAppointment,
  setMeetingUrl,
  listConversations,
  listMessages,
  sendMentoringMessage,
  markConversationRead,
  deleteMessage,
  reportMessage,
  listMessageReports,
  openMessageReport,
  resolveMessageReport,
};

// ---------- Studio : listes, actions groupées, recherche ----------

async function listStudioCourses(
  _userId: string,
  q: StudioCourseQuery = {},
): Promise<StudioPage<StudioCourseRow>> {
  const page = await unwrap(
    client.GET("/api/v1/studio/courses", {
      params: {
        query: {
          tab: q.tab,
          q: q.q || undefined,
          category: q.category,
          instructorId: q.instructorId,
          sort: q.sort,
          order: q.order,
          page: q.page,
          pageSize: q.pageSize,
        },
      },
    }),
  );
  return {
    ...page,
    items: page.items.map((r) => ({
      course: {
        ...toCourse(r.course),
        reviewNote: r.reviewNote ?? undefined,
        revisionRequestedAt: r.revisionRequestedAt ?? undefined,
      },
      instructor: toPublicUser(r.instructor),
      lessonCount: r.lessonCount,
      learnerCount: r.learnerCount,
      revenue: r.revenueCents / 100,
    })),
  };
}

async function listStudioLessons(
  _userId: string,
  q: StudioLessonQuery = {},
): Promise<StudioPage<StudioLessonRow>> {
  const page = await unwrap(
    client.GET("/api/v1/studio/lessons", {
      params: {
        query: {
          tab: q.tab,
          q: q.q || undefined,
          courseId: q.courseId,
          access: q.access,
          page: q.page,
          pageSize: q.pageSize,
        },
      },
    }),
  );
  return {
    ...page,
    items: page.items.map((r) => ({
      ...r,
      course: { id: r.course.id, slug: r.course.slug, title: r.course.title, status: r.course.status },
    })),
  };
}

function toOutcome(out: Schemas["BulkOut"]): BulkOutcome {
  return {
    done: out.done,
    failed: out.failed,
    results: out.results.map((r) => ({
      id: r.id,
      ok: r.ok,
      code: r.code ?? undefined,
      message: r.message ?? undefined,
    })),
  };
}

async function bulkStudioCourses(
  _userId: string,
  ids: string[],
  action: CourseBulkAction,
): Promise<BulkOutcome> {
  return toOutcome(await unwrap(client.POST("/api/v1/studio/courses/bulk", { body: { ids, ...action } })));
}

async function bulkStudioLessons(
  _userId: string,
  ids: string[],
  action: LessonBulkAction,
): Promise<BulkOutcome> {
  return toOutcome(await unwrap(client.POST("/api/v1/studio/lessons/bulk", { body: { ids, ...action } })));
}

async function studioSearch(_userId: string, term: string): Promise<SearchHit[]> {
  if (term.trim().length < 2) return [];
  const out = await unwrap(client.GET("/api/v1/studio/search", { params: { query: { q: term.trim() } } }));
  return out.hits;
}

// ---------- Studio : planification et corbeille ----------

async function publishCourseNow(_userId: string, courseId: string): Promise<Course> {
  const path = { course_id: courseId };
  return toDraftCourse(
    await unwrap(client.POST("/api/v1/studio/courses/{course_id}/publish-now", { params: { path } })),
  );
}

async function unscheduleCourse(_userId: string, courseId: string): Promise<Course> {
  const path = { course_id: courseId };
  return toDraftCourse(
    await unwrap(client.POST("/api/v1/studio/courses/{course_id}/unschedule", { params: { path } })),
  );
}

async function trashCourse(_userId: string, courseId: string): Promise<Course> {
  const path = { course_id: courseId };
  return toDraftCourse(
    await unwrap(client.POST("/api/v1/studio/courses/{course_id}/trash", { params: { path } })),
  );
}

async function restoreCourse(_userId: string, courseId: string): Promise<Course> {
  const path = { course_id: courseId };
  return toDraftCourse(
    await unwrap(client.POST("/api/v1/studio/courses/{course_id}/restore", { params: { path } })),
  );
}

async function deleteCourse(_userId: string, courseId: string): Promise<void> {
  await unwrap(
    client.DELETE("/api/v1/studio/courses/{course_id}", { params: { path: { course_id: courseId } } }),
  );
}

// ---------- Fonctions à venir ----------

const notYet = () => Promise.reject(new NotAvailableError());

const pending = Object.fromEntries(
  Object.entries(mock)
    .filter(([name, value]) => typeof value === "function" && /^[a-z]/.test(name))
    .map(([name]) => [name, notYet]),
);

export const httpApi = { ...pending, ...AVAILABLE } as unknown as ApiFunctions;

/** Noms des fonctions déjà branchées sur l'API réelle (affichés dans la documentation et les tests). */
export const LIVE_FUNCTIONS = Object.keys(AVAILABLE);
