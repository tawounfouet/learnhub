import { useState } from "react";
import { toast } from "sonner";
import { CalendarPlus, EllipsisVertical, Link2, Video, X } from "lucide-react";
import { Pill } from "@/components/common/Badges";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AppointmentView } from "@/data/api";
import { APPOINTMENT_STATE_LABELS } from "@/domain/labels";
import { appointmentEnd, appointmentState, fullName, type AppointmentState } from "@/domain/selectors";
import type { MentoringSide } from "@/domain/types";
import { useAnswerAppointment, useCancelAppointment } from "@/hooks/queries";
import { downloadFile } from "@/lib/download";
import { errorMessage } from "@/lib/errors";
import { formatDuration, formatTime, formatWeekday } from "@/lib/format";
import { toIcs } from "@/lib/ics";
import { cn } from "@/lib/utils";
import { MeetingUrlDialog } from "./AppointmentDialogs";

const STATE_TONES: Record<AppointmentState, "neutral" | "primary" | "success" | "warning"> = {
  to_answer: "warning",
  waiting: "neutral",
  unanswered: "neutral",
  confirmed: "success",
  declined: "neutral",
  cancelled: "neutral",
};

/** Un rendez-vous et ce que la personne peut en faire. */
export function AppointmentItem({
  appointment: a,
  side,
  showDay = false,
}: {
  appointment: AppointmentView;
  side: MentoringSide;
  /** Jour affiché : hors de l'agenda, où la ligne n'est pas sous un titre de journée. */
  showDay?: boolean;
}) {
  const now = new Date();
  const start = new Date(a.startsAt);
  const end = appointmentEnd(a);
  const state = appointmentState(a, side, now);
  const other = fullName(side === "tutor" ? a.learner : a.tutor);
  const over = state === "declined" || state === "cancelled" || state === "unanswered";
  const upcoming = !over && start > now;
  const live = !over && end > now;
  const [editingUrl, setEditingUrl] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const answer = useAnswerAppointment(side);
  const cancel = useCancelAppointment(side);
  const fail = (e: unknown) => toast.error("Action impossible", { description: errorMessage(e) });

  const reply = (accepted: boolean) =>
    answer
      .mutateAsync({ appointmentId: a.id, accepted })
      .then(() => toast.success(accepted ? "Rendez-vous confirmé" : "Rendez-vous décliné"), fail);

  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 gap-4">
        <p className={cn("w-14 shrink-0 tabular-nums", over && "text-muted-foreground")}>
          <time dateTime={a.startsAt} className="font-semibold">
            {formatTime(start)}
          </time>
          <span className="block text-sm text-muted-foreground">{formatDuration(a.durationMinutes)}</span>
        </p>
        <div className="min-w-0">
          <p className={cn("break-words font-medium text-foreground", over && "text-muted-foreground")}>
            {a.title}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {showDay && <span className="first-letter:uppercase">{formatWeekday(start)}</span>}
            <span>Avec {other}</span>
            <Pill tone={STATE_TONES[state]}>{APPOINTMENT_STATE_LABELS[state]}</Pill>
          </p>
        </div>
      </div>

      {live && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[4.5rem] sm:pl-0">
          {state === "to_answer" && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={answer.isPending}
                aria-label={`Décliner « ${a.title} »`}
                onClick={() => void reply(false)}
              >
                Décliner
              </Button>
              <Button
                size="sm"
                disabled={answer.isPending}
                aria-label={`Confirmer « ${a.title} »`}
                onClick={() => void reply(true)}
              >
                Confirmer
              </Button>
            </>
          )}
          {state === "confirmed" && a.meetingUrl && (
            <Button asChild size="sm" variant="outline">
              <a href={a.meetingUrl} target="_blank" rel="noopener noreferrer nofollow">
                <Video aria-hidden="true" />
                Rejoindre
                <span className="sr-only"> « {a.title} » (nouvel onglet)</span>
              </a>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={`Actions pour « ${a.title} »`}>
                <EllipsisVertical aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() =>
                  downloadFile(
                    "rendez-vous.ics",
                    [
                      toIcs({
                        id: a.id,
                        title: `${a.title} (${other})`,
                        description:
                          state === "confirmed" ? undefined : "Rendez-vous proposé, pas encore confirmé.",
                        url: a.meetingUrl,
                        start,
                        end,
                      }),
                    ],
                    "text/calendar;charset=utf-8",
                  )
                }
              >
                <CalendarPlus aria-hidden="true" />
                Ajouter à mon agenda (.ics)
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setEditingUrl(true)}>
                <Link2 aria-hidden="true" />
                {a.meetingUrl ? "Modifier le lien de visio" : "Ajouter un lien de visio"}
              </DropdownMenuItem>
              {upcoming && state !== "to_answer" && (
                <DropdownMenuItem onSelect={() => setCancelling(true)}>
                  <X aria-hidden="true" />
                  {state === "waiting" ? "Retirer la proposition" : "Annuler le rendez-vous"}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {editingUrl && <MeetingUrlDialog side={side} appointment={a} onClose={() => setEditingUrl(false)} />}
      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title={state === "waiting" ? "Retirer cette proposition ?" : "Annuler ce rendez-vous ?"}
        description={`${other} recevra une notification. Pour changer d'horaire, proposez ensuite un nouveau rendez-vous.`}
        confirmLabel={state === "waiting" ? "Retirer la proposition" : "Annuler le rendez-vous"}
        cancelLabel="Garder"
        destructive
        onConfirm={() => void cancel.mutateAsync(a.id).then(() => toast.success("Rendez-vous annulé"), fail)}
      />
    </li>
  );
}
