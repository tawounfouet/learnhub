import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { asRole, expect, test, type Role } from "./fixtures";

/** Change de rôle sans réinitialiser les données de la démo. */
async function switchTo(page: Page, role: Role, path: string) {
  await page.evaluate((r) => localStorage.setItem("learnhub-demo:role", r), role);
  await page.goto(path);
}

/** Valeur d'un champ `datetime-local`, `days` jours plus tard à 10 h. */
function slot(days: number): string {
  const d = new Date(Date.now() + days * 24 * 3600 * 1000);
  return `${d.toISOString().slice(0, 10)}T10:00`;
}

test("agenda : rendez-vous proposé par l'élève, confirmé puis annulé @mobile", async ({
  page,
  consoleErrors,
}) => {
  await asRole(page, "learner");
  await page.goto("/mentoring");
  await page.getByRole("link", { name: /^Agenda/ }).click();
  await page.getByRole("button", { name: "Proposer un rendez-vous" }).click();
  const dialog = page.getByRole("dialog");
  const send = dialog.getByRole("button", { name: "Envoyer la proposition" });
  await dialog.getByLabel("Objet").fill("Parler de la suite");
  await expect(send).toBeDisabled();
  await dialog.getByLabel("Date et heure").fill(slot(9));
  await dialog.getByLabel("Lien de visio (facultatif)").fill("http://exemple.org");
  await expect(dialog.getByText("L'adresse doit commencer par https://.")).toBeVisible();
  await dialog.getByLabel("Lien de visio (facultatif)").fill("");
  const results = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(results.violations).toEqual([]);
  await send.click();
  const mine = page.getByRole("listitem").filter({ hasText: "Parler de la suite" });
  await expect(mine.getByText("En attente de réponse")).toBeVisible();

  await switchTo(page, "instructor", "/studio/mentoring/agenda");
  await page.getByRole("button", { name: "Confirmer « Parler de la suite »" }).click();
  await expect(page.getByText("Rendez-vous confirmé")).toBeVisible();
  await page.getByRole("button", { name: "Actions pour « Parler de la suite »" }).click();
  await page.getByRole("menuitem", { name: "Ajouter un lien de visio" }).click();
  await page.getByLabel("Lien de visio (facultatif)").fill("https://visio.example.org/suite");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByRole("link", { name: /Rejoindre « Parler de la suite »/ })).toHaveAttribute(
    "href",
    "https://visio.example.org/suite",
  );

  await switchTo(page, "learner", "/mentoring/agenda");
  await page.getByRole("button", { name: "Actions pour « Parler de la suite »" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Ajouter à mon agenda (.ics)" }).click();
  expect((await download).suggestedFilename()).toBe("rendez-vous.ics");
  await page.getByRole("button", { name: "Actions pour « Parler de la suite »" }).click();
  await page.getByRole("menuitem", { name: "Annuler le rendez-vous" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Annuler le rendez-vous" }).click();
  await expect(page.getByText("Rendez-vous annulé")).toBeVisible();
  await page.getByText(/^Passés, déclinés ou annulés/).click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Parler de la suite" }).getByText("Annulé"),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test("agenda : un jour du calendrier filtre la liste", async ({ page }) => {
  await asRole(page, "instructor");
  await page.goto("/studio/mentoring/agenda");
  const all = page.getByRole("heading", { level: 2 });
  await expect(page.getByText("Point sur le nettoyage de données", { exact: true })).toBeVisible();
  // Les échéances des devoirs arrivent après les rendez-vous : les attendre avant de compter les jours.
  await expect(page.getByText("FizzBuzz, version fonction")).toBeVisible();
  const before = await all.count();
  // Le rendez-vous de démonstration est dans deux jours, parfois le mois suivant.
  const target = new Date(Date.now() + 2 * 24 * 3600 * 1000);
  if (target.getMonth() !== new Date().getMonth())
    await page.getByRole("button", { name: "Mois suivant" }).click();
  const label = new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/Paris",
  }).format(target);
  const day = page.getByRole("button", { name: new RegExp(`^${label}`) });
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Point sur le nettoyage de données", { exact: true })).toBeVisible();
  await expect(page.getByText("Relire mon graphique ensemble")).toBeHidden();
  await page.getByRole("button", { name: "Voir tout l'agenda" }).click();
  await expect(all).toHaveCount(before);
});

test("agenda : rendez-vous proposé depuis la fiche d'un élève, puis retiré", async ({ page }) => {
  await asRole(page, "instructor");
  await page.goto("/studio/mentoring/mt-marie");
  await page.getByRole("button", { name: "Proposer un rendez-vous" }).click();
  await page.getByLabel("Objet").fill("Bilan du mois");
  await page.getByLabel("Date et heure").fill(slot(12));
  await page.getByRole("button", { name: "Envoyer la proposition" }).click();
  await page
    .getByRole("region", { name: "Prochains rendez-vous" })
    .getByRole("button", { name: "Actions pour « Bilan du mois »" })
    .click();
  await page.getByRole("menuitem", { name: "Retirer la proposition" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Retirer la proposition" }).click();
  await expect(page.getByRole("button", { name: "Actions pour « Bilan du mois »" })).toBeHidden();
});
