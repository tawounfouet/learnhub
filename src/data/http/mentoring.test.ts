import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiProblemError } from "./client";
import { httpApi } from "./index";

const person = (id: string, role: string) => ({ id, firstName: "Prénom", lastName: id, role, bio: "" });
const assignment = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  mentorshipId: "m1",
  tutor: person("t", "instructor"),
  learner: person("l", "learner"),
  course: { id: "c1", slug: "cours", title: "Cours" },
  lesson: null,
  kind: "work",
  title: "Devoir",
  dueOn: null,
  overdue: false,
  status: "todo",
  createdAt: "2026-12-20T10:00:00Z",
  ...extra,
});
const detail = {
  ...assignment("a1", { dueOn: "2026-12-30", lesson: { id: "l1", title: "Leçon" } }),
  instructions: "Consignes",
  submissions: [
    {
      id: "s1",
      body: "Fait",
      link: null,
      createdAt: "2026-12-21T10:00:00Z",
      decision: null,
      feedback: "",
      reviewedAt: null,
    },
  ],
};
const mentee = {
  id: "m1",
  learner: person("l", "learner"),
  goal: "",
  status: "pending",
  createdAt: "2026-12-20T10:00:00Z",
  acceptedAt: null,
  courses: [{ id: "c1", slug: "cours", title: "Cours", progress: 40 }],
  lastActivityAt: null,
  assignments: { open: 1, toReview: 0, overdue: 0 },
};
const mentorship = { ...mentee, tutor: person("t", "instructor"), endedAt: null };

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const reply = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(
    new Response(status === 204 ? null : JSON.stringify(body), {
      status,
      headers: { "Content-Type": status >= 400 ? "application/problem+json" : "application/json" },
    }),
  );
async function lastCall() {
  const request = fetchMock.mock.calls.at(-1)![0];
  const text = await request.text();
  return {
    call: `${request.method} ${new URL(request.url).pathname.replace("/api/v1", "")}`,
    body: text ? (JSON.parse(text) as unknown) : undefined,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("accompagnement (API réelle)", () => {
  it("convertit les liens et envoie propositions, acceptation et fin", async () => {
    reply([mentee]);
    expect(await httpApi.listMentees("t")).toMatchObject([
      { id: "m1", acceptedAt: undefined, courses: [{ id: "c1", title: "Cours", progress: 40 }] },
    ]);
    reply(mentee, 201);
    await httpApi.proposeMentorship("t", "l", "Objectif");
    expect(await lastCall()).toEqual({
      call: "POST /instructor/mentees",
      body: { learnerId: "l", goal: "Objectif" },
    });
    reply([mentorship]);
    expect((await httpApi.listMentorships("l"))[0]).toMatchObject({ endedAt: undefined, tutor: { id: "t" } });
    reply(mentorship);
    await httpApi.acceptMentorship("l", "m1", true);
    expect(await lastCall()).toEqual({
      call: "POST /me/mentorships/m1/accept",
      body: { adultConfirmed: true },
    });
    reply(null, 204);
    await httpApi.endMentorshipAsTutor("t", "m1");
    expect((await lastCall()).call).toBe("POST /instructor/mentees/m1/end");
    reply(null, 204);
    await httpApi.endMentorshipAsLearner("l", "m1");
    expect((await lastCall()).call).toBe("POST /me/mentorships/m1/end");
  });

  it("charge toutes les pages de devoirs", async () => {
    reply({ items: [assignment("a1")], nextCursor: "suite" });
    reply({ items: [assignment("a2", { course: null })], nextCursor: null });
    const rows = await httpApi.listGivenAssignments("t", "m1");
    expect(rows.map((a) => [a.id, a.course?.id])).toEqual([
      ["a1", "c1"],
      ["a2", undefined],
    ]);
    const second = new URL(fetchMock.mock.calls[1][0].url).searchParams;
    expect(Object.fromEntries(second)).toEqual({ mentorshipId: "m1", cursor: "suite" });
    reply({ items: [], nextCursor: null });
    expect(await httpApi.listMyAssignments("l")).toEqual([]);
  });

  it("envoie chaque action sur un devoir", async () => {
    const input = { kind: "work" as const, title: "Devoir", instructions: "Consignes", dueOn: "" };
    reply(detail, 201);
    await httpApi.createAssignment("t", "m1", { ...input, lessonId: "l1" });
    expect(await lastCall()).toEqual({
      call: "POST /instructor/mentees/m1/assignments",
      body: { ...input, dueOn: null, courseId: null, lessonId: "l1" },
    });
    reply(detail);
    await httpApi.updateAssignment("t", "a1", input);
    expect(await lastCall()).toEqual({
      call: "PATCH /instructor/assignments/a1",
      body: { title: "Devoir", instructions: "Consignes", dueOn: null },
    });
    reply(detail);
    await httpApi.reviewAssignment("t", "a1", "approved", "Bien");
    expect(await lastCall()).toEqual({
      call: "POST /instructor/assignments/a1/review",
      body: { decision: "approved", feedback: "Bien" },
    });
    reply(null, 204);
    await httpApi.deleteAssignment("t", "a1");
    expect((await lastCall()).call).toBe("DELETE /instructor/assignments/a1");
    reply(detail, 201);
    await httpApi.submitAssignment("l", "a1", "Fait", " ");
    expect(await lastCall()).toEqual({
      call: "POST /me/assignments/a1/submissions",
      body: { body: "Fait", link: null },
    });
    reply(detail);
    await httpApi.checkAssignment("l", "a1", true);
    expect(await lastCall()).toEqual({
      call: "PUT /me/assignments/a1/completion",
      body: { completed: true },
    });
  });

  it("lit le détail et garde le message d'erreur de l'API", async () => {
    reply(detail);
    expect(await httpApi.getMyAssignment("l", "a1")).toMatchObject({
      dueOn: "2026-12-30",
      submissions: [{ id: "s1", link: undefined, decision: undefined, reviewedAt: undefined }],
    });
    reply({ code: "conflict", status: 409, detail: "Déjà rendu." }, 409);
    const error = await httpApi.getGivenAssignment("t", "a1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiProblemError);
    expect((error as Error).message).toBe("Déjà rendu.");
  });
});
