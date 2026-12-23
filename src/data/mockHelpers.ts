import type { AuditEntry, Db, User } from "@/domain/types";
import { newId } from "./mockDb";

// Erreurs et accès communs aux fonctions de la démo (`api.ts`, `mentoring.ts`).

export class NotFoundError extends Error {
  constructor(what = "Ressource") {
    super(`${what} introuvable.`);
    this.name = "NotFoundError";
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export type PublicUser = Pick<User, "id" | "firstName" | "lastName" | "role" | "bio" | "avatarDataUrl">;

export function publicUser(db: Db, id: string): PublicUser {
  const u = db.users.find((x) => x.id === id);
  if (!u) {
    return { id, firstName: "Utilisateur", lastName: "supprimé", role: "learner", bio: "" };
  }
  return {
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    role: u.role,
    bio: u.bio,
    avatarDataUrl: u.avatarDataUrl,
  };
}

export function requireUser(db: Db, id: string): User {
  const u = db.users.find((x) => x.id === id);
  if (!u) throw new NotFoundError("Utilisateur");
  return u;
}

export function notify(
  db: Db,
  userId: string,
  title: string,
  message: string,
  link: string,
  success = false,
) {
  db.notifications.unshift({
    id: newId("n"),
    userId,
    title,
    message,
    kind: success ? "success" : "info",
    read: false,
    createdAt: new Date().toISOString(),
    link,
  });
}

/** Fin d'un accompagnement : ses rendez-vous à venir sont annulés. */
export function cancelUpcoming(db: Db, mentorshipId: string) {
  const now = new Date().toISOString();
  for (const a of db.appointments)
    if (a.mentorshipId === mentorshipId && a.startsAt > now && a.status !== "declined")
      a.status = "cancelled";
}

/** Changement de rôle : les accompagnements ouverts du compte se ferment, l'autre personne est prévenue. */
export function closeMentorships(db: Db, userId: string) {
  for (const link of db.mentorships) {
    if (link.status === "ended" || (link.tutorId !== userId && link.learnerId !== userId)) continue;
    link.status = "ended";
    link.endedAt = new Date().toISOString();
    cancelUpcoming(db, link.id);
    const toLearner = link.tutorId === userId;
    notify(
      db,
      toLearner ? link.learnerId : link.tutorId,
      "Accompagnement terminé",
      "Un accompagnement a pris fin automatiquement : le compte de l'autre personne a changé de rôle ou a été supprimé.",
      toLearner ? "/mentoring" : "/studio/mentoring",
    );
  }
}

/** Démonstration : les actions sont attribuées au premier compte admin. */
export function logAudit(
  db: Db,
  action: string,
  targetType: AuditEntry["targetType"],
  targetId: string,
  details: Record<string, unknown> = {},
) {
  db.audit.unshift({
    id: newId("a"),
    actorId: db.users.find((u) => u.role === "admin")?.id,
    action,
    targetType,
    targetId,
    details,
    createdAt: new Date().toISOString(),
  });
}
