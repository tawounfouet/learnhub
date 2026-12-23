import type {
  Assignment,
  AssignmentKind,
  AssignmentStatus,
  Course,
  Db,
  Mentorship,
  MentorshipStatus,
  Submission,
  SubmissionDecision,
} from "@/domain/types";
import {
  courseLessons,
  dayKey,
  findEnrollment,
  fullName,
  instructorCourses,
  isOverdue,
  progressPct,
} from "@/domain/selectors";
import { mutate, newId, query } from "./mockDb";
import {
  cancelUpcoming,
  NotFoundError,
  notify,
  publicUser,
  requireUser,
  ValidationError,
  type PublicUser,
} from "./mockHelpers";

// Accompagnement de la démo : mêmes règles que l'API (docs/API.md, section 6).

const MAX_OPEN_LINKS = 50;
const COOLDOWN_DAYS = 30;

export interface MentorshipView {
  id: string;
  tutor: PublicUser;
  goal: string;
  status: MentorshipStatus;
  createdAt: string;
  acceptedAt?: string;
  endedAt?: string;
}

export interface MenteeView {
  id: string;
  learner: PublicUser;
  goal: string;
  status: MentorshipStatus;
  createdAt: string;
  acceptedAt?: string;
  /** Cours du tuteur suivis par l'élève. */
  courses: { id: string; title: string; progress: number }[];
  lastActivityAt?: string;
  assignments: { open: number; toReview: number; overdue: number };
}

export interface AssignmentView {
  id: string;
  mentorshipId: string;
  tutor: PublicUser;
  learner: PublicUser;
  course?: { id: string; title: string };
  lesson?: { id: string; title: string };
  kind: AssignmentKind;
  title: string;
  dueOn?: string;
  overdue: boolean;
  status: AssignmentStatus;
  createdAt: string;
}

export interface AssignmentDetailView extends AssignmentView {
  instructions: string;
  submissions: Submission[];
}

export interface AssignmentInput {
  kind: AssignmentKind;
  title: string;
  instructions: string;
  /** Vide : pas d'échéance. */
  dueOn?: string;
  courseId?: string;
  lessonId?: string;
}

export type AssignmentPatchInput = Pick<AssignmentInput, "title" | "instructions" | "dueOn">;

// ---------- Aides ----------

function isOpen(a: Assignment): boolean {
  return a.status === "todo" || a.status === "changes_requested";
}

function requireLink(db: Db, id: string, side: "tutorId" | "learnerId", userId: string): Mentorship {
  const link = db.mentorships.find((m) => m.id === id && m[side] === userId);
  if (!link) throw new NotFoundError("Accompagnement");
  return link;
}

/** Le tuteur perd l'accès à la fin du lien ; l'élève garde ses devoirs en lecture. */
function findAssignment(db: Db, id: string, side: "tutorId" | "learnerId", userId: string) {
  const assignment = db.assignments.find((a) => a.id === id);
  const link = db.mentorships.find((m) => m.id === assignment?.mentorshipId && m[side] === userId);
  if (!assignment || !link || (side === "tutorId" && link.status !== "active"))
    throw new NotFoundError("Devoir");
  return { assignment, link };
}

function writableAssignment(db: Db, id: string, side: "tutorId" | "learnerId", userId: string) {
  const found = findAssignment(db, id, side, userId);
  if (found.link.status !== "active")
    throw new ValidationError("Cet accompagnement est terminé : le devoir est en lecture seule.");
  return found;
}

function mentorshipView(db: Db, link: Mentorship): MentorshipView {
  return {
    id: link.id,
    tutor: publicUser(db, link.tutorId),
    goal: link.goal,
    status: link.status,
    createdAt: link.createdAt,
    acceptedAt: link.acceptedAt,
    endedAt: link.endedAt,
  };
}

/** Cours du tuteur où l'élève est inscrit. */
function sharedCourses(db: Db, tutorId: string, learnerId: string): Course[] {
  return instructorCourses(db, tutorId).filter((c) => findEnrollment(db, learnerId, c.id));
}

function menteeView(db: Db, link: Mentorship): MenteeView {
  const now = new Date();
  const courses = sharedCourses(db, link.tutorId, link.learnerId);
  const tasks = db.assignments.filter((a) => a.mentorshipId === link.id);
  const activity = courses.map((c) => findEnrollment(db, link.learnerId, c.id)?.lastActivityAt ?? "");
  return {
    id: link.id,
    learner: publicUser(db, link.learnerId),
    goal: link.goal,
    status: link.status,
    createdAt: link.createdAt,
    acceptedAt: link.acceptedAt,
    courses: courses.map((c) => ({
      id: c.id,
      title: c.title,
      progress: progressPct(
        findEnrollment(db, link.learnerId, c.id),
        courseLessons(db, c).map((l) => l.id),
      ),
    })),
    lastActivityAt: activity.sort().at(-1) || undefined,
    assignments: {
      open: tasks.filter(isOpen).length,
      toReview: tasks.filter((a) => a.status === "submitted").length,
      overdue: tasks.filter((a) => isOverdue(a, now)).length,
    },
  };
}

function assignmentView(db: Db, a: Assignment): AssignmentView {
  const link = db.mentorships.find((m) => m.id === a.mentorshipId) as Mentorship;
  const course = db.courses.find((c) => c.id === a.courseId);
  const lesson = db.lessons.find((l) => l.id === a.lessonId);
  return {
    id: a.id,
    mentorshipId: a.mentorshipId,
    tutor: publicUser(db, link.tutorId),
    learner: publicUser(db, link.learnerId),
    course: course && { id: course.id, title: course.title },
    lesson: lesson && { id: lesson.id, title: lesson.title },
    kind: a.kind,
    title: a.title,
    dueOn: a.dueOn,
    overdue: isOverdue(a, new Date()),
    status: a.status,
    createdAt: a.createdAt,
  };
}

function detailView(db: Db, a: Assignment): AssignmentDetailView {
  return { ...assignmentView(db, a), instructions: a.instructions, submissions: a.submissions };
}

function newestFirst(a: { createdAt: string }, b: { createdAt: string }) {
  return b.createdAt.localeCompare(a.createdAt);
}

function checkTitle(title: string): string {
  const text = title.trim();
  if (text.length < 3 || text.length > 120)
    throw new ValidationError("Le titre doit compter entre 3 et 120 caractères.");
  return text;
}

function checkDue(dueOn: string | undefined): string | undefined {
  if (dueOn && dueOn < dayKey(new Date())) throw new ValidationError("L'échéance est déjà passée.");
  return dueOn || undefined;
}

// ---------- Tuteur ----------

export function listMentees(tutorId: string): Promise<MenteeView[]> {
  return query((db) =>
    db.mentorships
      .filter((m) => m.tutorId === tutorId && m.status !== "ended")
      .map((m) => menteeView(db, m))
      .sort((a, b) => a.learner.lastName.localeCompare(b.learner.lastName, "fr")),
  );
}

export function proposeMentorship(tutorId: string, learnerId: string, goal: string): Promise<MenteeView> {
  return mutate((db) => {
    const learner = requireUser(db, learnerId);
    if (
      learner.role !== "learner" ||
      learner.status !== "active" ||
      !sharedCourses(db, tutorId, learnerId).length
    )
      throw new NotFoundError("Apprenant");
    const links = db.mentorships.filter((m) => m.tutorId === tutorId);
    const pair = links.filter((m) => m.learnerId === learnerId);
    if (pair.some((m) => m.status !== "ended"))
      throw new ValidationError("Un accompagnement est déjà proposé ou en cours avec cet élève.");
    const limit = new Date(Date.now() - COOLDOWN_DAYS * 24 * 3600 * 1000).toISOString();
    if (pair.some((m) => m.endedById === learnerId && (m.endedAt ?? "") > limit))
      throw new ValidationError(
        `Cet élève a refusé ou arrêté l'accompagnement il y a moins de ${COOLDOWN_DAYS} jours.`,
      );
    if (links.filter((m) => m.status !== "ended").length >= MAX_OPEN_LINKS)
      throw new ValidationError(`Vous accompagnez déjà ${MAX_OPEN_LINKS} élèves, le maximum.`);
    const link: Mentorship = {
      id: newId("mt"),
      tutorId,
      learnerId,
      goal: goal.trim().slice(0, 200),
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    db.mentorships.push(link);
    notify(
      db,
      learnerId,
      "Proposition d'accompagnement",
      `${fullName(publicUser(db, tutorId))} vous propose un accompagnement. Vous pouvez accepter ou refuser.`,
      "/mentoring",
    );
    return menteeView(db, link);
  });
}

/** Termine le lien, ou retire une proposition (sans notification : rien n'avait commencé). */
export function endMentorshipAsTutor(tutorId: string, mentorshipId: string): Promise<void> {
  return mutate((db) => {
    const link = requireLink(db, mentorshipId, "tutorId", tutorId);
    if (link.status === "ended") return;
    const wasActive = link.status === "active";
    Object.assign(link, { status: "ended", endedAt: new Date().toISOString(), endedById: tutorId });
    cancelUpcoming(db, link.id);
    if (wasActive)
      notify(
        db,
        link.learnerId,
        "Accompagnement terminé",
        `${fullName(publicUser(db, tutorId))} a mis fin à votre accompagnement. Vos devoirs restent consultables.`,
        "/mentoring",
      );
  });
}

/** Devoirs donnés à un élève, ou à tous les élèves suivis. */
export function listGivenAssignments(tutorId: string, mentorshipId?: string): Promise<AssignmentView[]> {
  return query((db) => {
    const links = new Set(
      db.mentorships
        .filter((m) => m.tutorId === tutorId && m.status === "active")
        .map((m) => m.id)
        .filter((id) => !mentorshipId || id === mentorshipId),
    );
    return db.assignments
      .filter((a) => links.has(a.mentorshipId))
      .map((a) => assignmentView(db, a))
      .sort(newestFirst);
  });
}

export function getGivenAssignment(tutorId: string, assignmentId: string): Promise<AssignmentDetailView> {
  return query((db) => detailView(db, findAssignment(db, assignmentId, "tutorId", tutorId).assignment));
}

export function createAssignment(
  tutorId: string,
  mentorshipId: string,
  input: AssignmentInput,
): Promise<AssignmentDetailView> {
  return mutate((db) => {
    const link = requireLink(db, mentorshipId, "tutorId", tutorId);
    if (link.status === "ended") throw new NotFoundError("Accompagnement");
    if (link.status !== "active")
      throw new ValidationError("L'élève n'a pas encore accepté l'accompagnement.");
    const lesson = db.lessons.find((l) => l.id === input.lessonId);
    if (input.lessonId && (!lesson || (input.courseId && lesson.courseId !== input.courseId)))
      throw new ValidationError("Leçon inconnue dans ce cours.");
    const courseId = lesson?.courseId ?? (input.courseId || undefined);
    if (courseId && !sharedCourses(db, tutorId, link.learnerId).some((c) => c.id === courseId))
      throw new ValidationError("Choisissez l'un de vos cours, suivi par cet élève.");
    const assignment: Assignment = {
      id: newId("as"),
      mentorshipId,
      courseId,
      lessonId: lesson?.id,
      kind: input.kind,
      title: checkTitle(input.title),
      instructions: input.instructions.trim(),
      dueOn: checkDue(input.dueOn),
      status: "todo",
      createdAt: new Date().toISOString(),
      submissions: [],
    };
    db.assignments.push(assignment);
    notify(
      db,
      link.learnerId,
      "Nouveau devoir",
      `${fullName(publicUser(db, tutorId))} vous a confié « ${assignment.title} ».`,
      `/mentoring/${assignment.id}`,
    );
    return detailView(db, assignment);
  });
}

export function updateAssignment(
  tutorId: string,
  assignmentId: string,
  input: AssignmentPatchInput,
): Promise<AssignmentDetailView> {
  return mutate((db) => {
    const { assignment } = writableAssignment(db, assignmentId, "tutorId", tutorId);
    if (!isOpen(assignment)) throw new ValidationError("Un devoir rendu ou terminé ne se modifie plus.");
    assignment.title = checkTitle(input.title);
    assignment.instructions = input.instructions.trim();
    // Une échéance déjà passée peut rester en place, mais pas être choisie.
    if ((input.dueOn || undefined) !== assignment.dueOn) assignment.dueOn = checkDue(input.dueOn);
    return detailView(db, assignment);
  });
}

export function deleteAssignment(tutorId: string, assignmentId: string): Promise<void> {
  return mutate((db) => {
    const { assignment } = writableAssignment(db, assignmentId, "tutorId", tutorId);
    if (assignment.submissions.length)
      throw new ValidationError("L'élève a déjà rendu un travail : ce devoir ne se supprime plus.");
    db.assignments = db.assignments.filter((a) => a.id !== assignmentId);
  });
}

export function reviewAssignment(
  tutorId: string,
  assignmentId: string,
  decision: SubmissionDecision,
  feedback: string,
): Promise<AssignmentDetailView> {
  return mutate((db) => {
    const approved = decision === "approved";
    if (!approved && !feedback.trim())
      throw new ValidationError("Expliquez à l'élève ce qu'il doit reprendre.");
    const { assignment, link } = writableAssignment(db, assignmentId, "tutorId", tutorId);
    const submission = assignment.submissions.find((s) => !s.reviewedAt);
    if (assignment.status !== "submitted" || !submission)
      throw new ValidationError("Aucun travail à corriger pour ce devoir.");
    Object.assign(submission, {
      decision,
      feedback: feedback.trim(),
      reviewedAt: new Date().toISOString(),
    });
    assignment.status = approved ? "done" : "changes_requested";
    notify(
      db,
      link.learnerId,
      approved ? "Travail validé" : "Travail à reprendre",
      `${fullName(publicUser(db, tutorId))} a ${approved ? "validé" : "commenté"} « ${assignment.title} ».${approved ? "" : " Une reprise est demandée."}`,
      `/mentoring/${assignment.id}`,
      approved,
    );
    return detailView(db, assignment);
  });
}

// ---------- Élève ----------

export function listMentorships(learnerId: string): Promise<MentorshipView[]> {
  return query((db) =>
    db.mentorships
      .filter((m) => m.learnerId === learnerId)
      .map((m) => mentorshipView(db, m))
      .sort(newestFirst),
  );
}

export function acceptMentorship(
  learnerId: string,
  mentorshipId: string,
  adultConfirmed: boolean,
): Promise<MentorshipView> {
  return mutate((db) => {
    if (!adultConfirmed) throw new ValidationError("Confirmez que vous êtes majeur pour accepter.");
    const link = requireLink(db, mentorshipId, "learnerId", learnerId);
    if (link.status !== "pending") throw new ValidationError("Cette proposition a déjà été traitée.");
    link.status = "active";
    link.acceptedAt = new Date().toISOString();
    notify(
      db,
      link.tutorId,
      "Accompagnement accepté",
      `${fullName(publicUser(db, learnerId))} a accepté votre accompagnement.`,
      `/studio/mentoring/${link.id}`,
      true,
    );
    return mentorshipView(db, link);
  });
}

/** Refuse une proposition ou met fin à l'accompagnement. */
export function endMentorshipAsLearner(learnerId: string, mentorshipId: string): Promise<void> {
  return mutate((db) => {
    const link = requireLink(db, mentorshipId, "learnerId", learnerId);
    if (link.status === "ended") return;
    const refused = link.status === "pending";
    Object.assign(link, { status: "ended", endedAt: new Date().toISOString(), endedById: learnerId });
    cancelUpcoming(db, link.id);
    notify(
      db,
      link.tutorId,
      refused ? "Proposition refusée" : "Accompagnement terminé",
      `${fullName(publicUser(db, learnerId))} ${refused ? "a refusé" : "a mis fin à"} votre accompagnement.`,
      "/studio/mentoring",
    );
  });
}

export function listMyAssignments(learnerId: string): Promise<AssignmentView[]> {
  return query((db) => {
    const links = new Set(db.mentorships.filter((m) => m.learnerId === learnerId).map((m) => m.id));
    return db.assignments
      .filter((a) => links.has(a.mentorshipId))
      .map((a) => assignmentView(db, a))
      .sort(newestFirst);
  });
}

export function getMyAssignment(learnerId: string, assignmentId: string): Promise<AssignmentDetailView> {
  return query((db) => detailView(db, findAssignment(db, assignmentId, "learnerId", learnerId).assignment));
}

export function submitAssignment(
  learnerId: string,
  assignmentId: string,
  body: string,
  link: string,
): Promise<AssignmentDetailView> {
  return mutate((db) => {
    const { assignment, link: mentorship } = writableAssignment(db, assignmentId, "learnerId", learnerId);
    if (assignment.kind !== "work")
      throw new ValidationError("Ce devoir n'attend pas de travail : cochez-le une fois terminé.");
    if (!isOpen(assignment)) throw new ValidationError("Ce devoir est déjà rendu ou terminé.");
    if (!body.trim()) throw new ValidationError("Décrivez votre travail avant de le rendre.");
    if (link.trim() && !/^https:\/\/\S+$/.test(link.trim()))
      throw new ValidationError("Lien https:// attendu.");
    assignment.submissions.push({
      id: newId("sb"),
      body: body.trim(),
      link: link.trim() || undefined,
      createdAt: new Date().toISOString(),
      feedback: "",
    });
    assignment.status = "submitted";
    notify(
      db,
      mentorship.tutorId,
      "Travail rendu",
      `${fullName(publicUser(db, learnerId))} a rendu « ${assignment.title} ».`,
      `/studio/mentoring/${mentorship.id}`,
    );
    return detailView(db, assignment);
  });
}

/** Coche ou décoche un devoir sans rendu. */
export function checkAssignment(
  learnerId: string,
  assignmentId: string,
  completed: boolean,
): Promise<AssignmentDetailView> {
  return mutate((db) => {
    const { assignment } = writableAssignment(db, assignmentId, "learnerId", learnerId);
    if (assignment.kind !== "check")
      throw new ValidationError("Ce devoir attend un travail : rendez-le pour le terminer.");
    assignment.status = completed ? "done" : "todo";
    return detailView(db, assignment);
  });
}
