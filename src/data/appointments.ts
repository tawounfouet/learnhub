import type { Appointment, AppointmentStatus, Db, MentoringSide, Mentorship } from "@/domain/types";
import { appointmentEnd, fullName } from "@/domain/selectors";
import { formatDateTime } from "@/lib/format";
import { mutate, newId, query } from "./mockDb";
import { NotFoundError, notify, publicUser, ValidationError, type PublicUser } from "./mockHelpers";

// Rendez-vous de la démo : mêmes règles que l'API (docs/API.md, section 6).

const MAX_UPCOMING = 20;
const MAX_AHEAD_DAYS = 180;

export interface AppointmentView {
  id: string;
  mentorshipId: string;
  tutor: PublicUser;
  learner: PublicUser;
  proposedBy: MentoringSide;
  title: string;
  startsAt: string;
  durationMinutes: number;
  meetingUrl?: string;
  status: AppointmentStatus;
  createdAt: string;
}

export interface AppointmentInput {
  title: string;
  startsAt: string;
  durationMinutes: number;
  /** Vide : pas de visioconférence. */
  meetingUrl?: string;
}

// ---------- Aides ----------

function isMember(link: Mentorship, side: MentoringSide, userId: string): boolean {
  return userId === (side === "tutor" ? link.tutorId : link.learnerId);
}

function view(db: Db, a: Appointment): AppointmentView {
  const link = db.mentorships.find((m) => m.id === a.mentorshipId) as Mentorship;
  return { ...a, tutor: publicUser(db, link.tutorId), learner: publicUser(db, link.learnerId) };
}

/** Le tuteur perd l'accès à la fin du lien ; l'élève garde l'historique en lecture. */
function writable(db: Db, id: string, side: MentoringSide, userId: string) {
  const appointment = db.appointments.find((a) => a.id === id);
  const link = db.mentorships.find((m) => m.id === appointment?.mentorshipId);
  if (
    !appointment ||
    !link ||
    !isMember(link, side, userId) ||
    (side === "tutor" && link.status !== "active")
  )
    throw new NotFoundError("Rendez-vous");
  if (link.status !== "active") throw new ValidationError("Cet accompagnement est terminé.");
  return { appointment, link };
}

function checkChangeable(a: Appointment, limit: Date) {
  if (a.status === "declined" || a.status === "cancelled")
    throw new ValidationError("Ce rendez-vous a été décliné ou annulé.");
  if (limit <= new Date()) throw new ValidationError("L'heure de ce rendez-vous est passée.");
}

function checkUrl(url: string | undefined): string | undefined {
  const text = url?.trim();
  if (text && !/^https:\/\/\S+$/.test(text)) throw new ValidationError("Lien https:// attendu.");
  return text || undefined;
}

function notifyOther(
  db: Db,
  link: Mentorship,
  side: MentoringSide,
  title: string,
  message: string,
  success = false,
) {
  const toLearner = side === "tutor";
  const author = publicUser(db, toLearner ? link.tutorId : link.learnerId);
  notify(
    db,
    toLearner ? link.learnerId : link.tutorId,
    title,
    `${fullName(author)} ${message}`,
    toLearner ? "/mentoring/agenda" : "/studio/mentoring/agenda",
    success,
  );
}

// ---------- Fonctions communes au tuteur et à l'élève ----------

/** Rendez-vous dans l'ordre chronologique, à partir de `from` (ISO 8601). */
export function listAppointments(
  userId: string,
  side: MentoringSide,
  from: string,
): Promise<AppointmentView[]> {
  return query((db) => {
    const links = new Set(
      db.mentorships
        .filter((m) => isMember(m, side, userId) && (side === "learner" || m.status === "active"))
        .map((m) => m.id),
    );
    return db.appointments
      .filter((a) => links.has(a.mentorshipId) && a.startsAt >= from)
      .map((a) => view(db, a))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  });
}

export function proposeAppointment(
  userId: string,
  side: MentoringSide,
  mentorshipId: string,
  input: AppointmentInput,
): Promise<AppointmentView> {
  return mutate((db) => {
    const link = db.mentorships.find((m) => m.id === mentorshipId);
    if (!link || !isMember(link, side, userId) || link.status === "ended")
      throw new NotFoundError("Accompagnement");
    if (link.status !== "active") throw new ValidationError("L'accompagnement n'a pas encore été accepté.");
    const title = input.title.trim();
    if (title.length < 3 || title.length > 120)
      throw new ValidationError("L'objet doit compter entre 3 et 120 caractères.");
    const now = new Date();
    const start = new Date(input.startsAt);
    if (!(start > now)) throw new ValidationError("Choisissez une date à venir.");
    if (start.getTime() > now.getTime() + MAX_AHEAD_DAYS * 24 * 3600 * 1000)
      throw new ValidationError("Choisissez une date dans les six prochains mois.");
    const upcoming = db.appointments.filter(
      (a) =>
        a.mentorshipId === mentorshipId &&
        (a.status === "proposed" || a.status === "confirmed") &&
        new Date(a.startsAt) > now,
    );
    if (upcoming.length >= MAX_UPCOMING)
      throw new ValidationError(`Vous avez déjà ${MAX_UPCOMING} rendez-vous à venir ensemble.`);
    const appointment: Appointment = {
      id: newId("rv"),
      mentorshipId,
      proposedBy: side,
      title,
      startsAt: start.toISOString(),
      durationMinutes: input.durationMinutes,
      meetingUrl: checkUrl(input.meetingUrl),
      status: "proposed",
      createdAt: now.toISOString(),
    };
    db.appointments.push(appointment);
    notifyOther(
      db,
      link,
      side,
      "Rendez-vous proposé",
      `vous propose « ${title} » le ${formatDateTime(appointment.startsAt)}.`,
    );
    return view(db, appointment);
  });
}

export function answerAppointment(
  userId: string,
  side: MentoringSide,
  appointmentId: string,
  accepted: boolean,
): Promise<AppointmentView> {
  return mutate((db) => {
    const { appointment: a, link } = writable(db, appointmentId, side, userId);
    checkChangeable(a, new Date(a.startsAt));
    if (a.proposedBy === side) throw new ValidationError("C'est à l'autre personne de répondre.");
    if (a.status !== "proposed") throw new ValidationError("Ce rendez-vous est déjà confirmé.");
    a.status = accepted ? "confirmed" : "declined";
    notifyOther(
      db,
      link,
      side,
      accepted ? "Rendez-vous confirmé" : "Rendez-vous décliné",
      `a ${accepted ? "confirmé" : "décliné"} « ${a.title} », le ${formatDateTime(a.startsAt)}.`,
      accepted,
    );
    return view(db, a);
  });
}

/** Retire sa proposition, ou annule un rendez-vous confirmé. */
export function cancelAppointment(
  userId: string,
  side: MentoringSide,
  appointmentId: string,
): Promise<AppointmentView> {
  return mutate((db) => {
    const { appointment: a, link } = writable(db, appointmentId, side, userId);
    checkChangeable(a, new Date(a.startsAt));
    if (a.status === "proposed" && a.proposedBy !== side)
      throw new ValidationError("Cette proposition attend votre réponse : vous pouvez la décliner.");
    a.status = "cancelled";
    notifyOther(
      db,
      link,
      side,
      "Rendez-vous annulé",
      `a annulé « ${a.title} », prévu le ${formatDateTime(a.startsAt)}.`,
    );
    return view(db, a);
  });
}

/** Ajoute, change ou retire le lien de visioconférence, jusqu'à la fin du rendez-vous. */
export function setMeetingUrl(
  userId: string,
  side: MentoringSide,
  appointmentId: string,
  meetingUrl: string,
): Promise<AppointmentView> {
  return mutate((db) => {
    const { appointment: a, link } = writable(db, appointmentId, side, userId);
    checkChangeable(a, appointmentEnd(a));
    const url = checkUrl(meetingUrl);
    if (url !== a.meetingUrl) {
      a.meetingUrl = url;
      notifyOther(
        db,
        link,
        side,
        url ? "Lien de visio modifié" : "Lien de visio retiré",
        `a ${url ? "mis à jour" : "retiré"} le lien de « ${a.title} », le ${formatDateTime(a.startsAt)}.`,
      );
    }
    return view(db, a);
  });
}
