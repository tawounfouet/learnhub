import type { AppointmentState } from "./selectors";
import type {
  AssignmentStatus,
  CourseLevel,
  CourseStatus,
  LessonType,
  ReportStatus,
  Role,
  UserStatus,
} from "./types";

// Dictionnaire unique des libellés affichés. Aucun composant ne doit traduire une valeur métier lui-même.

export const LEVEL_LABELS: Record<CourseLevel, string> = {
  beginner: "Débutant",
  intermediate: "Intermédiaire",
  advanced: "Avancé",
};

export const LESSON_TYPE_LABELS: Record<LessonType, string> = {
  video: "Vidéo",
  reading: "Lecture",
  quiz: "Quiz",
  exercise: "Exercice",
};

export const COURSE_STATUS_LABELS: Record<CourseStatus, string> = {
  draft: "Brouillon",
  review: "En révision",
  scheduled: "Planifié",
  published: "Publié",
  archived: "Archivé",
};

export const ROLE_LABELS: Record<Role, string> = {
  learner: "Apprenant",
  instructor: "Formateur",
  admin: "Administrateur",
};

export const USER_STATUS_LABELS: Record<UserStatus, string> = {
  active: "Actif",
  suspended: "Suspendu",
};

export const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  todo: "À faire",
  submitted: "Rendu",
  changes_requested: "À reprendre",
  done: "Terminé",
};

export const REPORT_STATUS_LABELS: Record<ReportStatus, string> = {
  open: "À traiter",
  removed: "Message retiré",
  dismissed: "Classé sans suite",
};

export const APPOINTMENT_STATE_LABELS: Record<AppointmentState, string> = {
  to_answer: "À confirmer",
  waiting: "En attente de réponse",
  unanswered: "Resté sans réponse",
  confirmed: "Confirmé",
  declined: "Décliné",
  cancelled: "Annulé",
};

export const LEVEL_ORDER: CourseLevel[] = ["beginner", "intermediate", "advanced"];
