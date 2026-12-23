import type { Appointment, Assignment, Course, Db, Enrollment, Lesson, Module, Payment, User } from "./types";

// Fonctions pures : toutes les valeurs affichées sont dérivées ici à partir des données brutes.

const DAY_MS = 24 * 3600 * 1000;

export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function dayKey(date: Date): string {
  return `${monthKey(date)}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Les `count` derniers mois, du plus ancien au plus récent (mois courant inclus). */
export function lastMonths(count: number, now: Date): Date[] {
  return Array.from(
    { length: count },
    (_, i) => new Date(now.getFullYear(), now.getMonth() - (count - 1 - i), 1),
  );
}

/** Variation en % entre deux périodes ; `null` si la période de référence est vide. */
export function trendPct(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

// ---------- Cours, modules, leçons ----------

export function courseModules(db: Db, course: Course): Module[] {
  return course.moduleIds
    .map((id) => db.modules.find((m) => m.id === id))
    .filter((m): m is Module => Boolean(m));
}

export function moduleLessons(db: Db, module: Module): Lesson[] {
  return module.lessonIds
    .map((id) => db.lessons.find((l) => l.id === id))
    .filter((l): l is Lesson => Boolean(l));
}

/** Leçons du cours dans l'ordre du programme. */
export function courseLessons(db: Db, course: Course): Lesson[] {
  return courseModules(db, course).flatMap((m) => moduleLessons(db, m));
}

export function courseDurationMin(db: Db, course: Course): number {
  return courseLessons(db, course).reduce((sum, l) => sum + l.durationMin, 0);
}

export function moduleDurationMin(db: Db, module: Module): number {
  return moduleLessons(db, module).reduce((sum, l) => sum + l.durationMin, 0);
}

// ---------- Inscriptions et progression ----------

export function findEnrollment(db: Db, userId: string, courseId: string): Enrollment | undefined {
  return db.enrollments.find((e) => e.userId === userId && e.courseId === courseId);
}

/** Progression en % (0 à 100), arrondie, bornée. Seules les leçons existantes comptent. */
export function progressPct(enrollment: Enrollment | undefined, lessonIds: string[]): number {
  if (!enrollment || lessonIds.length === 0) return 0;
  const done = lessonIds.filter((id) => enrollment.completedLessonIds.includes(id)).length;
  return Math.round((done / lessonIds.length) * 100);
}

export function completedCount(enrollment: Enrollment | undefined, lessonIds: string[]): number {
  if (!enrollment) return 0;
  return lessonIds.filter((id) => enrollment.completedLessonIds.includes(id)).length;
}

/** Première leçon non terminée du programme ; la première leçon si tout est terminé ou rien commencé. */
export function nextLessonId(lessonIds: string[], enrollment: Enrollment | undefined): string | undefined {
  if (lessonIds.length === 0) return undefined;
  if (!enrollment) return lessonIds[0];
  return lessonIds.find((id) => !enrollment.completedLessonIds.includes(id)) ?? lessonIds[0];
}

export function courseLearnerCount(db: Db, courseId: string): number {
  return db.enrollments.filter((e) => e.courseId === courseId).length;
}

export function courseCompletionRate(db: Db, courseId: string): number {
  const enrollments = db.enrollments.filter((e) => e.courseId === courseId);
  if (enrollments.length === 0) return 0;
  return Math.round((enrollments.filter((e) => e.completedAt).length / enrollments.length) * 100);
}

// ---------- Apprenant ----------

export function activityMinutes(db: Db, userId: string, from: Date, to: Date): number {
  const fromKey = dayKey(from);
  const toKey = dayKey(to);
  return db.activity
    .filter((a) => a.userId === userId && a.date >= fromKey && a.date <= toKey)
    .reduce((sum, a) => sum + a.minutes, 0);
}

/** Nombre de jours consécutifs avec activité, en partant d'aujourd'hui (ou d'hier si rien aujourd'hui). */
export function streakDays(db: Db, userId: string, now: Date): number {
  const days = new Set(db.activity.filter((a) => a.userId === userId && a.minutes > 0).map((a) => a.date));
  let cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!days.has(dayKey(cursor))) cursor = new Date(cursor.getTime() - DAY_MS);
  let streak = 0;
  while (days.has(dayKey(cursor))) {
    streak += 1;
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1);
  }
  return streak;
}

export interface LearnerOverview {
  inProgress: number;
  completed: number;
  averageProgress: number;
  minutesThisMonth: number;
  minutesTrend: number | null;
  streak: number;
  certificates: number;
}

export function learnerOverview(db: Db, userId: string, now: Date): LearnerOverview {
  const enrollments = db.enrollments.filter((e) => e.userId === userId);
  const progresses = enrollments
    .filter((e) => !e.completedAt)
    .map((e) => {
      const course = db.courses.find((c) => c.id === e.courseId);
      return course
        ? progressPct(
            e,
            courseLessons(db, course).map((l) => l.id),
          )
        : 0;
    });
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevLastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const prevSameDay = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), prevLastDay));
  const minutesThisMonth = activityMinutes(db, userId, monthStart, now);
  const minutesPrevPeriod = activityMinutes(db, userId, prevStart, prevSameDay);
  return {
    inProgress: progresses.length,
    completed: enrollments.filter((e) => e.completedAt).length,
    averageProgress: progresses.length
      ? Math.round(progresses.reduce((a, b) => a + b, 0) / progresses.length)
      : 0,
    minutesThisMonth,
    minutesTrend: trendPct(minutesThisMonth, minutesPrevPeriod),
    streak: streakDays(db, userId, now),
    certificates: db.certificates.filter((c) => c.userId === userId).length,
  };
}

export interface MonthlyHours {
  key: string;
  date: Date;
  hours: number;
}

export function learnerMonthlyHours(db: Db, userId: string, months: number, now: Date): MonthlyHours[] {
  return lastMonths(months, now).map((date) => {
    const key = monthKey(date);
    const minutes = db.activity
      .filter((a) => a.userId === userId && a.date.startsWith(key))
      .reduce((sum, a) => sum + a.minutes, 0);
    return { key, date, hours: Math.round((minutes / 60) * 10) / 10 };
  });
}

// ---------- Formateur ----------

export interface InstructorOverview {
  totalCourses: number;
  publishedCourses: number;
  totalLearners: number;
  activeLearners: number;
  averageRating: number | null;
  revenue: number;
  revenueInPeriod: number;
  completionRate: number;
}

export function instructorCourses(db: Db, instructorId: string): Course[] {
  return db.courses.filter((c) => c.instructorId === instructorId && c.status !== "archived");
}

export function instructorOverview(
  db: Db,
  instructorId: string,
  now: Date,
  periodDays = 30,
): InstructorOverview {
  const courses = instructorCourses(db, instructorId);
  const courseIds = new Set(courses.map((c) => c.id));
  const enrollments = db.enrollments.filter((e) => courseIds.has(e.courseId));
  const since = now.getTime() - periodDays * DAY_MS;
  const published = courses.filter((c) => c.status === "published");
  const ratingWeight = published.reduce((s, c) => s + c.reviewCount, 0);
  const payments = db.payments.filter((p) => courseIds.has(p.courseId));
  return {
    totalCourses: courses.length,
    publishedCourses: published.length,
    totalLearners: new Set(enrollments.map((e) => e.userId)).size,
    activeLearners: new Set(
      enrollments.filter((e) => new Date(e.lastActivityAt).getTime() >= since).map((e) => e.userId),
    ).size,
    averageRating: ratingWeight
      ? Math.round((published.reduce((s, c) => s + c.rating * c.reviewCount, 0) / ratingWeight) * 10) / 10
      : null,
    revenue: sumNet(payments.filter((p) => p.status !== "refunded")),
    revenueInPeriod: moneyBreakdown(payments, (iso) => new Date(iso).getTime() >= since).net,
    completionRate: enrollments.length
      ? Math.round((enrollments.filter((e) => e.completedAt).length / enrollments.length) * 100)
      : 0,
  };
}

export interface MonthlyCourseActivity {
  key: string;
  date: Date;
  enrollments: number;
  completions: number;
  revenue: number;
}

/** Paiements comptés dans les revenus : les remboursés en sont exclus. */
export function paidPayments(db: Db): Payment[] {
  return db.payments.filter((p) => p.status !== "refunded");
}

const cents = (eur: number) => Math.round(eur * 100) / 100;

/** TVA comprise dans un paiement (TVA française de 20 % dans la démo, à défaut). */
export function paymentTax(p: Payment): number {
  return p.taxEur ?? cents(p.amountEur / 6);
}

/** Revenu hors taxes d'un paiement. */
export function paymentNet(p: Payment): number {
  return cents(p.amountEur - paymentTax(p));
}

export function sumNet(payments: Payment[]): number {
  return cents(payments.reduce((s, p) => s + paymentNet(p), 0));
}

export interface MoneyBreakdown {
  sales: number;
  /** TTC encaissé et TVA de ces ventes. */
  gross: number;
  tax: number;
  refunds: number;
  /** TTC remboursé. */
  refundsAmount: number;
  /** Hors taxes encaissé moins hors taxes remboursé : base du reversement. */
  net: number;
}

/**
 * Montants d'une fenêtre de temps, en trésorerie : une vente compte au moment de l'encaissement,
 * un remboursement au moment où il a lieu (comme l'API).
 */
export function moneyBreakdown(payments: Payment[], inWindow: (iso: string) => boolean): MoneyBreakdown {
  const sold = payments.filter((p) => inWindow(p.paidAt));
  const refunded = payments.filter((p) => p.status === "refunded" && p.refundedAt && inWindow(p.refundedAt));
  return {
    sales: sold.length,
    gross: cents(sold.reduce((s, p) => s + p.amountEur, 0)),
    tax: cents(sold.reduce((s, p) => s + paymentTax(p), 0)),
    refunds: refunded.length,
    refundsAmount: cents(refunded.reduce((s, p) => s + p.amountEur, 0)),
    net: cents(sumNet(sold) - sumNet(refunded)),
  };
}

export function monthlyCourseActivity(db: Db, courseIds: Set<string> | null, months: number, now: Date) {
  return lastMonths(months, now).map<MonthlyCourseActivity>((date) => {
    const key = monthKey(date);
    const inScope = (courseId: string) => courseIds === null || courseIds.has(courseId);
    const enrollments = db.enrollments.filter((e) => inScope(e.courseId));
    return {
      key,
      date,
      enrollments: enrollments.filter((e) => monthKey(new Date(e.enrolledAt)) === key).length,
      completions: enrollments.filter((e) => e.completedAt && monthKey(new Date(e.completedAt)) === key)
        .length,
      revenue: moneyBreakdown(
        db.payments.filter((p) => inScope(p.courseId)),
        (iso) => monthKey(new Date(iso)) === key,
      ).net,
    };
  });
}

/** Répartition des apprenants d'un ensemble de cours par tranche de progression. */
export function progressDistribution(db: Db, courseIds: Set<string>) {
  const buckets = [
    { label: "0–24 %", min: 0, max: 24, count: 0 },
    { label: "25–49 %", min: 25, max: 49, count: 0 },
    { label: "50–74 %", min: 50, max: 74, count: 0 },
    { label: "75–99 %", min: 75, max: 99, count: 0 },
    { label: "Terminé", min: 100, max: 100, count: 0 },
  ];
  for (const e of db.enrollments.filter((en) => courseIds.has(en.courseId))) {
    const course = db.courses.find((c) => c.id === e.courseId);
    if (!course) continue;
    const pct = progressPct(
      e,
      courseLessons(db, course).map((l) => l.id),
    );
    const bucket = buckets.find((b) => pct >= b.min && pct <= b.max);
    if (bucket) bucket.count += 1;
  }
  return buckets.map(({ label, count }) => ({ label, count }));
}

// ---------- Administration ----------

export interface AdminOverview {
  totalUsers: number;
  newUsersThisMonth: number;
  newUsersTrend: number | null;
  publishedCourses: number;
  publishedThisMonth: number;
  activeUsers30d: number;
  revenueTotal: number;
  revenueThisMonth: number;
  revenueTrend: number | null;
  pendingReviews: number;
}

function inMonth(iso: string | undefined, key: string) {
  return Boolean(iso) && monthKey(new Date(iso as string)) === key;
}

/** Vrai si la date tombe dans le mois en cours (jusqu'à maintenant). */
function inCurrentMonthToDate(iso: string | undefined, now: Date) {
  if (!iso) return false;
  const d = new Date(iso);
  return d >= new Date(now.getFullYear(), now.getMonth(), 1) && d <= now;
}

/** Même période le mois précédent : du 1er au même jour (comparaison à périmètre égal). */
function inPreviousMonthToDate(iso: string | undefined, now: Date) {
  if (!iso) return false;
  const d = new Date(iso);
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  const end = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), lastDay), 23, 59, 59);
  return d >= start && d <= end;
}

export function adminOverview(db: Db, now: Date): AdminOverview {
  const thisMonth = monthKey(now);
  const since30 = now.getTime() - 30 * DAY_MS;
  const newThis = db.users.filter((u) => inCurrentMonthToDate(u.joinedAt, now)).length;
  const newPrev = db.users.filter((u) => inPreviousMonthToDate(u.joinedAt, now)).length;
  const revThis = moneyBreakdown(db.payments, (iso) => inCurrentMonthToDate(iso, now)).net;
  const revPrev = moneyBreakdown(db.payments, (iso) => inPreviousMonthToDate(iso, now)).net;
  return {
    totalUsers: db.users.length,
    newUsersThisMonth: newThis,
    newUsersTrend: trendPct(newThis, newPrev),
    publishedCourses: db.courses.filter((c) => c.status === "published").length,
    publishedThisMonth: db.courses.filter(
      (c) => c.status === "published" && inMonth(c.publishedAt, thisMonth),
    ).length,
    activeUsers30d: db.users.filter((u) => new Date(u.lastActiveAt).getTime() >= since30).length,
    revenueTotal: sumNet(paidPayments(db)),
    revenueThisMonth: revThis,
    revenueTrend: trendPct(revThis, revPrev),
    pendingReviews: db.courses.filter((c) => c.status === "review").length,
  };
}

export function monthlyNewUsers(db: Db, months: number, now: Date) {
  return lastMonths(months, now).map((date) => {
    const key = monthKey(date);
    return { key, date, users: db.users.filter((u) => inMonth(u.joinedAt, key)).length };
  });
}

/** En retard dès le lendemain de l'échéance, tant que l'élève doit encore agir. */
export function isOverdue(assignment: Pick<Assignment, "dueOn" | "status">, now: Date): boolean {
  const open = assignment.status === "todo" || assignment.status === "changes_requested";
  return open && assignment.dueOn !== undefined && assignment.dueOn < dayKey(now);
}

/** Tri des devoirs : échéance la plus proche d'abord, sans échéance à la fin. */
export function byDueDate(a: Pick<Assignment, "dueOn">, b: Pick<Assignment, "dueOn">): number {
  return (a.dueOn ?? "9999").localeCompare(b.dueOn ?? "9999");
}

type AppointmentTiming = Pick<Appointment, "startsAt" | "durationMinutes">;

export function appointmentEnd(a: AppointmentTiming): Date {
  return new Date(new Date(a.startsAt).getTime() + a.durationMinutes * 60_000);
}

export type AppointmentState =
  "to_answer" | "waiting" | "unanswered" | Exclude<Appointment["status"], "proposed">;

/** Statut vu par une personne : une proposition attend sa réponse, celle de l'autre, ou a expiré. */
export function appointmentState(
  a: Pick<Appointment, "status" | "proposedBy" | "startsAt">,
  side: Appointment["proposedBy"],
  now: Date,
): AppointmentState {
  if (a.status !== "proposed") return a.status;
  if (new Date(a.startsAt) <= now) return "unanswered";
  return a.proposedBy === side ? "waiting" : "to_answer";
}

/** Semaines complètes (du lundi au dimanche) qui couvrent le mois de `month`. */
export function monthGrid(month: Date): Date[][] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((lead + days) / 7) }, (_, week) =>
    Array.from(
      { length: 7 },
      (_, day) => new Date(month.getFullYear(), month.getMonth(), 1 - lead + week * 7 + day),
    ),
  );
}

export function fullName(user: Pick<User, "firstName" | "lastName">): string {
  return `${user.firstName} ${user.lastName}`;
}
