import * as api from "./api";
import {
  __setDbForTests,
  query,
  mutate,
  resetDemoData,
  SimulatedNetworkError,
  syncSimulatedErrorsFromUrl,
  peek,
  STORAGE_KEY,
} from "./mockDb";
import { buildSeed } from "./seed";

beforeEach(() => {
  sessionStorage.clear();
  __setDbForTests(buildSeed(new Date()));
});

describe("tableaux de bord et statistiques", () => {
  it("assemble le tableau de bord apprenant", async () => {
    const d = await api.getLearnerDashboard("u-marie");
    expect(d.overview.inProgress).toBe(3);
    expect(d.monthly).toHaveLength(6);
  });

  it("assemble le tableau de bord, les cours et les statistiques du formateur", async () => {
    const d = await api.getInstructorDashboard("u-jean");
    expect(d.courses.every((c) => c.course.status === "published")).toBe(true);
    expect(d.recentComments.every((c) => c.authorId !== "u-jean")).toBe(true);
    const rows = await api.listInstructorCourses("u-jean");
    expect(rows.map((r) => r.course.id)).toEqual(
      expect.arrayContaining(["python-data-science", "deep-learning", "nlp-avance"]),
    );
    const a = await api.getInstructorAnalytics("u-jean", 3);
    expect(a.monthly).toHaveLength(3);
    expect(a.totals.enrollments).toBe(a.monthly.reduce((s, m) => s + m.enrollments, 0));
    expect(a.perCourse.length).toBe(2);
  });

  it("liste les apprenants du formateur avec un statut cohérent", async () => {
    const rows = await api.listInstructorStudents("u-jean");
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      if (r.status === "completed") expect(r.progress).toBe(100);
      expect(["python-data-science", "ml-fondamentaux"]).toContain(r.course.id);
    }
  });

  it("assemble le tableau de bord et les rapports admin", async () => {
    const d = await api.getAdminDashboard();
    expect(d.recentUsers).toHaveLength(5);
    expect(d.latestCourses.every((c) => c.course.status !== "archived")).toBe(true);
    const r = await api.getAdminReports(12);
    expect(r.monthly).toHaveLength(12);
    expect(r.perCourse[0].learners).toBeGreaterThanOrEqual(r.perCourse.at(-1)!.learners);
    const users = await api.listUsers();
    expect(users.find((u) => u.user.id === "u-jean")?.coursesOwned).toBe(4);
  });
});

describe("actions formateur", () => {
  it("duplique un cours en brouillon avec ses leçons", async () => {
    const copy = await api.duplicateCourse("u-jean", "python-data-science");
    expect(copy.status).toBe("draft");
    expect(copy.title).toMatch(/\(copie\)$/);
    const draft = await api.getCourseDraft(copy.id, "u-jean");
    expect(draft.modules.flatMap((m) => m.lessons)).toHaveLength(19);
  });

  it("archive puis restaure un cours", async () => {
    expect((await api.setCourseArchived("u-jean", "deep-learning", true)).status).toBe("archived");
    expect((await api.setCourseArchived("u-jean", "deep-learning", false)).status).toBe("draft");
  });

  it("refuse les actions sur le cours d'un autre formateur", async () => {
    await expect(api.getCourseDraft("ux-ui-moderne", "u-jean")).rejects.toBeInstanceOf(api.NotFoundError);
    await expect(api.duplicateCourse("u-jean", "ux-ui-moderne")).rejects.toBeInstanceOf(api.NotFoundError);
    await expect(api.setCourseArchived("u-jean", "ux-ui-moderne", true)).rejects.toBeInstanceOf(
      api.NotFoundError,
    );
  });

  it("met à jour un cours publié sans changer son statut", async () => {
    const draft = await api.getCourseDraft("python-data-science", "u-jean");
    const saved = await api.saveCourse("u-jean", {
      ...draft,
      status: "draft",
      title: "Python pour la data science (2e édition)",
    });
    expect(saved.status).toBe("published");
    expect(saved.title).toBe("Python pour la data science (2e édition)");
  });

  it("envoie un message à un apprenant sous forme de notification", async () => {
    await expect(api.sendMessageToLearner("u-jean", "u-marie", " ")).rejects.toBeInstanceOf(
      api.ValidationError,
    );
    await api.sendMessageToLearner("u-jean", "u-marie", "Bravo pour votre progression !");
    const n = await api.listNotifications("u-marie");
    expect(n[0].title).toBe("Message de Jean Martin");
  });

  it("dépublie un cours avec un motif envoyé au formateur", async () => {
    await expect(api.moderateCourse("ux-ui-moderne", "unpublish")).rejects.toThrow(/motif/);
    const c = await api.moderateCourse("ux-ui-moderne", "unpublish", "Contenu à mettre à jour.");
    expect(c.status).toBe("draft");
    expect(c.reviewNote).toBe("Contenu à mettre à jour.");
  });

  it("revue facultative d'un cours publié, validée par l'admin", async () => {
    const instructorId = (await api.getCourseDetail("python-data-science", "u-marie")).course.instructorId;
    const c = await api.requestCourseReview(instructorId, "python-data-science");
    expect(c.revisionRequestedAt).toBeDefined();
    await expect(api.requestCourseReview(instructorId, "python-data-science")).rejects.toThrow();
    const queue = await api.listModerationCourses();
    const python = queue.findIndex((i) => i.course.id === "python-data-science");
    expect(queue.slice(0, python).every((i) => i.course.status === "review")).toBe(true);
    const approved = await api.moderateCourse("python-data-science", "approve_revision");
    expect(approved.status).toBe("published");
    expect(approved.revisionRequestedAt).toBeUndefined();
  });
});

describe("modération des avis et journal d'audit", () => {
  it("masque un avis avec motif, le retire de la fiche puis le réaffiche", async () => {
    const [first] = await api.listAdminReviews("visible");
    await expect(api.setReviewHidden(first.id, true)).rejects.toThrow(/motif/);
    await api.setReviewHidden(first.id, true, "Hors sujet.");
    expect((await api.listAdminReviews("hidden")).map((r) => r.id)).toEqual([first.id]);
    const summary = await api.listReviews(first.course.id, "u-camille");
    expect(summary.items.some((r) => r.id === first.id)).toBe(false);
    await api.setReviewHidden(first.id, false);
    expect(await api.listAdminReviews("hidden")).toEqual([]);

    const log = await api.listAuditLog();
    expect(log.slice(0, 2).map((e) => e.action)).toEqual(["review.show", "review.hide"]);
    expect(log[1].details.reason).toBe("Hors sujet.");
    expect(log[1].targetLabel).toContain(first.course.title);
    expect((await api.listAuditLog({ targetType: "user" })).every((e) => e.targetType === "user")).toBe(true);
  });
});

describe("notifications, préférences, certificats", () => {
  it("marque les notifications comme lues", async () => {
    const before = await api.listNotifications("u-marie");
    await api.markNotificationRead(before.find((n) => !n.read)!.id);
    expect((await api.listNotifications("u-marie")).filter((n) => !n.read)).toHaveLength(
      before.filter((n) => !n.read).length - 1,
    );
    await api.markAllNotificationsRead("u-marie");
    expect((await api.listNotifications("u-marie")).every((n) => n.read)).toBe(true);
  });

  it("enregistre les préférences", async () => {
    const u = await api.updatePreferences("u-marie", {
      courseUpdates: false,
      learningReminders: true,
      promotions: true,
      newsletter: false,
      mentoring: true,
    });
    expect(u.preferences.promotions).toBe(true);
  });

  it("lit un certificat et refuse un identifiant inconnu", async () => {
    const [first] = await api.listCertificates("u-marie");
    const view = await api.getCertificate(first.certificate.id);
    expect(view.learner.firstName).toBe("Marie");
    await expect(api.getCertificate("inconnu")).rejects.toBeInstanceOf(api.NotFoundError);
  });

  it("mémorise la dernière leçon ouverte", async () => {
    await api.setLastLesson("u-marie", "python-data-science", "python-data-science-m1-l2");
    const mine = await api.listMyCourses("u-marie");
    expect(mine[0].enrollment.lastLessonId).toBe("python-data-science-m1-l2");
    expect(await api.setLastLesson("u-marie", "aws-architecte", "x")).toBeNull();
  });

  it("change le rôle d'un utilisateur non protégé", async () => {
    const u = await api.setUserRole("u-l01", "instructor");
    expect(u.role).toBe("instructor");
    await expect(api.setUserRole("u-marie", "admin")).rejects.toBeInstanceOf(api.ValidationError);
    expect((await api.setUserStatus("u-l01", "suspended")).status).toBe("suspended");
  });
});

describe("base simulée", () => {
  it("persiste dans le localStorage et se réinitialise", async () => {
    await mutate((db) => db.users.push({ ...db.users[0], id: "u-extra" }));
    expect(localStorage.getItem(STORAGE_KEY)).toContain("u-extra");
    resetDemoData();
    expect(await peek((db) => db.users.some((u) => u.id === "u-extra"))).toBe(false);
  });

  it("isole les lectures de la base (copie défensive)", async () => {
    const users = await query((db) => db.users);
    users[0].firstName = "Pirate";
    expect(await peek((db) => db.users[0].firstName)).not.toBe("Pirate");
  });

  it("simule des erreurs réseau à la demande", async () => {
    syncSimulatedErrorsFromUrl("?simulateErrors=1");
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.1);
    await expect(query((db) => db.users.length)).rejects.toBeInstanceOf(SimulatedNetworkError);
    syncSimulatedErrorsFromUrl("?simulateErrors=0");
    await expect(query((db) => db.users.length)).resolves.toBeGreaterThan(0);
    syncSimulatedErrorsFromUrl("?autre=1");
    spy.mockRestore();
  });

  it("repart du jeu initial si le stockage est corrompu", async () => {
    __setDbForTests(null);
    localStorage.setItem(STORAGE_KEY, "{pas du json");
    expect(await peek((db) => db.courses.length)).toBe(10);
  });
});
