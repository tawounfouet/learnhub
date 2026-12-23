import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { CalendarPlus, ListChecks, MessageSquare, Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { ProposeAppointmentDialog } from "@/components/mentoring/AppointmentDialogs";
import { AppointmentItem } from "@/components/mentoring/AppointmentItem";
import { AssignmentGroup } from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import type { AssignmentView, MenteeView } from "@/data/api";
import { appointmentEnd, byDueDate, fullName } from "@/domain/selectors";
import { useAppointments, useEndMentorship, useGivenAssignments, useMentees } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { NotFoundContent } from "@/pages/NotFound";
import { AssignmentDialog } from "./AssignmentDialog";

export default function MenteeDetail() {
  const { mentorshipId = "" } = useParams();
  const mentees = useMentees();
  return (
    <QueryState query={mentees}>
      {(all) => {
        const mentee = all.find((m) => m.id === mentorshipId && m.status === "active");
        return mentee ? (
          <Mentee mentee={mentee} />
        ) : (
          <NotFoundContent message="Cet accompagnement est terminé, ou n'a pas encore été accepté." />
        );
      }}
    </QueryState>
  );
}

function Mentee({ mentee }: { mentee: MenteeView }) {
  const name = fullName(mentee.learner);
  const assignments = useGivenAssignments(mentee.id);
  const appointments = useAppointments("tutor");
  const now = new Date();
  const upcoming = (appointments.data ?? []).filter(
    (a) =>
      a.mentorshipId === mentee.id &&
      (a.status === "proposed" || a.status === "confirmed") &&
      appointmentEnd(a) > now,
  );
  const [meeting, setMeeting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [ending, setEnding] = useState(false);
  const end = useEndMentorship("tutor");
  const navigate = useNavigate();
  const to = (a: AssignmentView) => `/studio/mentoring/${mentee.id}/assignments/${a.id}`;

  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Accompagnement", to: "/studio/mentoring" }, { label: name }]}
        title={name}
        description={mentee.goal ? `Objectif : ${mentee.goal}` : undefined}
        actions={
          <>
            <Button variant="outline" onClick={() => setEnding(true)}>
              Mettre fin
            </Button>
            <Button asChild variant="outline">
              <Link to={`/studio/mentoring/messages/${mentee.id}`}>
                <MessageSquare aria-hidden="true" />
                Écrire un message
              </Link>
            </Button>
            <Button variant="outline" onClick={() => setMeeting(true)}>
              <CalendarPlus aria-hidden="true" />
              Proposer un rendez-vous
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" />
              Nouveau devoir
            </Button>
          </>
        }
      />
      {upcoming.length > 0 && (
        <section aria-labelledby="appointments-title" className="mb-6">
          <h2 id="appointments-title" className="mb-3 font-semibold text-foreground">
            Prochains rendez-vous
          </h2>
          <ul className="card-flat divide-y divide-border">
            {upcoming.map((a) => (
              <AppointmentItem key={a.id} appointment={a} side="tutor" showDay />
            ))}
          </ul>
        </section>
      )}
      <QueryState query={assignments}>
        {(items) =>
          items.length === 0 ? (
            <div className="card-flat">
              <EmptyState
                icon={ListChecks}
                title="Aucun devoir pour l'instant"
                description={`Confiez un premier devoir à ${mentee.learner.firstName}.`}
              />
            </div>
          ) : (
            <div className="space-y-6">
              <AssignmentGroup
                title="À corriger"
                items={items.filter((a) => a.status === "submitted").sort(byDueDate)}
                to={to}
              />
              <AssignmentGroup
                title="En cours"
                items={items
                  .filter((a) => a.status === "todo" || a.status === "changes_requested")
                  .sort(byDueDate)}
                to={to}
              />
              <AssignmentGroup title="Terminés" items={items.filter((a) => a.status === "done")} to={to} />
            </div>
          )
        }
      </QueryState>

      {meeting && (
        <ProposeAppointmentDialog
          side="tutor"
          contacts={[{ mentorshipId: mentee.id, name }]}
          onClose={() => setMeeting(false)}
        />
      )}
      {creating && (
        <AssignmentDialog
          mentorshipId={mentee.id}
          learnerName={name}
          courses={mentee.courses}
          onClose={() => setCreating(false)}
        />
      )}
      <ConfirmDialog
        open={ending}
        onOpenChange={setEnding}
        title={`Mettre fin à l'accompagnement de ${name} ?`}
        description="Vous n'aurez plus accès à ses devoirs, et vos rendez-vous à venir seront annulés. L'élève pourra encore les consulter pendant 12 mois."
        confirmLabel="Mettre fin"
        destructive
        onConfirm={() =>
          end.mutateAsync(mentee.id).then(
            () => {
              toast.success("Accompagnement terminé");
              void navigate("/studio/mentoring", { replace: true });
            },
            (e) => toast.error("Action impossible", { description: errorMessage(e) }),
          )
        }
      />
    </>
  );
}
