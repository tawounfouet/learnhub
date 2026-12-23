import { useState } from "react";
import { Link } from "react-router";
import { CalendarDays, CalendarPlus, ListChecks } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { ProposeAppointmentDialog, type Contact } from "@/components/mentoring/AppointmentDialogs";
import { AppointmentItem } from "@/components/mentoring/AppointmentItem";
import { MentoringTabs } from "@/components/mentoring/MentoringTabs";
import { MonthCalendar } from "@/components/mentoring/MonthCalendar";
import { AssignmentStatusBadge } from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import type { AppointmentView, AssignmentView } from "@/data/api";
import { appointmentState, dayKey, fullName } from "@/domain/selectors";
import type { MentoringSide } from "@/domain/types";
import {
  useAppointments,
  useGivenAssignments,
  useMentees,
  useMentorships,
  useMyAssignments,
} from "@/hooks/queries";
import { formatWeekday } from "@/lib/format";

export function LearnerAgenda() {
  const links = useMentorships();
  const assignments = useMyAssignments();
  const active = (links.data ?? []).filter((m) => m.status === "active");
  const live = new Set(active.map((m) => m.id));
  return (
    <Agenda
      side="learner"
      title="Mon agenda"
      contacts={active.map((m) => ({ mentorshipId: m.id, name: fullName(m.tutor) }))}
      assignments={(assignments.data ?? []).filter((a) => live.has(a.mentorshipId))}
    />
  );
}

export function TutorAgenda() {
  const mentees = useMentees();
  const assignments = useGivenAssignments();
  return (
    <Agenda
      side="tutor"
      title="Agenda"
      contacts={(mentees.data ?? [])
        .filter((m) => m.status === "active")
        .map((m) => ({ mentorshipId: m.id, name: fullName(m.learner) }))}
      assignments={assignments.data ?? []}
    />
  );
}

interface Day {
  key: string;
  appointments: AppointmentView[];
  assignments: AssignmentView[];
}

/** Rendez-vous et échéances réunis par jour, dans l'ordre. */
function byDay(appointments: AppointmentView[], assignments: AssignmentView[]): Day[] {
  const days = new Map<string, Day>();
  const day = (key: string) => {
    const found = days.get(key) ?? { key, appointments: [], assignments: [] };
    days.set(key, found);
    return found;
  };
  for (const a of appointments) day(dayKey(new Date(a.startsAt))).appointments.push(a);
  for (const a of assignments) if (a.dueOn) day(a.dueOn).assignments.push(a);
  return [...days.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function dayTitle(key: string): string {
  const label = formatWeekday(new Date(`${key}T00:00`));
  const now = new Date();
  if (key === dayKey(now)) return `Aujourd'hui, ${label}`;
  if (key === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)))
    return `Demain, ${label}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function Agenda({
  side,
  title,
  contacts,
  assignments,
}: {
  side: MentoringSide;
  title: string;
  contacts: Contact[];
  assignments: AssignmentView[];
}) {
  const query = useAppointments(side);
  const [selected, setSelected] = useState<string | null>(null);
  const [proposing, setProposing] = useState(false);
  const due = assignments.filter((a) => a.status === "todo" || a.status === "changes_requested");

  return (
    <>
      <PageHeader
        title={title}
        description="Vos rendez-vous et les échéances des devoirs."
        documentTitle="Agenda de l'accompagnement"
        actions={
          contacts.length > 0 && (
            <Button onClick={() => setProposing(true)}>
              <CalendarPlus aria-hidden="true" />
              Proposer un rendez-vous
            </Button>
          )
        }
      />
      <MentoringTabs side={side} />
      <QueryState query={query}>
        {(all) => {
          const now = new Date();
          const today = dayKey(now);
          const live = all.filter((a) => a.status === "proposed" || a.status === "confirmed");
          const toAnswer = all.filter((a) => appointmentState(a, side, now) === "to_answer");
          const days = byDay(live, due);
          const counts = new Map(days.map((d) => [d.key, d.appointments.length + d.assignments.length]));
          const chosen = days.find((d) => d.key === selected);
          const upcoming = days.filter((d) => d.key >= today);
          const past = all.filter((a) => dayKey(new Date(a.startsAt)) < today || !live.includes(a)).reverse();
          return (
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="min-w-0 space-y-8">
                {chosen ? (
                  <>
                    <DaySection day={chosen} side={side} />
                    <Button variant="outline" size="sm" onClick={() => setSelected(null)}>
                      Voir tout l'agenda
                    </Button>
                  </>
                ) : (
                  <>
                    {toAnswer.length > 0 && (
                      <section aria-labelledby="to-answer-title">
                        <h2 id="to-answer-title" className="mb-3 font-semibold text-foreground">
                          En attente de votre réponse
                        </h2>
                        <ul className="card-flat divide-y divide-border border-primary/40">
                          {toAnswer.map((a) => (
                            <AppointmentItem key={a.id} appointment={a} side={side} showDay />
                          ))}
                        </ul>
                      </section>
                    )}
                    {upcoming.map((d) => {
                      const rest = {
                        ...d,
                        appointments: d.appointments.filter((a) => !toAnswer.includes(a)),
                      };
                      return rest.appointments.length + rest.assignments.length > 0 ? (
                        <DaySection key={d.key} day={rest} side={side} />
                      ) : null;
                    })}
                    {upcoming.length === 0 && (
                      <div className="card-flat">
                        <EmptyState
                          icon={CalendarDays}
                          title="Rien de prévu pour l'instant"
                          description={
                            contacts.length > 0
                              ? "Proposez un rendez-vous : il s'affichera ici dès l'envoi."
                              : "Les rendez-vous s'organisent une fois l'accompagnement accepté."
                          }
                        />
                      </div>
                    )}
                    {past.length > 0 && (
                      <details className="group">
                        <summary className="cursor-pointer rounded font-semibold text-foreground focus-ring">
                          Passés, déclinés ou annulés ({past.length})
                        </summary>
                        <ul className="card-flat mt-3 divide-y divide-border">
                          {past.map((a) => (
                            <AppointmentItem key={a.id} appointment={a} side={side} showDay />
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </div>
              {/* Sur petit écran, la liste chronologique suffit. */}
              <div className="hidden lg:block">
                <MonthCalendar counts={counts} selected={selected} onSelect={setSelected} />
              </div>
            </div>
          );
        }}
      </QueryState>
      {proposing && (
        <ProposeAppointmentDialog side={side} contacts={contacts} onClose={() => setProposing(false)} />
      )}
    </>
  );
}

function DaySection({ day, side }: { day: Day; side: MentoringSide }) {
  const title = dayTitle(day.key);
  return (
    <section aria-label={title}>
      <h2 className="mb-3 font-semibold text-foreground">{title}</h2>
      <ul className="card-flat divide-y divide-border">
        {day.appointments.map((a) => (
          <AppointmentItem key={a.id} appointment={a} side={side} />
        ))}
        {day.assignments.map((a) => (
          <li key={a.id} className="relative flex items-center gap-4 p-4 hover:bg-secondary/40">
            <span className="grid w-14 shrink-0 justify-items-start">
              <ListChecks className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <Link
                to={
                  side === "tutor"
                    ? `/studio/mentoring/${a.mentorshipId}/assignments/${a.id}`
                    : `/mentoring/${a.id}`
                }
                className="font-medium text-foreground after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              >
                {a.title}
              </Link>
              <p className="mt-1 text-sm text-muted-foreground">
                Devoir à terminer{side === "tutor" && `, ${fullName(a.learner)}`}
              </p>
            </div>
            <AssignmentStatusBadge status={a.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
