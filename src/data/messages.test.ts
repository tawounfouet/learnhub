import { beforeEach, describe, expect, it } from "vitest";
import * as api from "./api";
import { __setDbForTests, mutate } from "./mockDb";
import { buildSeed } from "./seed";

const LINK = "mt-marie";
const send = (side: "tutor" | "learner", body: string) =>
  api.sendMentoringMessage(side === "tutor" ? "u-jean" : "u-marie", side, LINK, body);
const titles = async (userId: string) => (await api.listNotifications(userId)).map((n) => n.title);
const marie = async () =>
  (await api.listConversations("u-marie", "learner")).find((c) => c.mentorshipId === LINK)!;

beforeEach(() => {
  __setDbForTests(buildSeed(new Date()));
});

describe("messagerie", () => {
  it("compte les messages non lus et n'envoie qu'un avis avant la lecture", async () => {
    await api.markConversationRead("u-marie", "learner", LINK, "ms-5");
    expect((await marie()).unreadCount).toBe(0);
    await send("tutor", " Bonjour ");
    const last = await send("tutor", "Encore moi");
    expect(await marie()).toMatchObject({ unreadCount: 2, lastMessage: { id: last.id, body: "Encore moi" } });
    expect((await titles("u-marie")).filter((t) => t === "Nouveau message")).toHaveLength(1);
    await api.markConversationRead("u-marie", "learner", LINK, last.id);
    expect(await titles("u-marie")).not.toContain("Nouveau message");
    const { items } = await api.listMessages("u-marie", "learner", LINK);
    expect(items[0]).toMatchObject({ body: "Encore moi", sender: "tutor" });
    expect(items[1].body).toBe("Bonjour");
  });

  it("refuse un message vide et l'accès d'une autre personne", async () => {
    await expect(send("tutor", "  ")).rejects.toThrow("2 000");
    await expect(api.listMessages("u-anne", "tutor", LINK)).rejects.toThrow("introuvable");
    await expect(api.listMessages("u-marie", "learner", "mt-anne")).rejects.toThrow("introuvable");
    await expect(api.markConversationRead("u-jean", "tutor", LINK, "ms-6")).rejects.toThrow("introuvable");
    await expect(api.deleteMessage("u-anne", "tutor", "ms-1")).rejects.toThrow("introuvable");
  });

  it("supprime ses propres messages seulement", async () => {
    await expect(api.deleteMessage("u-marie", "learner", "ms-5")).rejects.toThrow("propres messages");
    await api.deleteMessage("u-jean", "tutor", "ms-5");
    await api.deleteMessage("u-jean", "tutor", "ms-5");
    expect(await marie()).toMatchObject({ unreadCount: 0, lastMessage: { body: "", removedBy: "author" } });
    await expect(api.reportMessage("u-marie", "learner", "ms-5", "Trop tard")).rejects.toThrow("retiré");
  });

  it("reste lisible par l'élève seul après la fin de l'accompagnement", async () => {
    await api.endMentorshipAsTutor("u-jean", LINK);
    const mine = await api.listConversations("u-jean", "tutor");
    expect(mine.some((c) => c.mentorshipId === LINK)).toBe(false);
    expect((await marie()).status).toBe("ended");
    await expect(send("learner", "Encore")).rejects.toThrow("terminé");
  });
});

describe("messages signalés", () => {
  it("transmet le message à la modération, qui le retire", async () => {
    await expect(api.reportMessage("u-jean", "tutor", "ms-5", "Motif")).rejects.toThrow("propre message");
    await expect(api.reportMessage("u-marie", "learner", "ms-5", "Non")).rejects.toThrow("motif");
    await api.reportMessage("u-marie", "learner", "ms-5", "Propos déplacés");
    await expect(api.reportMessage("u-marie", "learner", "ms-5", "Encore")).rejects.toThrow("déjà signalé");
    expect((await titles("u-camille"))[0]).toBe("Message signalé");
    expect((await marie()).lastMessage?.reported).toBe(true);

    const report = (await api.listMessageReports("open")).at(-1)!;
    expect(report).toMatchObject({ author: { id: "u-jean" }, reporter: { id: "u-marie" } });
    expect(report).not.toHaveProperty("messageBody");
    expect((await api.openMessageReport(report.id)).messageBody).toContain("Bonne piste");
    await api.resolveMessageReport(report.id, "removed");
    await expect(api.resolveMessageReport(report.id, "dismissed")).rejects.toThrow("déjà traité");
    expect((await marie()).lastMessage).toMatchObject({ body: "", removedBy: "moderation" });
    expect((await titles("u-jean"))[0]).toBe("Message retiré");
    expect((await titles("u-marie"))[0]).toBe("Signalement traité");
    const log = await api.listAuditLog({ targetType: "message_report" });
    expect(log.map((e) => e.action)).toEqual(["message.remove", "message.view"]);
    expect(log[0].targetLabel).toBe("Message de Jean Martin");
  });

  it("classe sans suite : le message reste affiché", async () => {
    await api.resolveMessageReport("rp-1", "dismissed");
    expect(await api.listMessageReports("open")).toEqual([]);
    expect((await api.listMessageReports("resolved"))[0].status).toBe("dismissed");
    expect(await mutate((db) => db.messages.find((m) => m.id === "ms-8")?.removedBy)).toBeUndefined();
    await expect(api.openMessageReport("rp-0")).rejects.toThrow("introuvable");
  });
});
