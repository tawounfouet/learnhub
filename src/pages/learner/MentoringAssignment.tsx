import { useState } from "react";
import { useParams } from "react-router";
import { toast } from "sonner";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AssignmentDetailView } from "@/data/api";
import { fullName } from "@/domain/selectors";
import { useCheckAssignment, useMentorships, useMyAssignment, useSubmitAssignment } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";

export default function MentoringAssignment() {
  const { assignmentId = "" } = useParams();
  const query = useMyAssignment(assignmentId);
  const links = useMentorships();
  return (
    <QueryState query={query}>
      {(a) => {
        const ended = links.data?.find((m) => m.id === a.mentorshipId)?.status === "ended";
        const open = a.status === "todo" || a.status === "changes_requested";
        return (
          <div className="mx-auto max-w-3xl">
            <PageHeader
              breadcrumbs={[{ label: "Mon accompagnement", to: "/mentoring" }, { label: a.title }]}
              title={a.title}
              description={
                <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                  <span>Confié par {fullName(a.tutor)}</span>
                  <DueDate assignment={a} />
                  <AssignmentStatusBadge status={a.status} />
                </span>
              }
            />
            <div className="space-y-6">
              <Instructions assignment={a} />
              <SubmissionHistory assignment={a} learnerName="Vous" tutorName={fullName(a.tutor)} />
              {ended ? (
                <p className="rounded-lg bg-secondary p-4 text-sm text-muted-foreground">
                  Cet accompagnement est terminé : le devoir est en lecture seule.
                </p>
              ) : a.kind === "check" ? (
                <CheckCard assignment={a} />
              ) : open ? (
                <SubmitForm assignment={a} />
              ) : a.status === "submitted" ? (
                <p className="rounded-lg bg-secondary p-4 text-sm text-muted-foreground">
                  Travail rendu. Vous recevrez une notification dès que {a.tutor.firstName} l'aura corrigé.
                </p>
              ) : null}
            </div>
          </div>
        );
      }}
    </QueryState>
  );
}

function CheckCard({ assignment }: { assignment: AssignmentDetailView }) {
  const check = useCheckAssignment();
  return (
    <div className="card-flat flex items-center gap-3 p-5">
      <Checkbox
        id="assignment-done"
        className="h-5 w-5"
        checked={assignment.status === "done"}
        disabled={check.isPending}
        onCheckedChange={(v) =>
          check.mutate(
            { assignmentId: assignment.id, completed: v === true },
            {
              onSuccess: () => toast.success(v === true ? "Devoir terminé" : "Devoir à refaire"),
              onError: (e) => toast.error("Enregistrement impossible", { description: errorMessage(e) }),
            },
          )
        }
      />
      <Label htmlFor="assignment-done" className="text-base">
        J'ai terminé ce devoir
      </Label>
    </div>
  );
}

function SubmitForm({ assignment }: { assignment: AssignmentDetailView }) {
  const [body, setBody] = useState("");
  const [link, setLink] = useState("");
  const submit = useSubmitAssignment();
  const again = assignment.status === "changes_requested";
  const badLink = link.trim() !== "" && !/^https:\/\/\S+$/.test(link.trim());
  return (
    <form
      className="card-flat space-y-4 p-5 sm:p-6"
      aria-labelledby="submit-title"
      onSubmit={(e) => {
        e.preventDefault();
        if (badLink) return;
        submit.mutateAsync({ assignmentId: assignment.id, body, link }).then(
          () =>
            toast.success("Travail rendu", {
              description: `Une notification part vers ${fullName(assignment.tutor)}.`,
            }),
          () => undefined /* affichée par le formulaire */,
        );
      }}
    >
      <UnsavedChangesGuard when={(body.trim() !== "" || link.trim() !== "") && !submit.isSuccess} />
      <h2 id="submit-title" className="font-semibold text-foreground">
        {again ? "Rendre une nouvelle version" : "Rendre votre travail"}
      </h2>
      <div>
        <Label htmlFor="submission-body">Votre travail</Label>
        <Textarea
          id="submission-body"
          className="mt-1.5"
          rows={8}
          maxLength={5000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="submission-link">Lien (facultatif)</Label>
        <Input
          id="submission-link"
          type="text"
          inputMode="url"
          className="mt-1.5"
          placeholder="https://"
          maxLength={2000}
          value={link}
          onChange={(e) => setLink(e.target.value)}
          aria-invalid={badLink}
          aria-describedby={badLink ? "submission-link-error" : "submission-link-hint"}
        />
        {badLink ? (
          <FormError id="submission-link-error" message="L'adresse doit commencer par https://." />
        ) : (
          <p id="submission-link-hint" className="mt-1.5 text-sm text-muted-foreground">
            Un document partagé ou un dépôt de code, par exemple. Vérifiez que votre tuteur peut l'ouvrir.
          </p>
        )}
      </div>
      <FormError id="submission-error" message={submit.isError ? errorMessage(submit.error) : undefined} />
      <Button type="submit" disabled={!body.trim() || badLink || submit.isPending}>
        {submit.isPending ? "Envoi…" : "Rendre"}
      </Button>
    </form>
  );
}
