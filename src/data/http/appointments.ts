import type { AppointmentInput, AppointmentView } from "@/data/api";
import type { MentoringSide } from "@/domain/types";
import { client, unwrap, type Schemas } from "./client";
import { toPublicUser } from "./mentoring";

// Rendez-vous avec l'API réelle (docs/API.md, section 6) : mêmes routes pour le tuteur
// (`/instructor/…`) et pour l'élève (`/me/…`).

function toAppointment(a: Schemas["AppointmentOut"]): AppointmentView {
  return {
    id: a.id,
    mentorshipId: a.mentorshipId,
    tutor: toPublicUser(a.tutor),
    learner: toPublicUser(a.learner),
    proposedBy: a.proposedBy,
    title: a.title,
    startsAt: a.startsAt,
    durationMinutes: a.durationMinutes,
    meetingUrl: a.meetingUrl ?? undefined,
    status: a.status,
    createdAt: a.createdAt,
  };
}

export async function listAppointments(
  _userId: string,
  side: MentoringSide,
  from: string,
): Promise<AppointmentView[]> {
  const rows: AppointmentView[] = [];
  let cursor: string | undefined;
  do {
    const options = { params: { query: { from, cursor } } };
    const page: Schemas["AppointmentPage"] = await unwrap(
      side === "tutor"
        ? client.GET("/api/v1/instructor/appointments", options)
        : client.GET("/api/v1/me/appointments", options),
    );
    rows.push(...page.items.map(toAppointment));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return rows;
}

export async function proposeAppointment(
  _userId: string,
  side: MentoringSide,
  mentorshipId: string,
  input: AppointmentInput,
): Promise<AppointmentView> {
  const options = {
    params: { path: { mentorship_id: mentorshipId } },
    body: {
      title: input.title,
      startsAt: input.startsAt,
      durationMinutes: input.durationMinutes,
      meetingUrl: input.meetingUrl?.trim() || null,
    },
  };
  return toAppointment(
    await unwrap(
      side === "tutor"
        ? client.POST("/api/v1/instructor/mentees/{mentorship_id}/appointments", options)
        : client.POST("/api/v1/me/mentorships/{mentorship_id}/appointments", options),
    ),
  );
}

export async function answerAppointment(
  _userId: string,
  side: MentoringSide,
  appointmentId: string,
  accepted: boolean,
): Promise<AppointmentView> {
  const options = { params: { path: { appointment_id: appointmentId } }, body: { accepted } };
  return toAppointment(
    await unwrap(
      side === "tutor"
        ? client.POST("/api/v1/instructor/appointments/{appointment_id}/answer", options)
        : client.POST("/api/v1/me/appointments/{appointment_id}/answer", options),
    ),
  );
}

export async function cancelAppointment(
  _userId: string,
  side: MentoringSide,
  appointmentId: string,
): Promise<AppointmentView> {
  const options = { params: { path: { appointment_id: appointmentId } } };
  return toAppointment(
    await unwrap(
      side === "tutor"
        ? client.POST("/api/v1/instructor/appointments/{appointment_id}/cancel", options)
        : client.POST("/api/v1/me/appointments/{appointment_id}/cancel", options),
    ),
  );
}

export async function setMeetingUrl(
  _userId: string,
  side: MentoringSide,
  appointmentId: string,
  meetingUrl: string,
): Promise<AppointmentView> {
  const options = {
    params: { path: { appointment_id: appointmentId } },
    body: { meetingUrl: meetingUrl.trim() || null },
  };
  return toAppointment(
    await unwrap(
      side === "tutor"
        ? client.PUT("/api/v1/instructor/appointments/{appointment_id}/meeting-url", options)
        : client.PUT("/api/v1/me/appointments/{appointment_id}/meeting-url", options),
    ),
  );
}
