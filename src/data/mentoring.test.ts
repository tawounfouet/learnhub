import { beforeEach, describe, expect, it } from "vitest";
import * as api from "./api";
import { __setDbForTests, mutate, peek } from "./mockDb";
import { buildSeed } from "./seed";

const DAY = 24 * 3600 * 1000;
const work = { kind: "work" as const, title: "Un devoir", instructions: "" };

beforeEach(() => {
  __setDbForTests(buildSeed(new Date()));
});

/** Apprenant de Jean sans accompagnement. */
async function freeLearner(): Promise<string> {
  const taken = (await api.listMentees("u-jean")).map((m) => m.learner.id);
  const rows = await api.listInstructorStudents("u-jean");
  const suspended = await peek((db) => db.users.filter((u) => u.status !== "active").map((u) => u.id));
  return rows.find((r) => !taken.includes(r.user.id) && !suspended.includes(r.user.id))!.user.id;
}

describe("accompagnement", () => {
  it("va de la proposition au travail validé, avec une reprise", async () => {
    const learner = await freeLearner();
    const link = await api.proposeMentorship("u-jean", learner, " Progresser ");
    expect(link).toMatchObject({ status: "pending", goal: "Progresser" });
    await expect(api.createAssignment("u-jean", link.id, work)).rejects.toThrow("pas encore accepté");
    await expect(api.acceptMentorship(learner, link.id, false)).rejects.toThrow("majeur");
    expect((await api.acceptMentorship(learner, link.id, true)).status).toBe("active");
    await expect(api.acceptMentorship(learner, link.id, true)).rejects.toThrow("déjà été traitée");

    const { id } = await api.createAssignment("u-jean", link.id, work);
    await expect(api.submitAssignment(learner, id, "Fait", "http://exemple.org")).rejects.toThrow("https://");
    await expect(api.submitAssignment(learner, id, " ", "")).rejects.toThrow("Décrivez");
    await expect(api.checkAssignment(learner, id, true)).rejects.toThrow("attend un travail");
    await api.submitAssignment(learner, id, "Première version", "https://exemple.org/a");
    await expect(api.submitAssignment(learner, id, "Encore", "")).rejects.toThrow("déjà rendu");
    await expect(api.updateAssignment("u-jean", id, work)).rejects.toThrow("ne se modifie plus");
    expect((await api.listMentees("u-jean")).find((m) => m.id === link.id)?.assignments.toReview).toBe(1);

    await expect(api.reviewAssignment("u-jean", id, "changes_requested", " ")).rejects.toThrow("reprendre");
    await api.reviewAssignment("u-jean", id, "changes_requested", "Précisez");
    await expect(api.deleteAssignment("u-jean", id)).rejects.toThrow("ne se supprime plus");
    await api.submitAssignment(learner, id, "Seconde version", "");
    const done = await api.reviewAssignment("u-jean", id, "approved", "");
    expect(done.status).toBe("done");
    expect(done.submissions.map((s) => s.decision)).toEqual(["changes_requested", "approved"]);
    await expect(api.reviewAssignment("u-jean", id, "approved", "")).rejects.toThrow("Aucun travail");
    const titles = (await api.listNotifications(learner)).map((n) => n.title);
    expect(titles).toEqual(
      expect.arrayContaining([
        "Proposition d'accompagnement",
        "Nouveau devoir",
        "Travail à reprendre",
        "Travail validé",
      ]),
    );
  });

  it("limite l'accès aux deux personnes du lien", async () => {
    await expect(api.getGivenAssignment("u-anne", "as-fizzbuzz")).rejects.toBeInstanceOf(api.NotFoundError);
    await expect(api.getMyAssignment("u-l01", "as-fizzbuzz")).rejects.toBeInstanceOf(api.NotFoundError);
    await expect(api.acceptMentorship("u-l01", "mt-anne", true)).rejects.toBeInstanceOf(api.NotFoundError);
    expect(await api.listGivenAssignments("u-anne", "mt-marie")).toEqual([]);
    // Sophie n'a pas de cours suivi par… Camille, administratrice : ni élève, ni inscrite.
    await expect(api.proposeMentorship("u-sophie", "u-camille", "")).rejects.toBeInstanceOf(
      api.NotFoundError,
    );
  });

  it("à la fin du lien, l'élève garde ses devoirs en lecture et le tuteur perd l'accès", async () => {
    await api.endMentorshipAsLearner("u-marie", "mt-marie");
    await api.endMentorshipAsLearner("u-marie", "mt-marie"); // sans effet
    expect(await api.listGivenAssignments("u-jean", "mt-marie")).toEqual([]);
    await expect(api.getGivenAssignment("u-jean", "as-fizzbuzz")).rejects.toBeInstanceOf(api.NotFoundError);
    expect((await api.getMyAssignment("u-marie", "as-fizzbuzz")).title).toContain("FizzBuzz");
    await expect(api.submitAssignment("u-marie", "as-fizzbuzz", "x", "")).rejects.toThrow("lecture seule");
    await expect(api.proposeMentorship("u-jean", "u-marie", "")).rejects.toThrow("moins de 30 jours");
    await mutate((db) => {
      db.mentorships.find((m) => m.id === "mt-marie")!.endedAt = new Date(
        Date.now() - 31 * DAY,
      ).toISOString();
    });
    expect((await api.proposeMentorship("u-jean", "u-marie", "")).status).toBe("pending");
    await expect(api.proposeMentorship("u-jean", "u-marie", "")).rejects.toThrow("déjà proposé");
  });

  it("retire une proposition sans prévenir, puis prévient à la fin d'un suivi", async () => {
    const count = async () => (await api.listNotifications("u-marie")).length;
    const before = await count();
    await api.endMentorshipAsTutor("u-anne", "mt-anne");
    expect(await count()).toBe(before);
    await api.endMentorshipAsTutor("u-jean", "mt-marie");
    await api.endMentorshipAsTutor("u-jean", "mt-marie");
    expect(await count()).toBe(before + 1);
    const links = await api.listMentorships("u-marie");
    expect(links.map((m) => m.status)).toEqual(["ended", "ended"]);
  });

  it("plafonne à 50 élèves", async () => {
    const learner = await freeLearner();
    await mutate((db) => {
      const model = db.mentorships.find((m) => m.id === "mt-marie")!;
      for (let i = 0; i < 50; i += 1) db.mentorships.push({ ...model, id: `x${i}`, learnerId: `autre-${i}` });
    });
    await expect(api.proposeMentorship("u-jean", learner, "")).rejects.toThrow("maximum");
  });

  it("valide, modifie et supprime un devoir", async () => {
    const create = (extra: object) => api.createAssignment("u-jean", "mt-marie", { ...work, ...extra });
    await expect(create({ title: "ab" })).rejects.toThrow("entre 3 et 120");
    await expect(create({ dueOn: "2020-01-01" })).rejects.toThrow("déjà passée");
    await expect(create({ courseId: "ml-fondamentaux" })).rejects.toThrow("suivi par cet élève");
    await expect(
      create({ courseId: "ml-fondamentaux", lessonId: "python-data-science-m2-l3" }),
    ).rejects.toThrow("Leçon inconnue");
    const made = await create({ lessonId: "python-data-science-m2-l3" });
    expect(made.course?.id).toBe("python-data-science");
    const changed = await api.updateAssignment("u-jean", made.id, {
      title: "Nouveau titre",
      instructions: "Oui",
    });
    expect(changed).toMatchObject({ title: "Nouveau titre", instructions: "Oui", dueOn: undefined });
    await api.deleteAssignment("u-jean", made.id);
    await expect(api.getMyAssignment("u-marie", made.id)).rejects.toBeInstanceOf(api.NotFoundError);
    // L'échéance dépassée d'un devoir à reprendre peut rester en place.
    const late = await api.getGivenAssignment("u-jean", "as-nettoyage");
    expect(late.overdue).toBe(true);
    await expect(api.updateAssignment("u-jean", late.id, late)).resolves.toMatchObject({ dueOn: late.dueOn });
  });

  it("coche et décoche un devoir sans rendu", async () => {
    expect((await api.checkAssignment("u-marie", "as-lecture", true)).status).toBe("done");
    expect((await api.checkAssignment("u-marie", "as-lecture", false)).status).toBe("todo");
    await expect(api.submitAssignment("u-marie", "as-lecture", "x", "")).rejects.toThrow("cochez-le");
    expect(await api.listMyAssignments("u-marie")).toHaveLength(4);
  });

  it("ferme les liens d'un compte qui change de rôle", async () => {
    const [mentee] = (await api.listMentees("u-jean")).filter((m) => m.learner.id !== "u-marie");
    await api.setUserRole(mentee.learner.id, "instructor");
    expect((await api.listMentees("u-jean")).map((m) => m.id)).not.toContain(mentee.id);
    expect((await api.listNotifications("u-jean"))[0].title).toBe("Accompagnement terminé");
  });
});
