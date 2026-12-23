import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./index";

const person = (id: string, role: string) => ({ id, firstName: "Prénom", lastName: id, role, bio: "" });
const message = {
  id: "x1",
  sender: "tutor",
  body: "Bonjour",
  createdAt: "2026-12-23T10:00:00Z",
  removedBy: null,
  reported: false,
};
const report = {
  id: "r1",
  author: person("t", "instructor"),
  reporter: person("l", "learner"),
  reason: "Propos déplacés",
  status: "open",
  createdAt: "2026-12-23T11:00:00Z",
  resolvedAt: null,
};
const detail = {
  ...report,
  messageBody: "Bonjour",
  messageSentAt: message.createdAt,
  messageRemovedBy: null,
};

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const reply = (body: unknown) =>
  fetchMock.mockResolvedValueOnce(
    body === undefined
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }),
  );
async function lastCall() {
  const request = fetchMock.mock.calls.at(-1)![0];
  const { pathname, search } = new URL(request.url);
  const text = await request.text();
  return [
    `${request.method} ${pathname.replace("/api/v1", "")}${search}`,
    text ? (JSON.parse(text) as unknown) : undefined,
  ];
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("messagerie avec l'API", () => {
  it.each([
    ["tutor", "/instructor"],
    ["learner", "/me"],
  ] as const)("utilise les routes de la personne : %s", async (side, root) => {
    const conversation = {
      mentorshipId: "m1",
      tutor: person("t", "instructor"),
      learner: person("l", "learner"),
      status: "active",
      unreadCount: 2,
    };
    reply([
      { ...conversation, lastMessage: message },
      { ...conversation, mentorshipId: "m2", lastMessage: null },
    ]);
    const rows = await httpApi.listConversations("ignoré", side);
    expect(rows.map((r) => r.lastMessage?.body)).toEqual(["Bonjour", undefined]);
    expect(await lastCall()).toEqual([`GET ${root}/conversations`, undefined]);

    reply({ items: [message], nextCursor: "c2" });
    const page = await httpApi.listMessages("ignoré", side, "m1", "c1");
    expect(page).toMatchObject({ items: [{ id: "x1", removedBy: undefined }], nextCursor: "c2" });
    expect(await lastCall()).toEqual([`GET ${root}/conversations/m1/messages?cursor=c1`, undefined]);

    reply(message);
    await httpApi.sendMentoringMessage("ignoré", side, "m1", "Bonjour");
    expect(await lastCall()).toEqual([`POST ${root}/conversations/m1/messages`, { body: "Bonjour" }]);
    reply(undefined);
    await httpApi.markConversationRead("ignoré", side, "m1", "x1");
    expect(await lastCall()).toEqual([`PUT ${root}/conversations/m1/read`, { messageId: "x1" }]);
    reply(undefined);
    await httpApi.deleteMessage("ignoré", side, "x1");
    expect(await lastCall()).toEqual([`DELETE ${root}/messages/x1`, undefined]);
    reply(undefined);
    await httpApi.reportMessage("ignoré", side, "x1", "Propos déplacés");
    expect(await lastCall()).toEqual([`POST ${root}/messages/x1/report`, { reason: "Propos déplacés" }]);
  });

  it("lit et traite les signalements", async () => {
    reply({ items: [report], nextCursor: "c2" });
    reply({ items: [{ ...report, id: "r2" }], nextCursor: null });
    expect((await httpApi.listMessageReports("open")).map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(await lastCall()).toEqual(["GET /admin/message-reports?state=open&cursor=c2", undefined]);
    reply(detail);
    expect((await httpApi.openMessageReport("r1")).messageBody).toBe("Bonjour");
    expect(await lastCall()).toEqual(["POST /admin/message-reports/r1/open", undefined]);
    reply({
      ...detail,
      status: "removed",
      resolvedAt: "2026-12-23T12:00:00Z",
      messageRemovedBy: "moderation",
    });
    expect(await httpApi.resolveMessageReport("r1", "removed")).toMatchObject({
      status: "removed",
      messageRemovedBy: "moderation",
    });
    expect(await lastCall()).toEqual(["POST /admin/message-reports/r1/resolve", { decision: "removed" }]);
  });
});
