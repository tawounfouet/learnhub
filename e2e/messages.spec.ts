import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { asRole, expect, test, type Role } from "./fixtures";

/** Change de rôle sans réinitialiser les données de la démo. */
async function switchTo(page: Page, role: Role, path: string) {
  await page.evaluate((r) => localStorage.setItem("learnhub-demo:role", r), role);
  await page.goto(path);
}

/** Accessibilité d'une fenêtre, une fois son ouverture animée terminée (le fondu fausse les contrastes). */
async function dialogViolations(page: Page) {
  await page
    .getByRole("dialog")
    .evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  return (await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations;
}

test("messages : échange, lecture et suppression @mobile", async ({ page, consoleErrors }) => {
  await asRole(page, "learner");
  await page.goto("/mentoring");
  await page.getByRole("link", { name: "Messages 1 non lu" }).click();
  await page.getByRole("link", { name: /Jean Martin/ }).click();
  const log = page.getByRole("log", { name: "Messages avec Jean Martin" });
  await expect(log.getByText("Bonne piste. On en parle à notre rendez-vous ?")).toBeInViewport();
  // Ouvrir la conversation la marque comme lue.
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toBeVisible();
  const send = page.getByRole("button", { name: "Envoyer" });
  await expect(send).toBeDisabled();
  await page.getByLabel("Votre message à Jean Martin").fill("Avec plaisir,\nà jeudi !");
  await page.keyboard.press("Control+Enter");
  await expect(log.getByText("Avec plaisir,")).toBeInViewport();
  await expect(page.getByLabel("Votre message à Jean Martin")).toHaveValue("");

  await switchTo(page, "instructor", "/studio/mentoring/mt-marie");
  await page.getByRole("link", { name: "Écrire un message" }).click();
  await expect(log.or(page.getByRole("log")).getByText("Avec plaisir,")).toBeVisible();

  await switchTo(page, "learner", "/mentoring/messages/mt-marie");
  await page
    .getByRole("button", { name: /^Actions pour votre message/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Supprimer" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Supprimer" }).click();
  await expect(log.getByText("Message supprimé")).toBeVisible();
  await expect(log.getByText("Avec plaisir,")).toBeHidden();
  expect(consoleErrors).toEqual([]);
});

test("messages : un message signalé est lu puis retiré par un administrateur @mobile", async ({ page }) => {
  await asRole(page, "learner");
  await page.goto("/mentoring/messages/mt-marie");
  await page
    .getByRole("button", { name: /^Actions pour le message/ })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "Signaler" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motif").fill("Pour essayer");
  expect(await dialogViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Signaler", exact: true }).click();
  await expect(page.getByRole("log").getByText(/Signalé/)).toBeVisible();

  await switchTo(page, "admin", "/studio/message-reports");
  await expect(page.getByText("Motif : Pour essayer")).toBeVisible();
  await expect(page.getByText(/Bonne piste/)).toHaveCount(0);
  await page.getByRole("button", { name: "Lire le message de Jean Martin" }).click();
  await expect(dialog.getByText(/Bonne piste/)).toBeVisible();
  expect(await dialogViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Retirer le message" }).click();
  await expect(page.getByText("Motif : Pour essayer")).toBeHidden();
  await page.getByRole("tab", { name: "Traités" }).click();
  await expect(page.getByText("Motif : Pour essayer")).toBeVisible();
  await page.goto("/studio/audit");
  await expect(page.getByText("Message signalé lu").first()).toBeVisible();

  await switchTo(page, "learner", "/mentoring/messages/mt-marie");
  await expect(page.getByText("Message retiré par la modération")).toBeVisible();
});
