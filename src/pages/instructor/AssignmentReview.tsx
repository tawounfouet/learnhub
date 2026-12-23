import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { UnsavedChangesGuard } from "@/components/common/UnsavedChangesGuard";
import {
  AssignmentStatusBadge,
  DueDate,
  FormError,
  Instructions,
  SubmissionHistory,
} from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AssignmentDetailView } from "@/data/api";
import { fullName } from "@/domain/selectors";
import type { SubmissionDecision } from "@/domain/types";
import { useDeleteAssignment, useGivenAssignment, useReviewAssignment } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { AssignmentDialog } from "./AssignmentDialog";

export default function AssignmentReview() {
  const { assignmentId = "" } = useParams();
  const query = useGivenAssignment(assignmentId);
  return <QueryState query={query}>{(a) => <Assignment assignment={a} />}</QueryState>;
}

function Assignment({ assignment: a }: { assignment: AssignmentDetailView }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteAssignment();
  const navigate = useNavigate();
  const learner = fullName(a.learner);
  const back = `/studio/mentoring/${a.mentorshipId}`;
  const open = a.status === "todo" || a.status === "changes_requested";

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        breadcrumbs={[
          { label: "Accompagnement", to: "/studio/mentoring" },
          { label: learner, to: back },
          { label: a.title },
        ]}
        title={a.title}
        description={
          <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span>Confié à {learner}</span>
            <DueDate assignment={a} />
            <AssignmentStatusBadge status={a.status} />
          </span>
        }
        actions={
          open && (
            <>
              <Button variant="outline" onClick={() => setEditing(true)}>
                <Pencil aria-hidden="true" />
                Modifier
              </Button>
              {a.submissions.length === 0 && (
                <Button variant="outline" onClick={() => setDeleting(true)}>
                  <Trash2 aria-hidden="true" />
                  Supprimer
                </Button>
              )}
            </>
          )
        }
      />
      <div className="space-y-6">
        <Instructions assignment={a} />
        <SubmissionHistory assignment={a} learnerName={learner} tutorName="Vous" />
        {a.status === "submitted" ? (
          <ReviewForm assignment={a} />
        ) : open ? (
          <p className="rounded-lg bg-secondary p-4 text-sm text-muted-foreground">
            {a.kind === "check"
              ? `${a.learner.firstName} cochera ce devoir une fois terminé.`
              : `Vous recevrez une notification dès que ${a.learner.firstName} aura rendu son travail.`}
          </p>
        ) : null}
      </div>

      {editing && (
        <AssignmentDialog
          mentorshipId={a.mentorshipId}
          learnerName={learner}
          assignment={a}
          onClose={() => setEditing(false)}
        />
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Supprimer ce devoir ?"
        description={`« ${a.title} » disparaîtra aussi de la liste de ${a.learner.firstName}.`}
        confirmLabel="Supprimer"
        destructive
        onConfirm={() =>
          remove.mutateAsync(a.id).then(
            () => {
              toast.success("Devoir supprimé");
              void navigate(back, { replace: true });
            },
            (e) => toast.error("Suppression impossible", { description: errorMessage(e) }),
          )
        }
      />
    </div>
  );
}

function ReviewForm({ assignment }: { assignment: AssignmentDetailView }) {
  const [feedback, setFeedback] = useState("");
  const [missing, setMissing] = useState(false);
  const review = useReviewAssignment();
  const send = (decision: SubmissionDecision) => {
    const needsFeedback = decision === "changes_requested" && !feedback.trim();
    setMissing(needsFeedback);
    if (needsFeedback) {
      document.getElementById("review-feedback")?.focus();
      return;
    }
    review.mutateAsync({ assignmentId: assignment.id, decision, feedback }).then(
      () => toast.success(decision === "approved" ? "Travail validé" : "Reprise demandée"),
      () => undefined /* affichée par le formulaire */,
    );
  };
  return (
    <form
      className="card-flat space-y-4 p-5 sm:p-6"
      aria-labelledby="review-title"
      onSubmit={(e) => {
        e.preventDefault();
        send("approved");
      }}
    >
      <UnsavedChangesGuard when={feedback.trim() !== "" && !review.isSuccess} />
      <h2 id="review-title" className="font-semibold text-foreground">
        Votre correction
      </h2>
      <div>
        <Label htmlFor="review-feedback">Retour à {assignment.learner.firstName}</Label>
        <Textarea
          id="review-feedback"
          className="mt-1.5"
          rows={5}
          maxLength={5000}
          value={feedback}
          onChange={(e) => {
            setFeedback(e.target.value);
            setMissing(false);
          }}
          aria-invalid={missing}
          aria-describedby={missing ? "review-feedback-error" : undefined}
        />
        <FormError
          id="review-feedback-error"
          message={missing ? "Expliquez ce qu'il faut reprendre." : undefined}
        />
      </div>
      <FormError id="review-error" message={review.isError ? errorMessage(review.error) : undefined} />
      <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          disabled={review.isPending}
          onClick={() => send("changes_requested")}
        >
          Demander une reprise
        </Button>
        <Button type="submit" disabled={review.isPending}>
          Valider le travail
        </Button>
      </div>
    </form>
  );
}
