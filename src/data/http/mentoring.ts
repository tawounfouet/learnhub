import type {
  AssignmentDetailView,
  AssignmentInput,
  AssignmentPatchInput,
  AssignmentView,
  MenteeView,
  MentorshipView,
  PublicUser,
} from "@/data/api";
import type { SubmissionDecision } from "@/domain/types";
import { client, unwrap, type Schemas } from "./client";

// Accompagnement avec l'API réelle (docs/API.md, section 6).

export function toPublicUser(u: Schemas["PublicUserOut"]): PublicUser {
  return { id: u.id, firstName: u.firstName, lastName: u.lastName, role: u.role, bio: u.bio };
}

function toMentee(m: Schemas["MenteeOut"]): MenteeView {
  return {
    id: m.id,
    learner: toPublicUser(m.learner),
    goal: m.goal,
    status: m.status,
    createdAt: m.createdAt,
    acceptedAt: m.acceptedAt ?? undefined,
    courses: m.courses.map((c) => ({ id: c.id, title: c.title, progress: c.progress })),
    lastActivityAt: m.lastActivityAt ?? undefined,
    assignments: m.assignments,
  };
}

function toMentorship(m: Schemas["MentorshipOut"]): MentorshipView {
  return {
    id: m.id,
    tutor: toPublicUser(m.tutor),
    goal: m.goal,
    status: m.status,
    createdAt: m.createdAt,
    acceptedAt: m.acceptedAt ?? undefined,
    endedAt: m.endedAt ?? undefined,
  };
}

function toAssignment(a: Schemas["AssignmentOut"]): AssignmentView {
  return {
    id: a.id,
    mentorshipId: a.mentorshipId,
    tutor: toPublicUser(a.tutor),
    learner: toPublicUser(a.learner),
    course: a.course ? { id: a.course.id, title: a.course.title } : undefined,
    lesson: a.lesson ?? undefined,
    kind: a.kind,
    title: a.title,
    dueOn: a.dueOn ?? undefined,
    overdue: a.overdue,
    status: a.status,
    createdAt: a.createdAt,
  };
}

function toDetail(a: Schemas["AssignmentDetailOut"]): AssignmentDetailView {
  return {
    ...toAssignment(a),
    instructions: a.instructions,
    submissions: a.submissions.map((s) => ({
      id: s.id,
      body: s.body,
      link: s.link ?? undefined,
      createdAt: s.createdAt,
      decision: s.decision ?? undefined,
      feedback: s.feedback,
      reviewedAt: s.reviewedAt ?? undefined,
    })),
  };
}

/** Toutes les pages, 50 devoirs à la fois. */
async function allPages(
  fetchPage: (cursor?: string) => Promise<Schemas["AssignmentPage"]>,
): Promise<AssignmentView[]> {
  const rows: AssignmentView[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor);
    rows.push(...page.items.map(toAssignment));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

// ---------- Tuteur ----------

export async function listMentees(_tutorId: string): Promise<MenteeView[]> {
  return (await unwrap(client.GET("/api/v1/instructor/mentees"))).map(toMentee);
}

export async function proposeMentorship(
  _tutorId: string,
  learnerId: string,
  goal: string,
): Promise<MenteeView> {
  return toMentee(await unwrap(client.POST("/api/v1/instructor/mentees", { body: { learnerId, goal } })));
}

export async function endMentorshipAsTutor(_tutorId: string, mentorshipId: string): Promise<void> {
  await unwrap(
    client.POST("/api/v1/instructor/mentees/{mentorship_id}/end", {
      params: { path: { mentorship_id: mentorshipId } },
    }),
  );
}

export function listGivenAssignments(_tutorId: string, mentorshipId?: string): Promise<AssignmentView[]> {
  return allPages((cursor) =>
    unwrap(client.GET("/api/v1/instructor/assignments", { params: { query: { mentorshipId, cursor } } })),
  );
}

export async function getGivenAssignment(
  _tutorId: string,
  assignmentId: string,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.GET("/api/v1/instructor/assignments/{assignment_id}", {
        params: { path: { assignment_id: assignmentId } },
      }),
    ),
  );
}

export async function createAssignment(
  _tutorId: string,
  mentorshipId: string,
  input: AssignmentInput,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.POST("/api/v1/instructor/mentees/{mentorship_id}/assignments", {
        params: { path: { mentorship_id: mentorshipId } },
        body: {
          kind: input.kind,
          title: input.title,
          instructions: input.instructions,
          dueOn: input.dueOn || null,
          courseId: input.courseId || null,
          lessonId: input.lessonId || null,
        },
      }),
    ),
  );
}

export async function updateAssignment(
  _tutorId: string,
  assignmentId: string,
  input: AssignmentPatchInput,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.PATCH("/api/v1/instructor/assignments/{assignment_id}", {
        params: { path: { assignment_id: assignmentId } },
        body: { title: input.title, instructions: input.instructions, dueOn: input.dueOn || null },
      }),
    ),
  );
}

export async function deleteAssignment(_tutorId: string, assignmentId: string): Promise<void> {
  await unwrap(
    client.DELETE("/api/v1/instructor/assignments/{assignment_id}", {
      params: { path: { assignment_id: assignmentId } },
    }),
  );
}

export async function reviewAssignment(
  _tutorId: string,
  assignmentId: string,
  decision: SubmissionDecision,
  feedback: string,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.POST("/api/v1/instructor/assignments/{assignment_id}/review", {
        params: { path: { assignment_id: assignmentId } },
        body: { decision, feedback },
      }),
    ),
  );
}

// ---------- Élève ----------

export async function listMentorships(_learnerId: string): Promise<MentorshipView[]> {
  return (await unwrap(client.GET("/api/v1/me/mentorships"))).map(toMentorship);
}

export async function acceptMentorship(
  _learnerId: string,
  mentorshipId: string,
  adultConfirmed: boolean,
): Promise<MentorshipView> {
  return toMentorship(
    await unwrap(
      client.POST("/api/v1/me/mentorships/{mentorship_id}/accept", {
        params: { path: { mentorship_id: mentorshipId } },
        body: { adultConfirmed },
      }),
    ),
  );
}

export async function endMentorshipAsLearner(_learnerId: string, mentorshipId: string): Promise<void> {
  await unwrap(
    client.POST("/api/v1/me/mentorships/{mentorship_id}/end", {
      params: { path: { mentorship_id: mentorshipId } },
    }),
  );
}

export function listMyAssignments(_learnerId: string): Promise<AssignmentView[]> {
  return allPages((cursor) =>
    unwrap(client.GET("/api/v1/me/assignments", { params: { query: { cursor } } })),
  );
}

export async function getMyAssignment(
  _learnerId: string,
  assignmentId: string,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.GET("/api/v1/me/assignments/{assignment_id}", {
        params: { path: { assignment_id: assignmentId } },
      }),
    ),
  );
}

export async function submitAssignment(
  _learnerId: string,
  assignmentId: string,
  body: string,
  link: string,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.POST("/api/v1/me/assignments/{assignment_id}/submissions", {
        params: { path: { assignment_id: assignmentId } },
        body: { body, link: link.trim() || null },
      }),
    ),
  );
}

export async function checkAssignment(
  _learnerId: string,
  assignmentId: string,
  completed: boolean,
): Promise<AssignmentDetailView> {
  return toDetail(
    await unwrap(
      client.PUT("/api/v1/me/assignments/{assignment_id}/completion", {
        params: { path: { assignment_id: assignmentId } },
        body: { completed },
      }),
    ),
  );
}
