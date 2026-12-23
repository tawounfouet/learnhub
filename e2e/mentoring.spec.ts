import type { Page } from "@playwright/test";
import { asRole, expect, test, type Role } from "./fixtures";

/** Change de rôle sans réinitialiser les données de la démo. */
async function switchTo(page: Page, role: Role, path: string) {
  await page.evaluate((r) => localStorage.setItem("learnhub-demo:role", r), role);
  await page.goto(path);
}

test("accompagnement : devoir confié, rendu, repris puis validé @mobile", async ({ page, consoleErrors }) => {
  await asRole(page, "instructor");
  await page.goto("/studio/mentoring");
  await page.getByRole("link", { name: "Marie Dupont" }).click();
  await page.getByRole("button", { name: "Nouveau devoir" }).click();
  await page.getByLabel("Titre").fill("Écrire une boucle");
  await page.getByLabel("Consignes (facultatif)").fill("Afficher les nombres de 1 à 10.");
  await page.getByLabel("Cours lié (facultatif)").click();
  await page.getByRole("option", { name: "Python pour la data science" }).click();
  await page.getByRole("button", { name: "Envoyer le devoir" }).click();
  await expect(page.getByRole("link", { name: "Écrire une boucle" })).toBeVisible();

  await switchTo(page, "learner", "/mentoring");
  await page.getByRole("link", { name: "Écrire une boucle" }).click();
  await page.getByRole("textbox", { name: "Votre travail" }).fill("for i in range(10): print(i)");
  await page.getByLabel("Lien (facultatif)").fill("http://exemple.org");
  await expect(page.getByText("L'adresse doit commencer par https://.")).toBeVisible();
  await page.getByLabel("Lien (facultatif)").fill("https://exemple.org/boucle");
  await page.getByRole("button", { name: "Rendre", exact: true }).click();
  await expect(page.getByText(/Travail rendu\. Vous recevrez/)).toBeVisible();

  await switchTo(page, "instructor", "/studio/mentoring/mt-marie");
  await page
    .getByRole("region", { name: "À corriger" })
    .getByRole("link", { name: "Écrire une boucle" })
    .click();
  await page.getByRole("button", { name: "Demander une reprise" }).click();
  await expect(page.getByText("Expliquez ce qu'il faut reprendre.")).toBeVisible();
  await page.getByLabel("Retour à Marie").fill("La boucle s'arrête à 9.");
  await page.getByRole("button", { name: "Demander une reprise" }).click();
  await expect(page.getByText("Reprise demandée").first()).toBeVisible();

  await switchTo(page, "learner", "/mentoring");
  await page.getByRole("link", { name: "Écrire une boucle" }).click();
  await expect(page.getByText("La boucle s'arrête à 9.")).toBeVisible();
  await page.getByRole("textbox", { name: "Votre travail" }).fill("for i in range(1, 11): print(i)");
  await page.getByRole("button", { name: "Rendre", exact: true }).click();
  await expect(page.getByText(/Travail rendu\. Vous recevrez/)).toBeVisible();

  await switchTo(page, "instructor", "/studio/mentoring/mt-marie");
  await page.getByRole("link", { name: "Écrire une boucle" }).click();
  await page.getByRole("button", { name: "Valider le travail" }).click();
  await expect(page.getByText("Terminé", { exact: true })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test("accompagnement : l'élève accepte en se déclarant majeur, puis met fin", async ({ page }) => {
  await asRole(page, "learner");
  await page.goto("/mentoring");
  await page.getByRole("button", { name: "Accepter" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Accepter" })).toBeDisabled();
  await dialog.getByLabel("J'ai 18 ans ou plus").check();
  await dialog.getByRole("button", { name: "Accepter" }).click();
  await expect(page.getByText("Accompagnement accepté")).toBeVisible();
  await page.getByRole("button", { name: "Mettre fin à l'accompagnement avec Jean Martin" }).click();
  await page.getByRole("button", { name: "Mettre fin", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Accompagnements terminés" })).toBeVisible();
  await page.getByRole("link", { name: "FizzBuzz, version fonction" }).click();
  await expect(page.getByText("le devoir est en lecture seule")).toBeVisible();
});

test("accompagnement : proposition depuis la liste des apprenants, puis retirée", async ({ page }) => {
  await asRole(page, "instructor");
  await page.goto("/studio/mentoring");
  await expect(page.getByRole("link", { name: "Marie Dupont" })).toBeVisible();
  const known = await page.getByRole("listitem").allInnerTexts();
  await page.goto("/studio/students");
  const buttons = page.getByRole("button", { name: /^Actions pour/ });
  await expect(buttons.first()).toBeVisible();
  const names = await buttons.evaluateAll((all) =>
    all.map((b) => (b.getAttribute("aria-label") ?? "").replace("Actions pour ", "")),
  );
  const name = names.find((n) => !known.some((text) => text.includes(n)))!;
  await page
    .getByRole("button", { name: `Actions pour ${name}`, exact: true })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "Proposer un accompagnement" }).click();
  await expect(page.getByRole("combobox", { name: "Apprenant" })).toContainText(name);
  await page.getByRole("button", { name: "Envoyer la proposition" }).click();
  await page.getByRole("button", { name: `Retirer la proposition faite à ${name}` }).click();
  await page.getByRole("button", { name: "Retirer", exact: true }).click();
  await expect(page.getByText("Proposition retirée")).toBeVisible();
});
