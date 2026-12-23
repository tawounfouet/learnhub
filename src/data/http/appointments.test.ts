import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./index";

const person = (id: string, role: string) => ({ id, firstName: "Prénom", lastName: id, role, bio: "" });
const appointment = {
  id: "r1",
  mentorshipId: "m1",
  tutor: person("t", "instructor"),
  learner: person("l", "learner"),
  proposedBy: "tutor",
  title: "Point projet",
  startsAt: "2026-12-30T17:00:00Z",
  durationMinutes: 30,
  meetingUrl: null,
  status: "proposed",
  createdAt: "2026-12-23T10:00:00Z",
};
const FROM = "2026-12-01T00:00:00.000Z";
const input = { title: "Point projet", startsAt: appointment.startsAt, durationMinutes: 30, meetingUrl: " " };

const fetchMock = vi.fn<(request: Request) => Promise<Response>>();
const reply = (body: unknown) =>
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }),
  );
async function lastCall() {
  const request = fetchMock.mock.calls.at(-1)![0];
  const { pathname, search } = new URL(request.url);
  const text = await request.text();
  return [
    `${request.method} ${pathname.replace("/api/v1", "")}${decodeURIComponent(search)}`,
    text ? (JSON.parse(text) as unknown) : undefined,
  ];
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("rendez-vous (API réelle)", () => {
  it.each([
    ["tutor", "/instructor", "/instructor/mentees"],
    ["learner", "/me", "/me/mentorships"],
  ] as const)("appelle les routes de la personne (%s)", async (side, prefix, parent) => {
    reply({ items: [appointment], nextCursor: "suite" });
    reply({ items: [{ ...appointment, id: "r2", meetingUrl: "https://a.example" }], nextCursor: null });
    const list = await httpApi.listAppointments("u", side, FROM);
    expect(list.map((a) => [a.id, a.meetingUrl])).toEqual([
      ["r1", undefined],
      ["r2", "https://a.example"],
    ]);
    expect((await lastCall())[0]).toBe(`GET ${prefix}/appointments?from=${FROM}&cursor=suite`);

    reply(appointment);
    await httpApi.proposeAppointment("u", side, "m1", input);
    expect(await lastCall()).toEqual([`POST ${parent}/m1/appointments`, { ...input, meetingUrl: null }]);
    reply(appointment);
    await httpApi.answerAppointment("u", side, "r1", true);
    expect(await lastCall()).toEqual([`POST ${prefix}/appointments/r1/answer`, { accepted: true }]);
    reply(appointment);
    await httpApi.cancelAppointment("u", side, "r1");
    expect(await lastCall()).toEqual([`POST ${prefix}/appointments/r1/cancel`, undefined]);
    reply(appointment);
    await httpApi.setMeetingUrl("u", side, "r1", "https://b.example ");
    expect(await lastCall()).toEqual([
      `PUT ${prefix}/appointments/r1/meeting-url`,
      { meetingUrl: "https://b.example" },
    ]);
  });
});
