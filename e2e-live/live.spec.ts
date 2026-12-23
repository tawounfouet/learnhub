import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "../e2e/csp-guard";

// Parcours réels contre l'API (voir playwright.live.config.ts).

const MAILPIT = process.env.MAILPIT_URL ?? "http://localhost:8025";
const SEED_PASSWORD = process.env.LH_SEED_PASSWORD ?? "";
const PASSWORD = "Une phrase de passe pour les tests";
const mfaSecrets = new Map<string, string>();
// Dernier pas TOTP présenté par compte : l'API refuse le rejeu d'un code déjà consommé.
const mfaLastStep = new Map<string, number>();

function totp(secret: string, step: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const key = Buffer.from(
    Array.from({ length: Math.floor(bits.length / 8) }, (_, index) =>
      Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2),
    ),
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return value.toString().padStart(6, "0");
}

async function lastLinkSentTo(email: string, path: "/verify-email" | "/reset-password"): Promise<string> {
  // Mailpit : lien le plus récent vers `path` reçu à cette adresse. Les e-mails partent de la file
  // (outbox) après la réponse : le lien attendu peut arriver après un autre (vérification d'adresse).
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const search = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    for (const { ID } of messages) {
      const message = (await (await fetch(`${MAILPIT}/api/v1/message/${ID}`)).json()) as { Text: string };
      const link = message.Text.match(/https?:\/\/\S+token=[\w-]+/)?.[0];
      if (link && new URL(link).pathname === path) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Aucun lien ${path} reçu pour ${email}`);
}

/** Code jamais présenté pour ce compte (le pas suivant est toléré), sinon attente du pas suivant. */
async function freshTotp(email: string, secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 30_000);
  const last = mfaLastStep.get(email) ?? -1;
  const step = [now, now + 1].find((candidate) => candidate > last);
  if (step === undefined) {
    const wait = 30_000 - (Date.now() % 30_000) + 100;
    // L'attente ne doit pas consommer le budget du test (30 s) : on l'ajoute au délai.
    test.info().setTimeout(test.info().timeout + wait);
    await new Promise((resolve) => setTimeout(resolve, wait));
    return freshTotp(email, secret);
  }
  mfaLastStep.set(email, step);
  return totp(secret, step);
}

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  if (new URL(page.url()).pathname === "/mfa") {
    const begin = page.getByRole("button", { name: "Commencer la configuration" });
    const verify = page.getByLabel("Code MFA ou de secours");
    await expect(begin.or(verify)).toBeVisible();
    if (await begin.isVisible()) {
      await begin.click();
      const secret = (await page.locator("code").first().textContent())?.trim();
      expect(secret).toBeTruthy();
      mfaSecrets.set(email, secret!);
      mfaLastStep.delete(email);
      await page.getByLabel("Code à 6 chiffres").fill(await freshTotp(email, secret!));
      await page.getByRole("button", { name: "Valider" }).click();
      await expect(page.getByRole("heading", { name: "Codes de secours" })).toBeVisible();
      await page.getByRole("button", { name: "J'ai sauvegardé mes codes" }).click();
    } else {
      const secret = mfaSecrets.get(email);
      expect(secret, `Secret MFA manquant pour ${email}`).toBeTruthy();
      await verify.fill(await freshTotp(email, secret!));
      await page.getByRole("button", { name: "Valider" }).click();
    }
    await page.waitForURL((url) => url.pathname !== "/mfa");
  }
}

/** Liste des cours du Studio : recherche par titre, puis attente de la liste filtrée. */
async function searchCourses(page: Page, text: string) {
  await page.getByLabel("Rechercher un cours").fill(text);
  const listed = page.waitForResponse((r) => r.url().includes("/api/v1/studio/courses?") && r.ok());
  await page.getByRole("search").getByRole("button", { name: "Rechercher", exact: true }).click();
  await listed;
}

test("visiteur non connecté : redirigé vers la connexion, puis ramené à la page demandée", async ({
  page,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await page.goto("/courses/python-data-science");
  await expect(page).toHaveURL(/\/login\?next=%2Fcourses%2Fpython-data-science/);
  await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();

  await page.getByLabel("Adresse e-mail").fill("marie.dupont@example.com");
  await page.getByLabel("Mot de passe", { exact: true }).fill("pas le bon mot de passe");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("alert")).toContainText("E-mail ou mot de passe incorrect");

  await page.getByLabel("Mot de passe", { exact: true }).fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(/\/courses\/python-data-science$/);
  await expect(page.getByRole("heading", { name: "Python pour la data science", level: 1 })).toBeVisible();
});

test("visiteur : leçon gratuite sans compte, les autres demandent une connexion", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const detail = (await (await page.request.get("/api/v1/courses/cybersecurite-intro")).json()) as {
    modules: { lessons: { id: string; access: string }[] }[];
  };
  const lessons = detail.modules.flatMap((m) => m.lessons);
  const open = lessons.find((l) => l.access === "public");
  const locked = lessons.find((l) => l.access !== "public");
  expect(open && locked).toBeTruthy();

  // Leçon publique : contenu et invitation à créer un compte.
  await page.goto(`/courses/cybersecurite-intro/learn/${open!.id}`);
  await expect(
    page.getByRole("heading", { name: "Pourquoi la cybersécurité nous concerne tous" }),
  ).toBeVisible();
  await expect(page.getByText("Leçon gratuite en accès libre")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Description" })).toBeVisible(); // leçon complète chargée
  await expect(page.getByRole("tab", { name: "Discussion" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Marquer comme terminée" })).toHaveCount(0);
  // Vidéos de démonstration réservées aux inscrits : la leçon reste lisible, la vidéo l'explique.
  await expect(page.getByText(/Connectez-vous pour voir cette vidéo/)).toBeVisible();
  await expect(page.getByText("Pourquoi la cybersécurité nous concerne tous").first()).toBeVisible();

  // Leçon réservée aux inscrits : connexion, puis retour à la leçon.
  await page.goto(`/courses/cybersecurite-intro/learn/${locked!.id}`);
  await expect(page).toHaveURL(/\/login\?next=/);

  // « Se connecter » depuis la leçon publique ramène à celle-ci.
  await page.goto(`/courses/cybersecurite-intro/learn/${open!.id}`);
  await page.getByRole("link", { name: "Se connecter" }).click();
  await page.getByLabel("Adresse e-mail").fill("marie.dupont@example.com");
  await page.getByLabel("Mot de passe", { exact: true }).fill(SEED_PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(new RegExp(`/courses/cybersecurite-intro/learn/${open!.id}$`));
  await expect(page.getByText("Leçon gratuite en accès libre")).toHaveCount(0);
});

test("catalogue réel : liste, recherche et fiche d'un cours", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await expect(page).toHaveURL(/\/catalog$/);

  // Les cours publiés seulement : 8 dans les données de démonstration (le brouillon et le cours en revue
  // sont exclus), davantage si d'autres tests en ont publié sur la même base.
  const published = (await (await page.request.get("/api/v1/courses?limit=50")).json()) as {
    items: unknown[];
  };
  expect(published.items.length).toBeGreaterThanOrEqual(8);
  // Le catalogue charge 20 cours à la fois.
  const shown = Math.min(published.items.length, 20);
  await expect(page.getByText(new RegExp(`^${shown}\\s+cours affichés$`))).toBeVisible();
  await expect(page.getByText("Deep learning")).toHaveCount(0);

  await page.getByRole("searchbox", { name: "Rechercher dans le catalogue" }).fill("pandas");
  await expect(page.getByText(/^1\s+cours affiché$/)).toBeVisible();
  await page
    .getByRole("link", { name: /Python pour la data science/ })
    .first()
    .click();

  await expect(page.getByRole("heading", { name: "Python pour la data science", level: 1 })).toBeVisible();
  await expect(page.getByText("Jean Martin").first()).toBeVisible();
});

test("tableaux de bord : formateur et admin voient leurs chiffres réels", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  for (const path of ["/studio", "/studio/analytics"]) {
    const loaded = page.waitForResponse((r) => r.url().includes("/api/v1/instructor/") && r.ok());
    await page.goto(path);
    await loaded;
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Bientôt disponible")).toHaveCount(0);
  }
  await expect(page.getByRole("rowheader", { name: "Python pour la data science" })).toBeVisible();

  await page.context().clearCookies();
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  for (const path of ["/studio", "/studio/reports"]) {
    const loaded = page.waitForResponse((r) => r.url().includes("/api/v1/admin/") && r.ok());
    await page.goto(path);
    await loaded;
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Bientôt disponible")).toHaveCount(0);
  }
  await expect(page.getByText("Python pour la data science").first()).toBeVisible();
});

test("apprenant : inscription gratuite, leçon, quiz corrigé par le serveur, mes cours", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/javascript-moderne");
  await expect(page.getByRole("heading", { name: /^JavaScript moderne/, level: 1 })).toBeVisible();

  // Inscription (déjà faite si la base a servi à un passage précédent).
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  await expect(
    enrollButton.or(page.getByRole("link", { name: /Commencer le cours|Reprendre le cours/ })),
  ).toBeVisible();
  if (await enrollButton.isVisible()) {
    await enrollButton.click();
    await expect(page.getByText("Inscription confirmée")).toBeVisible();
  }
  await page.getByRole("link", { name: /Commencer le cours|Reprendre le cours/ }).click();
  await expect(page).toHaveURL(/\/learn\//);

  // Contenu chargé depuis GET /courses/{id}/lessons/{lessonId}, vidéo depuis POST …/playback.
  await expect(page.getByText("Chargement de la leçon…")).toHaveCount(0);
  await expect(page.getByText("Mode aperçu")).toHaveCount(0);
  await expect(page.locator("video source")).toHaveAttribute("src", /lecon-demo\.mp4$/);

  // Premier quiz du cours, par le sommaire (libellé « Quiz · durée »).
  const submit = page.getByRole("button", { name: "Valider mes réponses" });
  await page
    .getByRole("complementary", { name: "Sommaire" })
    .getByRole("link", { name: /Quiz · / })
    .first()
    .click();
  await expect(submit).toBeVisible();

  // Le navigateur ne connaît pas les réponses : la correction vient du serveur.
  const groups = page.getByRole("radiogroup");
  for (let i = 0; i < (await groups.count()); i += 1) {
    await groups.nth(i).getByRole("radio").first().check();
  }
  await submit.click();
  await expect(page.getByText(/^Score\s*:\s*\d+/)).toBeVisible();
  await expect(page.getByLabel("Bonne réponse").first()).toBeVisible();

  await page.goto("/my-courses");
  await expect(page.getByText("JavaScript moderne").first()).toBeVisible();
});

test("progression : leçon terminée, enregistrée par le serveur, puis décochée", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/cybersecurite-intro");
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  const startLink = page.getByRole("link", { name: /Commencer le cours|Reprendre le cours|Revoir le cours/ });
  await expect(enrollButton.or(startLink)).toBeVisible();
  if (await enrollButton.isVisible()) await enrollButton.click();
  await expect(startLink).toBeVisible();

  // Toujours la même leçon (vidéo, première du cours), quel que soit l'état laissé par un passage précédent.
  await page.getByRole("link", { name: /^Pourquoi la cybersécurité nous concerne tous/ }).click();
  await expect(
    page.getByRole("heading", { name: "Pourquoi la cybersécurité nous concerne tous" }),
  ).toBeVisible();
  const lessonUrl = page.url();
  const done = page.getByRole("button", { name: "Terminée", exact: true });
  const markDone = page.getByRole("button", { name: "Marquer comme terminée" });
  await expect(done.or(markDone)).toBeVisible();
  const saved = () =>
    page.waitForResponse((r) => r.url().endsWith("/completion") && r.request().method() === "PUT" && r.ok());
  if (await done.isVisible()) {
    const unchecked = saved();
    await done.click();
    await unchecked;
    await expect(markDone).toBeEnabled();
  }
  const counter = page.getByText(/^\d+\/9 leçons$/);
  const before = Number((await counter.textContent())?.split("/")[0]);

  // Valider passe à la leçon suivante.
  const checked = saved();
  await markDone.click();
  await checked;
  await expect(page.getByText("Leçon terminée")).toBeVisible();
  await expect(page).not.toHaveURL(lessonUrl);

  // Enregistrée côté serveur : visible après rechargement de la leçon.
  await page.goto(lessonUrl);
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(`${before + 1}/9 leçons`, { exact: true })).toBeVisible();

  const unchecked = saved();
  await done.click();
  await unchecked;
  await expect(markDone).toBeVisible();
  await expect(page.getByText(`${before}/9 leçons`, { exact: true })).toBeVisible();
});

test("certificat : émis à la fin du cours, PDF téléchargeable, vérifiable sans compte", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);

  // Terminer le cours par l'API (12 leçons) : l'interface de chaque leçon est couverte ailleurs.
  const me = (await (await page.request.get("/api/v1/me")).json()) as { csrfToken: string };
  const headers = { "X-CSRF-Token": me.csrfToken };
  const detail = (await (await page.request.get("/api/v1/courses/ux-ui-moderne")).json()) as {
    course: { id: string };
    lessonIds: string[];
  };
  await page.request.post(`/api/v1/courses/${detail.course.id}/enrollments`, { headers });
  for (const lessonId of detail.lessonIds) {
    const response = await page.request.put(
      `/api/v1/me/courses/${detail.course.id}/lessons/${lessonId}/completion`,
      {
        headers,
        data: { completed: true },
      },
    );
    expect(response.ok()).toBe(true);
  }

  await page.goto("/certificates");
  await page
    .getByRole("link", { name: /Design UX\/UI moderne/ })
    .first()
    .click();
  await expect(page.getByRole("article", { name: "Certificat de réussite" })).toContainText("Marie Dupont");
  // Suffixe aléatoire ; une base locale réutilisée peut garder un certificat émis avant lui.
  const code = (await page.getByText(/^LH-\d{4}-\d{5,}(-[2-9A-HJKMNP-Z]{6})?$/).textContent()) ?? "";
  expect(code).toMatch(/^LH-/);

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Télécharger le PDF" }).click();
  expect((await download).suggestedFilename()).toBe(`certificat-${code}.pdf`);

  // Vérification publique, après déconnexion.
  await page.getByRole("button", { name: /Menu du compte/ }).click();
  await page.getByRole("menuitem", { name: "Se déconnecter" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto(`/verify/${code}`);
  await expect(page.getByText("Certificat authentique et valide")).toBeVisible();
  await expect(page.getByText("Marie Dupont")).toBeVisible();
  await page.getByLabel("Vérifier un autre certificat").fill("LH-1999-00000");
  await page.getByRole("button", { name: "Vérifier" }).click();
  await expect(page.getByText("Aucun certificat ne correspond à ce code.")).toBeVisible();
});

test("avis et discussion : note du cours, commentaire publié puis supprimé", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/cybersecurite-intro");
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  const startLink = page.getByRole("link", { name: /Commencer le cours|Reprendre le cours|Revoir le cours/ });
  await expect(enrollButton.or(startLink)).toBeVisible();
  if (await enrollButton.isVisible()) await enrollButton.click();
  await expect(startLink).toBeVisible();

  // Avis : les 10 avis de démonstration, puis celui de l'apprenante (créé ou modifié).
  const reviews = page.getByRole("region", { name: "Avis des apprenants" });
  await expect(reviews.getByText(/^\d+\savis$/)).toBeVisible();
  const text = `Avis e2e ${Date.now()}`;
  await reviews.getByRole("radio", { name: "4 étoiles" }).click();
  await reviews.getByLabel("Commentaire (facultatif)").fill(text);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/reviews/me") && r.request().method() === "PUT" && r.ok(),
  );
  await reviews.getByRole("button", { name: /Publier mon avis|Modifier mon avis/ }).click();
  await saved;
  const published = reviews.getByRole("paragraph").filter({ hasText: text });
  await expect(published).toBeVisible();
  await page.reload();
  await expect(reviews.getByRole("button", { name: "Modifier mon avis" })).toBeVisible();
  await expect(published).toBeVisible();
  await expect(reviews.getByLabel("Commentaire (facultatif)")).toHaveValue(text);

  // Discussion de la première leçon : publication puis suppression logique.
  await page.getByRole("link", { name: /^Pourquoi la cybersécurité nous concerne tous/ }).click();
  await page.getByRole("tab", { name: "Discussion" }).click();
  const comment = `Question e2e ${Date.now()}`;
  await page.getByLabel("Poser une question ou partager une remarque").fill(comment);
  await page.getByRole("button", { name: "Publier", exact: true }).click();
  const item = page.getByRole("article").filter({ hasText: comment });
  await expect(item).toBeVisible();
  const removed = page.waitForResponse((r) => r.request().method() === "DELETE" && r.ok());
  await item.getByRole("button", { name: /^Supprimer/ }).click();
  await removed;
  await expect(page.getByText(comment)).toHaveCount(0);
});

test("tableau de bord et notifications : le formateur est prévenu d'une question et la modère", async ({
  page,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/cybersecurite-intro");
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  const startLink = page.getByRole("link", { name: /Commencer le cours|Reprendre le cours|Revoir le cours/ });
  await expect(enrollButton.or(startLink)).toBeVisible();
  if (await enrollButton.isVisible()) await enrollButton.click();
  await expect(startLink).toBeVisible();

  // Une question sur la première leçon.
  await page.getByRole("link", { name: /^Pourquoi la cybersécurité nous concerne tous/ }).click();
  await page.getByRole("tab", { name: "Discussion" }).click();
  const question = `Question pour la formatrice ${Date.now()}`;
  await page.getByLabel("Poser une question ou partager une remarque").fill(question);
  await page.getByRole("button", { name: "Publier", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: question })).toBeVisible();

  // Tableau de bord réel : indicateurs et graphique, plus de « Bientôt disponible ».
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /^Bonjour, Marie/ })).toBeVisible();
  await expect(page.getByText("Série en cours")).toBeVisible();
  await expect(page.getByText("Bientôt disponible")).toHaveCount(0);

  // La formatrice du cours voit la notification, l'ouvre et modère le commentaire.
  await page.context().clearCookies();
  await login(page, "anne.richard@example.com", SEED_PASSWORD);
  await page.getByRole("button", { name: /^Notifications \(\d+ non lues?\)$/ }).click();
  await page
    .getByRole("button", { name: /Nouveau commentaire sur votre cours/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/courses\/cybersecurite-intro\/learn\//);
  await page.getByRole("tab", { name: "Discussion" }).click();
  const item = page.getByRole("article").filter({ hasText: question });
  await expect(item).toBeVisible();
  const removed = page.waitForResponse((r) => r.request().method() === "DELETE" && r.ok());
  await item.getByRole("button", { name: /^Supprimer/ }).click();
  await removed;
  await expect(page.getByText(question)).toHaveCount(0);
});

test("formateur : création, édition, soumission, duplication et archivage d'un cours", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const title = `Statistiques ${Date.now()}`;
  await login(page, "jean.martin@example.com", SEED_PASSWORD);

  // Création en brouillon.
  await page.goto("/studio/courses/new");
  await page.getByLabel("Titre du cours").fill(title);
  await page
    .getByLabel("Description")
    .fill(
      "Une introduction claire aux statistiques descriptives : moyenne, médiane, dispersion et graphiques.",
    );
  await page.getByRole("button", { name: "Ajouter une leçon au module 1" }).click();
  await page.getByLabel("Titre de la leçon 2 du module 1").fill("Moyenne et médiane");
  const created = page.waitForResponse((r) => r.url().endsWith("/instructor/courses") && r.status() === 201);
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  await created;
  await expect(page).toHaveURL(/\/studio\/courses$/);

  // Édition préremplie depuis l'API, puis soumission à la modération.
  await searchCourses(page, title);
  await page.getByRole("link", { name: `Modifier ${title}`, exact: true }).click();
  await expect(page.getByLabel("Titre du cours")).toHaveValue(title);
  await expect(page.getByLabel("Titre de la leçon 2 du module 1")).toHaveValue("Moyenne et médiane");
  await page.getByLabel("Titre de la leçon 2 du module 1").fill("Moyenne, médiane et mode");
  await page.getByText("Soumettre pour révision").click();
  const submitted = page.waitForResponse((r) => r.url().endsWith("/submit") && r.ok());
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  await submitted;
  await expect(page.getByText("Il a été soumis à la modération.")).toBeVisible();
  await page
    .getByRole("group", { name: "Filtrer par statut" })
    .getByRole("button", { name: /^En révision/ })
    .click();
  await searchCourses(page, title);
  await expect(page.getByRole("table").getByRole("link", { name: title, exact: true })).toBeVisible();

  // Duplication : la copie s'ouvre dans l'éditeur, en brouillon, avec le programme.
  await page.getByRole("button", { name: `Dupliquer ${title}`, exact: true }).click();
  await expect(page.getByLabel("Titre du cours")).toHaveValue(`${title} (copie)`);
  await expect(page.getByLabel("Titre de la leçon 2 du module 1")).toHaveValue("Moyenne, médiane et mode");

  // Archivage de la copie (action groupée du Studio), puis restauration en brouillon.
  await page.goto("/studio/courses");
  await searchCourses(page, `${title} (copie)`);
  await page.getByRole("checkbox", { name: `Sélectionner ${title} (copie)`, exact: true }).check();
  await page.getByLabel("Action groupée").selectOption("archive");
  await page.getByRole("button", { name: "Appliquer" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Archiver", exact: true }).click();
  await expect(page.getByText(/1\scours archivé\(s\)/)).toBeVisible();
  await page
    .getByRole("group", { name: "Filtrer par statut" })
    .getByRole("button", { name: /^Archivés/ })
    .click();
  await page.getByRole("button", { name: `Restaurer en brouillon ${title} (copie)`, exact: true }).click();
  await expect(page.getByText("Cours restauré en brouillon")).toBeVisible();

  // Action groupée : la copie, redevenue brouillon, change de catégorie.
  await page
    .getByRole("group", { name: "Filtrer par statut" })
    .getByRole("button", { name: /^Brouillons/ })
    .click();
  await page.getByRole("checkbox", { name: `Sélectionner ${title} (copie)`, exact: true }).check();
  await page.getByLabel("Action groupée").selectOption("set_category");
  await page.getByLabel("Nouvelle catégorie").selectOption("Design");
  const bulk = page.waitForResponse((r) => r.url().endsWith("/studio/courses/bulk") && r.ok());
  await page.getByRole("button", { name: "Appliquer" }).click();
  await bulk;
  await expect(page.getByText(/1\scours déplacé\(s\)/)).toBeVisible();

  // Corbeille puis suppression définitive de la copie (jamais d'inscrit).
  await page.getByRole("button", { name: `Mettre à la corbeille ${title} (copie)`, exact: true }).click();
  await expect(page.getByText("Cours mis à la corbeille")).toBeVisible();
  await page
    .getByRole("group", { name: "Filtrer par statut" })
    .getByRole("button", { name: /^Corbeille/ })
    .click();
  // La recherche est gardée d'un onglet à l'autre.
  await page.getByRole("button", { name: `Supprimer définitivement ${title} (copie)`, exact: true }).click();
  const erased = page.waitForResponse((r) => r.request().method() === "DELETE" && r.status() === 204);
  await page.getByRole("alertdialog").getByRole("button", { name: "Supprimer définitivement" }).click();
  await erased;
  await expect(page.getByText("Cours supprimé définitivement")).toBeVisible();
});

test("Studio : programme réorganisé entre modules, publication planifiée puis immédiate", async ({
  page,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const title = `Planification ${Date.now()}`;
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  await page.goto("/studio/courses/new");
  await page.getByLabel("Titre du cours").fill(title);
  await page
    .getByLabel("Description")
    .fill(
      "Un cours pour vérifier la réorganisation du programme et la publication planifiée de bout en bout.",
    );
  await page.getByRole("button", { name: "Ajouter une leçon au module 1" }).click();
  await page.getByLabel("Titre de la leçon 2 du module 1", { exact: true }).fill("Leçon à déplacer");
  await page.getByRole("button", { name: "Ajouter un module" }).click();
  await page.getByRole("button", { name: "Ajouter une leçon au module 2" }).click();
  await page.getByLabel("Titre de la leçon 1 du module 2", { exact: true }).fill("Première du module 2");
  const created = page.waitForResponse((r) => r.url().endsWith("/instructor/courses") && r.status() === 201);
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  await created;

  // Déplacement vers le module 2, puis réordonné au clavier.
  await searchCourses(page, title);
  await page.getByRole("link", { name: `Modifier ${title}`, exact: true }).click();
  await page.getByRole("button", { name: "Déplacer la leçon 2 du module 1 vers un autre module" }).click();
  await page.getByRole("menuitem", { name: /^Module 2 :/ }).click();
  await expect(page.getByLabel("Titre de la leçon 2 du module 2", { exact: true })).toHaveValue(
    "Leçon à déplacer",
  );
  const live = page.locator("[id^=DndLiveRegion]");
  await page.getByRole("button", { name: "Déplacer la leçon 2 du module 2", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(live).toContainText("la leçon « Leçon à déplacer »");
  await page.keyboard.press("ArrowUp");
  await expect(live).toContainText("sur la leçon « Première du module 2 »");
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Titre de la leçon 1 du module 2", { exact: true })).toHaveValue(
    "Leçon à déplacer",
  );

  // Date souhaitée et soumission, dans le même enregistrement.
  const when = new Date(Date.now() + 3 * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  await page
    .getByLabel("Publication souhaitée (facultatif)")
    .fill(`${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T09:15`);
  await page.getByText("Soumettre pour révision").click();
  const submitted = page.waitForResponse((r) => r.url().endsWith("/submit") && r.ok());
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  await submitted;

  // Relu depuis l'API : l'ordre est gardé.
  await searchCourses(page, title);
  await page.getByRole("link", { name: `Modifier ${title}`, exact: true }).click();
  await expect(page.getByLabel("Titre de la leçon 1 du module 2", { exact: true })).toHaveValue(
    "Leçon à déplacer",
  );
  await expect(page.getByLabel("Titre de la leçon 2 du module 2", { exact: true })).toHaveValue(
    "Première du module 2",
  );

  // L'admin valide : le cours est planifié, hors catalogue.
  await page.context().clearCookies();
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/moderation");
  const item = page.getByRole("listitem").filter({ hasText: title });
  await expect(item.getByText(/Publication souhaitée le/)).toBeVisible();
  await item.getByRole("button", { name: "Valider et planifier" }).click();
  await expect(page.getByText("Cours validé et planifié")).toBeVisible();

  // Le formateur le publie tout de suite depuis la liste.
  await page.context().clearCookies();
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  await page.goto("/studio/courses?tab=scheduled");
  await searchCourses(page, title);
  await expect(page.getByText(/Publication le/)).toBeVisible();
  await page.getByRole("button", { name: `Publier maintenant ${title}`, exact: true }).click();
  await expect(page.getByText("Cours publié", { exact: true })).toBeVisible();
});

test("modération : l'admin refuse puis publie un cours soumis, le formateur est prévenu", async ({
  page,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const title = `Géométrie ${Date.now()}`;
  // Le formateur crée et soumet un cours par l'API (l'éditeur a son propre test).
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  const me = (await (await page.request.get("/api/v1/me")).json()) as { csrfToken: string };
  const headers = { "X-CSRF-Token": me.csrfToken };
  const created = await page.request.post("/api/v1/instructor/courses", {
    headers,
    data: {
      title,
      description:
        "Les bases de la géométrie plane : angles, triangles, cercles, avec des exercices corrigés.",
      category: "Business",
      level: "beginner",
      modules: [
        { title: "Les angles", lessons: [{ title: "Mesurer un angle", type: "reading", durationMin: 10 }] },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const courseId = ((await created.json()) as { course: { id: string } }).course.id;
  expect((await page.request.post(`/api/v1/instructor/courses/${courseId}/submit`, { headers })).ok()).toBe(
    true,
  );

  // L'admin refuse avec un motif.
  await page.context().clearCookies();
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/moderation");
  const item = page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: title });
  await item.getByRole("button", { name: "Refuser" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motif du refus").fill("Ajoutez un exercice pratique par module.");
  const rejected = page.waitForResponse((r) => r.url().endsWith("/moderation") && r.ok());
  await dialog.getByRole("button", { name: "Refuser le cours" }).click();
  await rejected;
  await page.getByRole("tab", { name: /^Brouillons/ }).click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: title })
      .getByText(/Ajoutez un exercice pratique/),
  ).toBeVisible();

  // Le formateur voit le motif, resoumet ; l'admin publie.
  await page.context().clearCookies();
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  await page.getByRole("button", { name: /^Notifications \(\d+ non lues?\)$/ }).click();
  await expect(page.getByRole("button", { name: /Cours refusé/ }).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/studio/courses");
  await searchCourses(page, title);
  await expect(page.getByText(/Motif de la modération.*Ajoutez un exercice pratique/)).toBeVisible();
  const me2 = (await (await page.request.get("/api/v1/me")).json()) as { csrfToken: string };
  const resubmitted = await page.request.post(`/api/v1/instructor/courses/${courseId}/submit`, {
    headers: { "X-CSRF-Token": me2.csrfToken },
  });
  expect(resubmitted.ok()).toBe(true);

  await page.context().clearCookies();
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/moderation");
  const published = page.waitForResponse((r) => r.url().endsWith("/moderation") && r.ok());
  await page
    .getByRole("listitem")
    .filter({ hasText: title })
    .getByRole("button", { name: "Publier" })
    .click();
  await published;
  await page.getByRole("tab", { name: /^Publiés/ }).click();
  await expect(page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: title })).toBeVisible();
  // Visible dans le catalogue public.
  const catalog = (await (
    await page.request.get(`/api/v1/courses?q=${encodeURIComponent(title)}`)
  ).json()) as {
    items: { course: { title: string } }[];
  };
  expect(catalog.items.map((c) => c.course.title)).toContain(title);
});

test("admin : compte créé sur invitation, rôle modifié, suspension puis réactivation", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const email = `ines.${Date.now()}@example.com`;
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/users");
  await page.getByRole("button", { name: "Ajouter un utilisateur" }).click();
  const dialog = page.getByRole("dialog", { name: "Ajouter un utilisateur" });
  await dialog.getByLabel("Prénom").fill("Inès");
  await dialog.getByLabel("Nom", { exact: true }).fill("Moreau");
  await dialog.getByLabel("Adresse e-mail").fill(email);
  const created = page.waitForResponse((r) => r.url().endsWith("/admin/users") && r.status() === 201);
  await dialog.getByRole("button", { name: "Créer le compte" }).click();
  await created;
  await expect(page.getByText(/une invitation lui a été envoyée/)).toBeVisible();

  await page.getByLabel("Rechercher un utilisateur").fill(email);
  await expect(page.getByText("1 utilisateur", { exact: true })).toBeVisible();
  const actions = page.getByRole("button", { name: "Actions pour Inès Moreau" }).first();
  await actions.click();
  await page.getByRole("menuitem", { name: "Changer le rôle" }).click();
  const roleChanged = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await page.getByRole("menuitemradio", { name: "Formateur" }).click();
  await roleChanged;
  await expect(page.getByText("Rôle modifié")).toBeVisible();

  await actions.click();
  await page.getByRole("menuitem", { name: "Suspendre le compte" }).click();
  const suspended = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await page.getByRole("button", { name: "Suspendre", exact: true }).click();
  await suspended;
  await expect(page.getByText("Compte suspendu")).toBeVisible();
  await actions.click();
  const reactivated = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await page.getByRole("menuitem", { name: "Réactiver le compte" }).click();
  await reactivated;
  await expect(page.getByText("Compte réactivé")).toBeVisible();

  // L'admin ne peut pas se retirer ses propres droits.
  const me = (await (await page.request.get("/api/v1/me")).json()) as { id: string; csrfToken: string };
  const self = await page.request.patch(`/api/v1/admin/users/${me.id}`, {
    headers: { "X-CSRF-Token": me.csrfToken },
    data: { role: "learner" },
  });
  expect(self.status()).toBe(409);
});

test("invitation : le compte créé par un admin choisit son mot de passe", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  const email = `invite.${Date.now()}@example.com`;
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  const me = (await (await page.request.get("/api/v1/me")).json()) as { csrfToken: string };
  const created = await page.request.post("/api/v1/admin/users", {
    headers: { "X-CSRF-Token": me.csrfToken },
    data: { firstName: "Hugo", lastName: "Invité", email, role: "instructor" },
  });
  expect(created.status()).toBe(201);
  await page.context().clearCookies();

  const link = new URL(await lastLinkSentTo(email, "/reset-password"));
  await page.goto(link.pathname + link.search);
  await page.getByLabel("Nouveau mot de passe").fill(PASSWORD);
  await page.getByLabel("Confirmez le mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await login(page, email, PASSWORD);
  const account = (await (await page.request.get("/api/v1/me")).json()) as {
    role: string;
    emailVerified: boolean;
  };
  expect(account).toMatchObject({ role: "instructor", emailVerified: true });
});

test("admin : avis masqué puis réaffiché, note recalculée, actions au journal d'audit", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/reviews");
  const item = page.getByRole("tabpanel").getByRole("listitem").first();
  const courseHref = (await item.getByRole("link").first().getAttribute("href")) ?? "";
  const reviewsUrl = `/api/v1${courseHref}/reviews`;
  const count = async () =>
    ((await (await page.request.get(reviewsUrl)).json()) as { reviewCount: number }).reviewCount;
  const before = await count();

  await item.getByRole("button", { name: /^Masquer/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Motif du masquage").fill("Propos hors sujet.");
  const hidden = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await dialog.getByRole("button", { name: "Masquer l'avis" }).click();
  await hidden;
  expect(await count()).toBe(before - 1);

  await page.getByRole("tab", { name: /^Masqués/ }).click();
  const shown = page.waitForResponse((r) => r.request().method() === "PATCH" && r.ok());
  await page
    .getByRole("tabpanel")
    .getByRole("listitem")
    .first()
    .getByRole("button", { name: /^Réafficher/ })
    .click();
  await shown;
  expect(await count()).toBe(before);

  await page.goto("/studio/audit");
  await expect(page.getByRole("row").filter({ hasText: "Avis réaffiché" }).first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Avis masqué" }).first()).toContainText(
    "Camille Laurent",
  );
});

test("formateur : liste des apprenants et message reçu par l'apprenant", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  // Marie s'inscrit à un cours de Jean pour figurer dans sa liste.
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/python-data-science");
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  const startLink = page.getByRole("link", { name: /Commencer le cours|Reprendre le cours|Revoir le cours/ });
  await expect(enrollButton.or(startLink)).toBeVisible();
  if (await enrollButton.isVisible()) await enrollButton.click();
  await expect(startLink).toBeVisible();

  await page.context().clearCookies();
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  await page.goto("/studio/students");
  await page.getByLabel("Rechercher un apprenant").fill("marie.dupont");
  await expect(page.getByText(/^1\s+inscription/)).toBeVisible();
  await page.getByRole("button", { name: "Actions pour Marie Dupont" }).first().click();
  await page.getByRole("menuitem", { name: "Envoyer un message" }).click();
  const text = `Bienvenue dans le cours ${Date.now()} !`;
  await page.getByRole("dialog").getByLabel("Message").fill(text);
  const sent = page.waitForResponse((r) => r.url().endsWith("/messages") && r.status() === 202);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Envoyer/ })
    .click();
  await sent;
  await expect(page.getByText("Message envoyé")).toBeVisible();

  await page.context().clearCookies();
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.getByRole("button", { name: /^Notifications \(\d+ non lues?\)$/ }).click();
  await expect(page.getByText(text)).toBeVisible();
});

test("accompagnement : proposition acceptée, devoir rendu puis validé avec l'API réelle", async ({
  page,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  test.slow(); // une dizaine de connexions : devoir, rendez-vous et messages
  const as = async (email: string, path: string) => {
    await page.context().clearCookies();
    await login(page, email, SEED_PASSWORD);
    await page.goto(path);
  };
  const [tutor, learner] = ["jean.martin@example.com", "marie.dupont@example.com"];
  const title = `Devoir ${Date.now()}`;

  await login(page, learner, SEED_PASSWORD);
  await page.goto("/courses/python-data-science");
  const enrollButton = page.getByRole("button", { name: "S'inscrire gratuitement" });
  const startLink = page.getByRole("link", { name: /Commencer le cours|Reprendre le cours|Revoir le cours/ });
  await expect(enrollButton.or(startLink)).toBeVisible();
  if (await enrollButton.isVisible()) await enrollButton.click();
  await expect(startLink).toBeVisible();

  await as(tutor, "/studio/mentoring");
  const mentee = page.getByRole("link", { name: "Marie Dupont" });
  await expect(page.getByRole("heading", { level: 1, name: "Accompagnement" })).toBeVisible();
  await page.getByRole("button", { name: "Proposer un accompagnement" }).click();
  await page.getByRole("combobox", { name: "Apprenant" }).click();
  await page.getByRole("option", { name: "Marie Dupont" }).click();
  await page.getByRole("button", { name: "Envoyer la proposition" }).click();
  await expect(page.getByText("Proposition envoyée")).toBeVisible();

  await as(learner, "/mentoring");
  await page.getByRole("button", { name: "Accepter" }).click();
  await page.getByLabel("J'ai 18 ans ou plus").check();
  await page.getByRole("dialog").getByRole("button", { name: "Accepter" }).click();
  await expect(page.getByText("Accompagnement accepté")).toBeVisible();

  await as(tutor, "/studio/mentoring");
  await mentee.click();
  await page.getByRole("button", { name: "Nouveau devoir" }).click();
  await page.getByLabel("Titre").fill(title);
  await page.getByRole("button", { name: "Envoyer le devoir" }).click();
  await expect(page.getByRole("link", { name: title })).toBeVisible();

  await as(learner, "/mentoring");
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("textbox", { name: "Votre travail" }).fill("Voici mon travail.");
  await page.getByRole("button", { name: "Rendre", exact: true }).click();
  await expect(page.getByText(/Travail rendu\. Vous recevrez/)).toBeVisible();

  await as(tutor, "/studio/mentoring");
  await mentee.click();
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByText("Voici mon travail.")).toBeVisible();
  await page.getByRole("button", { name: "Valider le travail" }).click();
  await expect(page.getByText("Terminé", { exact: true })).toBeVisible();

  // Rendez-vous proposé par l'élève, confirmé par le tuteur, à la même heure des deux côtés.
  await as(learner, "/mentoring/agenda");
  await page.getByRole("button", { name: "Proposer un rendez-vous" }).click();
  await page.getByLabel("Objet").fill(`Bilan de ${title}`);
  const day = new Date(Date.now() + 9 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  await page.getByLabel("Date et heure").fill(`${day}T10:00`);
  await page.getByRole("button", { name: "Envoyer la proposition" }).click();
  await expect(page.getByText("En attente de réponse")).toBeVisible();
  await as(tutor, "/studio/mentoring/agenda");
  await page.getByRole("button", { name: `Confirmer « Bilan de ${title} »` }).click();
  const meeting = page.getByRole("listitem").filter({ hasText: `Bilan de ${title}` });
  await expect(meeting.getByText("Confirmé", { exact: true })).toBeVisible();
  await expect(meeting.getByText("10:00")).toBeVisible();
  await page.getByRole("link", { name: "Suivi" }).click();
  await mentee.click();
  await expect(page.getByRole("region", { name: "Prochains rendez-vous" })).toBeVisible();
  await page.getByRole("link", { name: title }).click();

  // Messagerie : question de l'élève, réponse du tuteur, puis lecture.
  await as(learner, "/mentoring/messages");
  await page.getByRole("link", { name: /Jean Martin/ }).click();
  await page.getByLabel("Votre message à Jean Martin").fill(`Question sur ${title}`);
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByRole("log").getByText(`Question sur ${title}`)).toBeVisible();
  await as(tutor, "/studio/mentoring");
  await page.getByRole("link", { name: /^Messages \d+ non lus?$/ }).click();
  await page.getByRole("link", { name: /Marie Dupont/ }).click();
  await expect(page.getByRole("log").getByText(`Question sur ${title}`)).toBeVisible();
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toBeVisible();
  await page.getByLabel("Votre message à Marie Dupont").fill("On en parle jeudi.");
  await page.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByRole("log").getByText("On en parle jeudi.")).toBeVisible();
  await page.getByRole("link", { name: "Suivi" }).click();
  await mentee.click();
  await page.getByRole("link", { name: title }).click();

  // Devoir supprimé : retour à la fiche de l'élève.
  await page.getByRole("link", { name: "Marie Dupont" }).click();
  await page.getByRole("button", { name: "Nouveau devoir" }).click();
  await page.getByLabel("Titre").fill(`${title} bis`);
  await page.getByRole("button", { name: "Envoyer le devoir" }).click();
  await page.getByRole("link", { name: `${title} bis` }).click();
  await page.getByRole("button", { name: "Supprimer" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Supprimer" }).click();
  await expect(page.getByRole("button", { name: "Nouveau devoir" })).toBeVisible();

  // Fin par le tuteur : le parcours peut être rejoué sans attendre 30 jours.
  await page.getByRole("button", { name: "Mettre fin" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Mettre fin" }).click();
  await expect(page).toHaveURL(/\/studio\/mentoring$/);
});

// Image PNG 1×1 et en-tête MP4 minimal : le serveur vérifie le type réel des fichiers déposés.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.from("%PDF-1.4\n%âãÏÓ\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), Buffer.alloc(2048)]);

test("médias : photo de profil, couverture et vidéo déposées dans le stockage", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  test.skip(!process.env.LH_S3_ENDPOINT, "stockage S3 requis (LH_S3_ENDPOINT, voir INFRA.md)");
  await login(page, "jean.martin@example.com", SEED_PASSWORD);

  // Photo de profil : envoyée au stockage, puis affichée depuis son URL signée.
  await page.goto("/profile");
  await page.getByLabel("Choisir une photo de profil").setInputFiles({
    name: "moi.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/me") && r.request().method() === "PATCH" && r.ok(),
  );
  await page.getByRole("button", { name: "Enregistrer" }).click();
  const me = (await (await saved).json()) as { avatarUrl: string | null };
  expect(me.avatarUrl).toContain("/uploads/avatar/");
  expect((await page.request.get(me.avatarUrl ?? "")).ok()).toBe(true);
  await expect(page.getByText("Profil enregistré")).toBeVisible();
  await page.getByRole("button", { name: "Retirer la photo" }).click();
  const removed = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/me") && r.request().method() === "PATCH" && r.ok(),
  );
  await page.getByRole("button", { name: "Enregistrer" }).click();
  expect(((await (await removed).json()) as { avatarUrl: string | null }).avatarUrl).toBeNull();

  // Cours : couverture et vidéo réservée aux inscrits, conservées à la réouverture.
  const title = `Médias ${Date.now()}`;
  await page.goto("/studio/courses/new");
  await page.getByLabel("Titre du cours").fill(title);
  await page
    .getByLabel("Description")
    .fill("Un cours pour vérifier le dépôt de la couverture et des vidéos dans le stockage des médias.");
  await page.getByLabel("Choisir une image de couverture").setInputFiles({
    name: "couverture.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await page.getByRole("button", { name: "Déposer une vidéo pour la leçon 1 du module 1" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Fichier vidéo")
    .setInputFiles({ name: "intro.mp4", mimeType: "video/mp4", buffer: MP4 });
  await dialog.getByRole("button", { name: "Déposer la vidéo" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Vidéo réservée aux inscrits")).toBeVisible();
  const created = page.waitForResponse((r) => r.url().endsWith("/instructor/courses") && r.status() === 201);
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  const { course } = (await (await created).json()) as { course: { id: string; coverUrl: string } };
  expect(course.coverUrl).toContain("/uploads/cover/");

  await page.goto(`/studio/courses/${course.id}/edit`);
  await expect(page.getByLabel("Titre du cours")).toHaveValue(title);
  await expect(page.getByText("Vidéo réservée aux inscrits")).toBeVisible();
  await expect(page.locator('section[aria-labelledby="cover-title"] img')).toHaveAttribute(
    "src",
    /\/uploads\/cover\//,
  );

  // Ressource PDF déposée, puis vidéo retirée : conservées à la réouverture.
  await page.getByRole("button", { name: "Ressources (0) de la leçon 1 du module 1" }).click();
  await page.getByLabel("Fichier de ressource pour la leçon 1 du module 1").setInputFiles({
    name: "support.pdf",
    mimeType: "application/pdf",
    buffer: PDF,
  });
  await expect(page.getByLabel("Nom de la ressource 1 de la leçon 1 du module 1")).toHaveValue("support");
  await page.getByRole("button", { name: "Retirer la vidéo de la leçon 1 du module 1" }).click();
  const updated = page.waitForResponse((r) => r.url().endsWith(`/instructor/courses/${course.id}`) && r.ok());
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  await updated;
  await page.goto(`/studio/courses/${course.id}/edit`);
  await expect(page.getByText("Aucune vidéo")).toBeVisible();
  await page.getByRole("button", { name: "Ressources (1) de la leçon 1 du module 1" }).click();
  await expect(page.getByText("PDF · fichier enregistré")).toBeVisible();
});

test("Studio : contenu d'une leçon avec image, enregistré puis vu dans l'aperçu", async ({
  page,
  context,
}) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  test.skip(!process.env.LH_S3_ENDPOINT, "stockage S3 requis (LH_S3_ENDPOINT, voir INFRA.md)");
  await login(page, "jean.martin@example.com", SEED_PASSWORD);
  await page.goto("/studio/courses/new");
  await page.getByLabel("Titre du cours").fill(`Studio ${Date.now()}`);
  await page
    .getByLabel("Description")
    .fill("Un cours pour vérifier l'éditeur de leçon du Studio, avec du texte mis en forme et une image.");
  await page.getByLabel("Titre de la leçon 1 du module 1").fill("Premiers pas");
  const created = page.waitForResponse((r) => r.url().endsWith("/instructor/courses") && r.status() === 201);
  await page.getByRole("button", { name: "Enregistrer le cours" }).click();
  const { course } = (await (await created).json()) as { course: { id: string } };

  await page.goto(`/studio/courses/${course.id}/edit`);
  await page.getByRole("link", { name: "Modifier le contenu de la leçon 1 du module 1" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Modifier la leçon");
  await page.getByRole("textbox", { name: /^Contenu de la leçon/ }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  const toolbar = page.getByRole("toolbar", { name: "Mise en forme du contenu" });
  await toolbar.getByRole("button", { name: "Titre", exact: true }).click();
  await page.keyboard.type("Bienvenue");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Le texte ");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("important");
  await toolbar.getByRole("button", { name: "Image" }).click();
  const dialog = page.getByRole("dialog", { name: "Insérer une image" });
  await dialog
    .getByLabel("Image", { exact: true })
    .setInputFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
  await dialog.getByLabel("Texte alternatif (obligatoire)").fill("Logo du cours");
  await dialog.getByRole("button", { name: "Insérer l'image" }).click();
  await expect(dialog).toBeHidden();

  const saved = page.waitForResponse(
    (r) => r.url().includes("/api/v1/studio/lessons/") && r.request().method() === "PUT",
  );
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
  const body = (await (await saved).json()) as { lesson: { content: { type: string; key?: string }[] } };
  expect(body.lesson.content.map((b) => b.type)).toEqual(["heading", "paragraph", "image"]);
  expect(body.lesson.content[2].key).toContain("uploads/image/");
  await expect(page.getByText("Leçon enregistrée", { exact: true })).toBeVisible();

  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: /^Aperçu/ }).click();
  const preview = await popup;
  await expect(preview.getByRole("heading", { level: 3, name: "Bienvenue" })).toBeVisible();
  await expect(preview.locator("strong", { hasText: "important" })).toBeVisible();
  const image = preview.getByRole("img", { name: "Logo du cours" });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test("compte existant : profil et préférence enregistrés par l'API, puis rétablis", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/profile");
  const bio = page.getByLabel("Présentation");
  const before = await bio.inputValue();
  const text = `Profil vérifié le ${Date.now()}`;
  await bio.fill(text);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/me") && r.request().method() === "PATCH" && r.ok(),
  );
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await saved;
  await page.reload();
  await expect(page.getByLabel("Présentation")).toHaveValue(text);
  await page.getByLabel("Présentation").fill(before);
  await page.getByRole("button", { name: "Enregistrer" }).click();

  await page.goto("/settings");
  const reminders = page.getByRole("switch", { name: "Rappels d'apprentissage" });
  const initial = await reminders.getAttribute("aria-checked");
  const toggled = page.waitForResponse((r) => r.url().endsWith("/me/preferences") && r.ok());
  await reminders.click();
  await toggled;
  await page.reload();
  await expect(page.getByRole("switch", { name: "Rappels d'apprentissage" })).not.toHaveAttribute(
    "aria-checked",
    initial ?? "",
  );
  const restored = page.waitForResponse((r) => r.url().endsWith("/me/preferences") && r.ok());
  await page.getByRole("switch", { name: "Rappels d'apprentissage" }).click();
  await restored;
});

test("RGPD : export de ses données, puis suppression du compte et connexion impossible", async ({ page }) => {
  const email = `rgpd.${Date.now()}@example.com`;
  const registered = await page.request.post("/api/v1/auth/register", {
    data: { firstName: "Nora", lastName: "Export", email, password: PASSWORD },
  });
  expect(registered.status()).toBe(202);

  await login(page, email, PASSWORD);

  await page.goto("/settings");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Télécharger mes données" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^learnhub-mes-donnees-\d{4}-\d{2}-\d{2}\.json$/);
  const exported = JSON.parse(readFileSync(await file.path(), "utf8")) as {
    profile: { email: string };
    notifications: { title: string }[];
  };
  expect(exported.profile.email).toBe(email);
  expect(exported.notifications.map((n) => n.title)).toContain("Bienvenue sur LearnHub");

  await page.getByRole("button", { name: "Supprimer mon compte" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Confirmez avec votre mot de passe").fill("mauvais-mot-de-passe");
  await dialog.getByRole("button", { name: "Supprimer définitivement" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByLabel("Confirmez avec votre mot de passe").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Supprimer définitivement" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("alert")).toContainText("E-mail ou mot de passe incorrect");
});

test("cours payant : achat (paiement simulé), puis remboursement par l'admin", async ({ page }) => {
  test.skip(!SEED_PASSWORD, "LH_SEED_PASSWORD est requis");
  // Base locale réutilisée d'un passage à l'autre : un achat précédent est d'abord remboursé.
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  const { csrfToken } = (await (await page.request.get("/api/v1/me")).json()) as { csrfToken: string };
  const previous = (await (
    await page.request.get("/api/v1/admin/payments?status=paid&q=marie.dupont")
  ).json()) as { items: { id: string; course: { slug: string }; refundRequestedAt: string | null }[] };
  for (const p of previous.items.filter((x) => x.course.slug === "ml-fondamentaux")) {
    await page.request.post(`/api/v1/admin/payments/${p.id}/refund`, {
      data: { reason: "Remise à zéro du test" },
      headers: { "X-CSRF-Token": csrfToken },
    });
  }
  await page.context().clearCookies();

  // Achat : renonciation cochée, page de paiement (simulée sans Stripe), retour sur le cours.
  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/ml-fondamentaux");
  await page.getByRole("button", { name: "S'inscrire au cours" }).click();
  const dialog = page.getByRole("dialog", { name: "Paiement sécurisé" });
  await dialog.getByLabel(/renonce expressément à mon droit de rétractation/).check();
  await dialog.getByRole("button", { name: "Continuer vers le paiement" }).click();
  await expect(page.getByText("Paiement confirmé", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/courses\/ml-fondamentaux$/);
  await expect(page.getByRole("progressbar", { name: "Votre progression dans ce cours" })).toBeVisible();
  await page.context().clearCookies();

  // Remboursement par l'admin : l'apprenante perd l'accès.
  await login(page, "camille.laurent@example.com", SEED_PASSWORD);
  await page.goto("/studio/payments");
  await page.getByLabel("Rechercher un paiement").fill("marie.dupont");
  const item = page
    .getByRole("tabpanel")
    .getByRole("listitem")
    .filter({ hasText: /Machine learning/ });
  await item.getByRole("button", { name: /^Rembourser/ }).click();
  await page.getByRole("dialog").getByLabel("Motif du remboursement").fill("Demande de l'apprenante.");
  const refunded = page.waitForResponse((r) => r.url().endsWith("/refund") && r.status() === 202);
  await page.getByRole("dialog").getByRole("button", { name: "Rembourser" }).click();
  await refunded;
  await expect(page.getByText("Paiement remboursé", { exact: true })).toBeVisible();
  await page.context().clearCookies();

  await login(page, "marie.dupont@example.com", SEED_PASSWORD);
  await page.goto("/courses/ml-fondamentaux");
  await expect(page.getByRole("button", { name: "S'inscrire au cours" })).toBeVisible();
});

test("inscription, confirmation de l'e-mail, profil, préférences et déconnexion", async ({ page }) => {
  const email = `test.${Date.now()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Prénom").fill("Léa");
  await page.getByLabel("Nom", { exact: true }).fill("Testeuse");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Créer mon compte" }).click();

  await expect(page).toHaveURL(/\/login\?registered=1$/);
  await expect(page.getByText(/Si cette adresse peut être inscrite/)).toBeVisible();
  await login(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/catalog$/);
  const banner = page.getByRole("status").filter({ hasText: "Confirmez votre adresse e-mail" });
  await expect(banner).toBeVisible();

  // Lien reçu par e-mail (Mailpit), ouvert dans le même navigateur.
  const link = new URL(await lastLinkSentTo(email, "/verify-email"));
  await page.goto(link.pathname + link.search);
  await expect(page.getByRole("heading", { name: "Adresse e-mail confirmée" })).toBeVisible();
  await page.getByRole("link", { name: "Parcourir le catalogue" }).click();
  await expect(banner).toHaveCount(0);

  // Profil : enregistré côté serveur, donc toujours là après rechargement.
  await page.goto("/profile");
  await page.getByLabel("Présentation").fill("Je teste LearnHub de bout en bout.");
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page.getByText("Profil enregistré")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Présentation")).toHaveValue("Je teste LearnHub de bout en bout.");

  // Pas de bloc « démo » avec l'API réelle.
  await page.goto("/settings");
  await expect(page.getByText("Données de démonstration")).toHaveCount(0);

  await page.getByRole("button", { name: /Menu du compte/ }).click();
  await page.getByRole("menuitem", { name: "Se déconnecter" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login\?next=%2Fprofile/);
});

test("inscription existante : réponse neutre sans divulguer le compte", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Prénom").fill("Marie");
  await page.getByLabel("Nom", { exact: true }).fill("Doublon");
  await page.getByLabel("Adresse e-mail").fill("marie.dupont@example.com");
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page).toHaveURL(/\/login\?registered=1$/);
  await expect(page.getByText(/Si cette adresse peut être inscrite/)).toBeVisible();
  await expect(page.getByText("Un compte existe déjà avec cette adresse e-mail.")).toHaveCount(0);
});

test("mot de passe oublié : lien par e-mail, nouveau mot de passe, reconnexion", async ({ page }) => {
  const email = `oubli.${Date.now()}@example.com`;
  await page.goto("/register");
  await page.getByLabel("Prénom").fill("Paul");
  await page.getByLabel("Nom", { exact: true }).fill("Oublieux");
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill(PASSWORD);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page).toHaveURL(/\/login\?registered=1$/);
  await login(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/catalog$/);
  await page.getByRole("button", { name: /Menu du compte/ }).click();
  await page.getByRole("menuitem", { name: "Se déconnecter" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Attendre la nouvelle page : le champ « Adresse e-mail » existe aussi sur l'écran de connexion.
  await page.getByRole("link", { name: "Mot de passe oublié ?" }).click();
  await expect(page.getByRole("heading", { name: "Mot de passe oublié" })).toBeVisible();
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByRole("button", { name: "Envoyer le lien" }).click();
  await expect(page.getByRole("heading", { name: "Vérifiez votre boîte de réception" })).toBeVisible();

  const link = new URL(await lastLinkSentTo(email, "/reset-password"));
  await page.goto(link.pathname + link.search);
  await expect(page.getByRole("heading", { name: "Nouveau mot de passe" })).toBeVisible();
  const newPassword = "Un tout nouveau mot de passe";
  await page.getByLabel("Nouveau mot de passe").fill(newPassword);
  await page.getByLabel("Confirmez le mot de passe").fill(newPassword);
  await page.getByRole("button", { name: "Enregistrer" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await login(page, email, newPassword);
  await expect(page).toHaveURL(/\/catalog$/);
});
