import { beforeEach, describe, expect, it } from "vitest";
import * as api from "./api";
import { __setDbForTests, mutate } from "./mockDb";
import { buildSeed } from "./seed";

const HOUR = 3600 * 1000;
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const input = (extra: Partial<api.AppointmentInput> = {}): api.AppointmentInput => ({
  title: "Point projet",
  startsAt: at(24),
  durationMinutes: 30,
  ...extra,
});
const propose = (side: "tutor" | "learner", extra: Partial<api.AppointmentInput> = {}) =>
  api.proposeAppointment(side === "tutor" ? "u-jean" : "u-marie", side, "mt-marie", input(extra));
const titles = async (userId: string) => (await api.listNotifications(userId)).map((n) => n.title);

beforeEach(() => {
  __setDbForTests(buildSeed(new Date()));
});

describe("rendez-vous", () => {
  it("se propose d'un côté et se confirme ou se décline de l'autre", async () => {
    const first = await propose("learner", { title: " Point projet " });
    expect(first).toMatchObject({ status: "proposed", proposedBy: "learner", title: "Point projet" });
    expect((await titles("u-jean"))[0]).toBe("Rendez-vous proposé");
    await expect(api.answerAppointment("u-marie", "learner", first.id, true)).rejects.toThrow("répondre");
    await expect(api.cancelAppointment("u-jean", "tutor", first.id)).rejects.toThrow("décliner");
    expect((await api.answerAppointment("u-jean", "tutor", first.id, true)).status).toBe("confirmed");
    expect((await titles("u-marie"))[0]).toBe("Rendez-vous confirmé");
    await expect(api.answerAppointment("u-jean", "tutor", first.id, false)).rejects.toThrow("déjà confirmé");
    expect((await api.cancelAppointment("u-jean", "tutor", first.id)).status).toBe("cancelled");
    expect((await titles("u-marie"))[0]).toBe("Rendez-vous annulé");
    await expect(api.cancelAppointment("u-jean", "tutor", first.id)).rejects.toThrow("décliné ou annulé");

    const second = await propose("tutor");
    expect((await api.answerAppointment("u-marie", "learner", second.id, false)).status).toBe("declined");
    expect((await titles("u-jean"))[0]).toBe("Rendez-vous décliné");
  });

  it("refuse les valeurs invalides", async () => {
    await expect(propose("tutor", { title: "ab" })).rejects.toThrow("entre 3 et 120");
    await expect(propose("tutor", { startsAt: at(-1) })).rejects.toThrow("à venir");
    await expect(propose("tutor", { startsAt: "" })).rejects.toThrow("à venir");
    await expect(propose("tutor", { startsAt: at(24 * 200) })).rejects.toThrow("six prochains mois");
    await expect(propose("tutor", { meetingUrl: "http://exemple.org" })).rejects.toThrow("https://");
    await expect(api.proposeAppointment("u-anne", "tutor", "mt-anne", input())).rejects.toThrow(
      "pas encore été accepté",
    );
  });

  it("plafonne les rendez-vous à venir", async () => {
    await mutate((db) => {
      const model = db.appointments.find((a) => a.id === "rv-point")!;
      for (let i = 0; i < 18; i++) db.appointments.push({ ...model, id: `rv-${i}` });
    });
    await expect(propose("tutor")).rejects.toThrow("déjà 20 rendez-vous");
  });

  it("change le lien de visio jusqu'à la fin du rendez-vous", async () => {
    const url = "https://visio.example.org/salle";
    expect((await api.setMeetingUrl("u-marie", "learner", "rv-projet", url)).meetingUrl).toBe(url);
    expect((await titles("u-jean"))[0]).toBe("Lien de visio modifié");
    const count = (await titles("u-jean")).length;
    await api.setMeetingUrl("u-marie", "learner", "rv-projet", url);
    expect(await titles("u-jean")).toHaveLength(count);
    expect((await api.setMeetingUrl("u-marie", "learner", "rv-projet", " ")).meetingUrl).toBeUndefined();
    await mutate((db) => {
      db.appointments.find((a) => a.id === "rv-projet")!.startsAt = at(-0.25);
    });
    await api.setMeetingUrl("u-marie", "learner", "rv-projet", url);
    await expect(api.answerAppointment("u-marie", "learner", "rv-projet", true)).rejects.toThrow("passée");
    await expect(api.setMeetingUrl("u-marie", "learner", "rv-debut", url)).rejects.toThrow("passée");
  });

  it("limite l'accès aux deux personnes, dans l'ordre chronologique", async () => {
    const list = await api.listAppointments("u-marie", "learner", at(-24 * 30));
    expect(list.map((a) => a.id)).toEqual(["rv-debut", "rv-point", "rv-projet"]);
    expect(await api.listAppointments("u-marie", "learner", at(0))).toHaveLength(2);
    expect(await api.listAppointments("u-anne", "tutor", at(-24 * 30))).toEqual([]);
    await expect(api.cancelAppointment("u-anne", "tutor", "rv-point")).rejects.toBeInstanceOf(
      api.NotFoundError,
    );
    await expect(api.proposeAppointment("u-anne", "tutor", "mt-marie", input())).rejects.toBeInstanceOf(
      api.NotFoundError,
    );
  });

  it("annule les rendez-vous à venir à la fin de l'accompagnement", async () => {
    await api.endMentorshipAsTutor("u-jean", "mt-marie");
    const kept = await api.listAppointments("u-marie", "learner", at(-24 * 30));
    expect(kept.map((a) => a.status)).toEqual(["confirmed", "cancelled", "cancelled"]);
    const others = await api.listAppointments("u-jean", "tutor", at(-24 * 30));
    expect(others.some((a) => a.mentorshipId === "mt-marie")).toBe(false);
    await expect(api.cancelAppointment("u-marie", "learner", "rv-point")).rejects.toThrow("terminé");
    await expect(api.cancelAppointment("u-jean", "tutor", "rv-point")).rejects.toThrow("introuvable");
  });

  it("donne au tuteur les devoirs de tous ses élèves", async () => {
    const all = await api.listGivenAssignments("u-jean");
    expect(new Set(all.map((a) => a.mentorshipId)).size).toBe(2);
  });
});
