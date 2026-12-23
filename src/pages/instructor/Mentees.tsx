import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { Handshake, UserPlus } from "lucide-react";
import { Pill } from "@/components/common/Badges";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { ProgressBar } from "@/components/common/ProgressBar";
import { QueryState } from "@/components/common/QueryState";
import { UserAvatar } from "@/components/common/UserAvatar";
import { MentoringTabs } from "@/components/mentoring/MentoringTabs";
import { FormError } from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { MenteeView } from "@/data/api";
import { fullName } from "@/domain/selectors";
import { useEndMentorship, useInstructorStudents, useMentees, useProposeMentorship } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { formatDate, formatRelative, NBSP, plural } from "@/lib/format";

export default function Mentees() {
  const query = useMentees();
  // « Proposer un accompagnement » depuis la liste des apprenants : `?propose=<apprenant>`.
  const [params, setParams] = useSearchParams();
  const proposed = params.get("propose");
  const [withdrawing, setWithdrawing] = useState<MenteeView | null>(null);
  const end = useEndMentorship("tutor");
  const propose = () => setParams({ propose: "" });

  return (
    <>
      <PageHeader
        title="Accompagnement"
        description="Suivez de près quelques apprenants : un objectif, des devoirs, vos retours."
        actions={
          <Button onClick={propose}>
            <UserPlus aria-hidden="true" />
            Proposer un accompagnement
          </Button>
        }
      />
      <MentoringTabs side="tutor" />
      <QueryState query={query}>
        {(mentees) => {
          const active = mentees.filter((m) => m.status === "active");
          const pending = mentees.filter((m) => m.status === "pending");
          if (mentees.length === 0)
            return (
              <div className="card-flat">
                <EmptyState
                  icon={Handshake}
                  title="Vous n'accompagnez personne pour l'instant"
                  description="Proposez un suivi à un apprenant inscrit à l'un de vos cours. Il commence dès que la personne accepte."
                />
              </div>
            );
          return (
            <div className="space-y-8">
              {active.length > 0 && (
                <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-label="Élèves accompagnés">
                  {active.map((m) => (
                    <MenteeCard key={m.id} mentee={m} />
                  ))}
                </ul>
              )}
              {pending.length > 0 && (
                <section aria-labelledby="pending-title">
                  <h2 id="pending-title" className="mb-3 font-semibold text-foreground">
                    En attente de réponse
                  </h2>
                  <ul className="card-flat divide-y divide-border">
                    {pending.map((m) => (
                      <li key={m.id} className="flex items-center gap-3 p-4">
                        <UserAvatar user={m.learner} size="sm" />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-foreground">{fullName(m.learner)}</p>
                          <p className="text-sm text-muted-foreground">
                            Proposé le {formatDate(m.createdAt)}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Retirer la proposition faite à ${fullName(m.learner)}`}
                          onClick={() => setWithdrawing(m)}
                        >
                          Retirer
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          );
        }}
      </QueryState>

      {proposed !== null && (
        <ProposeDialog
          initialLearner={proposed}
          taken={(query.data ?? []).map((m) => m.learner.id)}
          onClose={() => setParams({}, { replace: true })}
        />
      )}
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => !open && setWithdrawing(null)}
        title="Retirer cette proposition ?"
        description={`${withdrawing ? fullName(withdrawing.learner) : ""} ne pourra plus l'accepter.`}
        confirmLabel="Retirer"
        destructive
        onConfirm={() =>
          withdrawing &&
          end.mutate(withdrawing.id, {
            onSuccess: () => toast.success("Proposition retirée"),
            onError: (e) => toast.error("Action impossible", { description: errorMessage(e) }),
          })
        }
      />
    </>
  );
}

function MenteeCard({ mentee: m }: { mentee: MenteeView }) {
  const { open, toReview, overdue } = m.assignments;
  return (
    <li className="card-flat relative flex min-w-0 flex-col p-5 hover:border-primary/50">
      <div className="flex items-start gap-3">
        <UserAvatar user={m.learner} />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-foreground">
            <Link
              to={`/studio/mentoring/${m.id}`}
              className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {fullName(m.learner)}
            </Link>
          </h2>
          <p className="text-sm text-muted-foreground">
            {m.lastActivityAt ? `Actif ${formatRelative(m.lastActivityAt)}` : "Pas encore d'activité"}
          </p>
        </div>
      </div>
      {m.goal && <p className="mt-3 break-words text-sm text-foreground">{m.goal}</p>}
      <ul className="mt-4 space-y-2">
        {m.courses.map((c) => (
          <li key={c.id}>
            <div className="mb-1 flex justify-between gap-3 text-sm">
              <span className="truncate text-muted-foreground">{c.title}</span>
              <span className="tabular-nums text-foreground">
                {c.progress}
                {NBSP}%
              </span>
            </div>
            <ProgressBar
              value={c.progress}
              size="sm"
              label={`Progression de ${fullName(m.learner)} dans ${c.title}`}
            />
          </li>
        ))}
      </ul>
      <div className="mt-auto flex flex-wrap gap-2 pt-4">
        {toReview > 0 && <Pill tone="primary">{toReview} à corriger</Pill>}
        {overdue > 0 && <Pill tone="danger">{overdue} en retard</Pill>}
        {(open > 0 || toReview === 0) && (
          <Pill>
            {open > 0 ? plural(open, "devoir en cours", "devoirs en cours") : "Aucun devoir en cours"}
          </Pill>
        )}
      </div>
    </li>
  );
}

function ProposeDialog({
  initialLearner,
  taken,
  onClose,
}: {
  initialLearner: string;
  taken: string[];
  onClose: () => void;
}) {
  const students = useInstructorStudents();
  const [learnerId, setLearnerId] = useState(initialLearner);
  const [goal, setGoal] = useState("");
  const propose = useProposeMentorship();
  // Une ligne par inscription : une personne inscrite à deux cours n'apparaît qu'une fois.
  const learners = Array.from(new Map((students.data ?? []).map((r) => [r.user.id, r.user])).values())
    .filter((u) => u.role === "learner" && !taken.includes(u.id))
    .sort((a, b) => fullName(a).localeCompare(fullName(b), "fr"));
  const selected = learners.find((u) => u.id === learnerId);
  // Arrivée depuis la liste des apprenants, pour une personne déjà suivie ou sollicitée.
  const already = taken.includes(learnerId)
    ? students.data?.find((r) => r.user.id === learnerId)?.user
    : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Proposer un accompagnement</DialogTitle>
          <DialogDescription>
            La personne doit accepter et confirmer qu'elle est majeure avant de commencer.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!selected) return;
            propose.mutate(
              { learnerId: selected.id, goal },
              {
                onSuccess: () => {
                  toast.success("Proposition envoyée", {
                    description: `Une notification part vers ${fullName(selected)}.`,
                  });
                  onClose();
                },
              },
            );
          }}
        >
          <div>
            <Label htmlFor="propose-learner">Apprenant</Label>
            <Select value={selected?.id ?? ""} onValueChange={setLearnerId} disabled={!learners.length}>
              <SelectTrigger id="propose-learner" className="mt-1.5">
                <SelectValue
                  placeholder={
                    students.isPending
                      ? "Chargement…"
                      : learners.length
                        ? "Choisir un apprenant"
                        : "Aucun apprenant disponible"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {learners.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {fullName(u)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {already && !propose.isSuccess && (
              <p className="mt-1.5 text-sm text-muted-foreground">
                Vous accompagnez déjà {fullName(already)}, ou votre proposition attend sa réponse.
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="propose-goal">Objectif (facultatif)</Label>
            <Input
              id="propose-goal"
              className="mt-1.5"
              maxLength={200}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="Terminer le cours et réaliser un premier projet"
            />
          </div>
          <FormError
            id="propose-error"
            message={
              students.isError
                ? errorMessage(students.error)
                : propose.isError
                  ? errorMessage(propose.error)
                  : undefined
            }
          />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={!selected || propose.isPending}>
              {propose.isPending ? "Envoi…" : "Envoyer la proposition"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
