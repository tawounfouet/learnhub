import { useState } from "react";
import { toast } from "sonner";
import { Handshake, ListChecks } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { UserAvatar } from "@/components/common/UserAvatar";
import { MentoringTabs } from "@/components/mentoring/MentoringTabs";
import { AssignmentGroup, FormError } from "@/components/mentoring/parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { AssignmentView, MentorshipView } from "@/data/api";
import { byDueDate, fullName } from "@/domain/selectors";
import { useAcceptMentorship, useEndMentorship, useMentorships, useMyAssignments } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { formatDate } from "@/lib/format";

function Person({ link, detail }: { link: MentorshipView; detail: string }) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <UserAvatar user={link.tutor} />
      <div className="min-w-0">
        <p className="font-medium text-foreground">{fullName(link.tutor)}</p>
        <p className="text-sm text-muted-foreground">{detail}</p>
        {link.goal && <p className="mt-1 break-words text-sm text-foreground">Objectif : {link.goal}</p>}
      </div>
    </div>
  );
}

export default function Mentoring() {
  const links = useMentorships();
  const assignments = useMyAssignments();
  const [accepting, setAccepting] = useState<MentorshipView | null>(null);
  const [ending, setEnding] = useState<MentorshipView | null>(null);
  const end = useEndMentorship("learner");
  const refusing = ending?.status === "pending";

  const confirmEnd = () => {
    if (!ending) return;
    end.mutate(ending.id, {
      onSuccess: () => toast.success(refusing ? "Proposition refusée" : "Accompagnement terminé"),
      onError: (e) => toast.error("Action impossible", { description: errorMessage(e) }),
    });
  };

  return (
    <>
      <PageHeader
        title="Mon accompagnement"
        description="Votre tuteur, vos devoirs et ses retours, au même endroit."
      />
      <MentoringTabs side="learner" />
      <QueryState query={links}>
        {(all) => {
          const pending = all.filter((m) => m.status === "pending");
          const active = all.filter((m) => m.status === "active");
          const ended = all.filter((m) => m.status === "ended");
          if (all.length === 0)
            return (
              <div className="card-flat">
                <EmptyState
                  icon={Handshake}
                  title="Aucun accompagnement pour l'instant"
                  description="Le formateur de l'un de vos cours peut vous proposer un suivi personnel. Sa proposition s'affichera ici."
                />
              </div>
            );
          return (
            <div className="space-y-8">
              {pending.length > 0 && (
                <section aria-label="Propositions" className="space-y-3">
                  {pending.map((m) => (
                    <div
                      key={m.id}
                      className="card-flat flex flex-col gap-4 border-primary/40 bg-accent/30 p-5 sm:flex-row sm:items-center"
                    >
                      <Person link={m} detail="vous propose un accompagnement" />
                      <div className="flex gap-2">
                        <Button variant="outline" onClick={() => setEnding(m)}>
                          Refuser
                        </Button>
                        <Button onClick={() => setAccepting(m)}>Accepter</Button>
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {active.length > 0 && (
                <section aria-label="Tuteurs" className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {active.map((m) => (
                    <div key={m.id} className="card-flat flex flex-col gap-3 p-5 sm:flex-row sm:items-start">
                      <Person
                        link={m}
                        detail={`Vous accompagne depuis le ${formatDate(m.acceptedAt ?? m.createdAt)}`}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="self-start"
                        aria-label={`Mettre fin à l'accompagnement avec ${fullName(m.tutor)}`}
                        onClick={() => setEnding(m)}
                      >
                        Mettre fin
                      </Button>
                    </div>
                  ))}
                </section>
              )}

              <QueryState query={assignments}>
                {(items) => <Assignments items={items} hasTutor={active.length > 0} links={all} />}
              </QueryState>

              {ended.length > 0 && (
                <section aria-labelledby="ended-title">
                  <h2 id="ended-title" className="mb-1 font-semibold text-foreground">
                    Accompagnements terminés
                  </h2>
                  <p className="mb-3 text-sm text-muted-foreground">
                    Leurs devoirs restent consultables pendant 12 mois, puis sont effacés.
                  </p>
                  <ul className="card-flat divide-y divide-border">
                    {ended.map((m) => (
                      <li key={m.id} className="flex p-4">
                        <Person link={m} detail={`Terminé le ${formatDate(m.endedAt ?? m.createdAt)}`} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          );
        }}
      </QueryState>

      {accepting && <AcceptDialog link={accepting} onClose={() => setAccepting(null)} />}
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => !open && setEnding(null)}
        title={refusing ? "Refuser cette proposition ?" : "Mettre fin à l'accompagnement ?"}
        description={
          refusing
            ? "Le formateur sera prévenu et ne pourra pas vous reproposer un accompagnement pendant 30 jours."
            : "Votre tuteur n'aura plus accès à vos devoirs, et vos rendez-vous à venir seront annulés. Vous pourrez encore les consulter pendant 12 mois."
        }
        confirmLabel={refusing ? "Refuser" : "Mettre fin"}
        destructive
        onConfirm={confirmEnd}
      />
    </>
  );
}

function Assignments({
  items,
  hasTutor,
  links,
}: {
  items: AssignmentView[];
  hasTutor: boolean;
  links: MentorshipView[];
}) {
  const readOnly = new Set(links.filter((m) => m.status === "ended").map((m) => m.id));
  const live = items.filter((a) => !readOnly.has(a.mentorshipId));
  const to = (a: AssignmentView) => `/mentoring/${a.id}`;
  const person = (a: AssignmentView) => fullName(a.tutor);
  if (items.length === 0)
    return hasTutor ? (
      <div className="card-flat">
        <EmptyState
          icon={ListChecks}
          title="Aucun devoir pour l'instant"
          description="Les devoirs confiés par votre tuteur apparaîtront ici."
        />
      </div>
    ) : null;
  return (
    <div className="space-y-6">
      <AssignmentGroup
        title="À faire"
        items={live.filter((a) => a.status === "todo" || a.status === "changes_requested").sort(byDueDate)}
        to={to}
        person={person}
      />
      <AssignmentGroup
        title="En attente de correction"
        items={live.filter((a) => a.status === "submitted")}
        to={to}
        person={person}
      />
      <AssignmentGroup
        title="Terminés"
        items={live.filter((a) => a.status === "done")}
        to={to}
        person={person}
      />
      <AssignmentGroup
        title="Anciens devoirs"
        items={items.filter((a) => readOnly.has(a.mentorshipId))}
        to={to}
        person={person}
      />
    </div>
  );
}

function AcceptDialog({ link, onClose }: { link: MentorshipView; onClose: () => void }) {
  const [adult, setAdult] = useState(false);
  const accept = useAcceptMentorship();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Accepter l'accompagnement de {fullName(link.tutor)} ?</DialogTitle>
          <DialogDescription>
            Votre tuteur verra votre progression dans ses cours et les travaux que vous lui rendez. Vous
            pouvez arrêter à tout moment.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            accept.mutate(
              { mentorshipId: link.id, adultConfirmed: adult },
              {
                onSuccess: () => {
                  toast.success("Accompagnement accepté");
                  onClose();
                },
              },
            );
          }}
        >
          <div className="flex items-start gap-3 rounded-lg bg-secondary/50 p-4">
            <Checkbox
              id="adult"
              className="mt-0.5"
              checked={adult}
              onCheckedChange={(v) => setAdult(v === true)}
              aria-describedby="adult-hint"
            />
            <div>
              <Label htmlFor="adult">J'ai 18 ans ou plus</Label>
              <p id="adult-hint" className="mt-1 text-sm text-muted-foreground">
                L'accompagnement est réservé aux adultes.
              </p>
            </div>
          </div>
          <FormError id="accept-error" message={accept.isError ? errorMessage(accept.error) : undefined} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={!adult || accept.isPending}>
              {accept.isPending ? "Enregistrement…" : "Accepter"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
