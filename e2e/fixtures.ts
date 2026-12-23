import type { Page } from "@playwright/test";
import { test as base, expect } from "./csp-guard";

export type Role = "learner" | "instructor" | "admin";

/** Prépare une session de démo propre pour un rôle (jeu de données neuf à chaque test). */
export async function asRole(page: Page, role: Role) {
  await page.addInitScript((r) => {
    if (!sessionStorage.getItem("e2e-init")) {
      localStorage.clear();
      localStorage.setItem("learnhub-demo:role", r);
      localStorage.setItem("learnhub-demo:banner-dismissed", "true");
      sessionStorage.setItem("e2e-init", "1");
    }
  }, role);
}

/** Collecte les erreurs et avertissements de la console pendant le test. */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") errors.push(`${msg.type()}: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    await use(errors);
  },
});

export { expect };

export const ROUTES: { role: Role; path: string; h1: RegExp }[] = [
  { role: "learner", path: "/", h1: /Bonjour, Marie/ },
  { role: "learner", path: "/my-courses", h1: /Mes cours/ },
  { role: "learner", path: "/catalog", h1: /Catalogue/ },
  { role: "learner", path: "/certificates", h1: /Mes certificats/ },
  { role: "learner", path: "/courses/python-data-science", h1: /Python pour la data science/ },
  {
    role: "learner",
    path: "/courses/python-data-science/learn/python-data-science-m1-l1",
    h1: /Bienvenue dans le cours/,
  },
  {
    role: "learner",
    path: "/courses/python-data-science/learn/python-data-science-m1-l4",
    h1: /Variables et types/,
  },
  { role: "learner", path: "/courses/python-data-science/learn/python-data-science-m1-l5", h1: /Quiz/ },
  { role: "learner", path: "/courses/python-data-science/learn/python-data-science-m2-l3", h1: /FizzBuzz/ },
  { role: "learner", path: "/mentoring", h1: /Mon accompagnement/ },
  { role: "learner", path: "/mentoring/agenda", h1: /Mon agenda/ },
  { role: "learner", path: "/mentoring/messages/mt-marie", h1: /Mes messages/ },
  { role: "learner", path: "/mentoring/as-nettoyage", h1: /Nettoyer un fichier de ventes/ },
  { role: "learner", path: "/profile", h1: /Mon profil/ },
  { role: "learner", path: "/settings", h1: /Paramètres/ },
  { role: "learner", path: "/help", h1: /Centre d'aide/ },
  { role: "learner", path: "/page-inexistante", h1: /Page introuvable/ },
  { role: "learner", path: "/studio", h1: /Accès réservé/ },
  { role: "instructor", path: "/studio", h1: /Bonjour, Jean/ },
  { role: "instructor", path: "/studio/courses", h1: /Mes cours/ },
  { role: "instructor", path: "/studio/courses/new", h1: /Créer un cours/ },
  { role: "instructor", path: "/studio/lessons", h1: /Leçons/ },
  { role: "instructor", path: "/studio/lessons/deep-learning-m1-l1", h1: /Modifier la leçon/ },
  { role: "instructor", path: "/studio/lessons/deep-learning-m1-l1/preview", h1: /.+/ },
  { role: "instructor", path: "/studio/courses/nlp-avance/edit", h1: /Modifier le cours/ },
  { role: "instructor", path: "/studio/students", h1: /Apprenants/ },
  { role: "instructor", path: "/studio/mentoring", h1: /Accompagnement/ },
  { role: "instructor", path: "/studio/mentoring/agenda", h1: /Agenda/ },
  { role: "instructor", path: "/studio/mentoring/messages", h1: /Messages/ },
  { role: "instructor", path: "/studio/mentoring/messages/mt-marie", h1: /Messages/ },
  { role: "instructor", path: "/studio/mentoring/mt-marie", h1: /Marie Dupont/ },
  {
    role: "instructor",
    path: "/studio/mentoring/mt-marie/assignments/as-nettoyage",
    h1: /Nettoyer un fichier de ventes/,
  },
  { role: "instructor", path: "/studio/analytics", h1: /Statistiques/ },
  { role: "admin", path: "/studio", h1: /Administration/ },
  { role: "admin", path: "/studio/courses", h1: /Tous les cours/ },
  { role: "admin", path: "/studio/lessons", h1: /Leçons/ },
  { role: "admin", path: "/studio/users", h1: /Utilisateurs/ },
  { role: "admin", path: "/studio/moderation", h1: /Modération/ },
  { role: "admin", path: "/studio/reports", h1: /Rapports/ },
  { role: "admin", path: "/studio/reviews", h1: /Modération des avis/ },
  { role: "admin", path: "/studio/message-reports", h1: /Messages signalés/ },
  { role: "admin", path: "/studio/payments", h1: /Paiements/ },
  { role: "admin", path: "/studio/audit", h1: /Journal d'audit/ },
];
