import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ChevronLeft, EllipsisVertical, Flag, SendHorizontal, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { QueryState } from "@/components/common/QueryState";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ConversationView, MessageView } from "@/data/api";
import { dayKey, fullName } from "@/domain/selectors";
import type { MentoringSide } from "@/domain/types";
import {
  useDeleteMessage,
  useMarkConversationRead,
  useMessages,
  useReportMessage,
  useSendMentoringMessage,
} from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { formatTime, formatWeekday } from "@/lib/format";
import { cn } from "@/lib/utils";

const MAX_LENGTH = 2000;

/** Fil des messages d'un accompagnement, du plus ancien au plus récent, et zone de saisie. */
export function Conversation({
  conversation: c,
  side,
  backTo,
}: {
  conversation: ConversationView;
  side: MentoringSide;
  backTo: string;
}) {
  const query = useMessages(side, c.mentorshipId);
  const { mutate: markRead } = useMarkConversationRead(side);
  const scroller = useRef<HTMLDivElement>(null);
  const [deleting, setDeleting] = useState<MessageView | null>(null);
  const [reporting, setReporting] = useState<MessageView | null>(null);
  const remove = useDeleteMessage(side);
  const name = fullName(side === "tutor" ? c.learner : c.tutor);

  const messages = (query.data?.pages ?? []).flatMap((p) => p.items).reverse();
  const lastId = messages.at(-1)?.id;

  // Nouveau message : le fil descend. Charger des messages plus anciens ne le déplace pas.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [lastId]);

  // Lu dès l'affichage : le compteur de non lus, relu moins souvent, peut être en retard sur le fil.
  const lastReceivedId = messages.filter((m) => m.sender !== side && !m.removedBy).at(-1)?.id;
  const seen = useRef<string>(undefined);
  useEffect(() => {
    if (!lastReceivedId || (seen.current === lastReceivedId && c.unreadCount === 0)) return;
    seen.current = lastReceivedId;
    markRead({ mentorshipId: c.mentorshipId, messageId: lastReceivedId });
  }, [lastReceivedId, c.unreadCount, c.mentorshipId, markRead]);

  return (
    <section
      aria-labelledby="conversation-title"
      className="card-flat flex h-[calc(100dvh-12rem)] min-h-[26rem] min-w-0 flex-col lg:h-[calc(100dvh-20rem)]"
    >
      <header className="flex items-center gap-2 border-b border-border p-4">
        <Button asChild variant="ghost" size="icon" className="-ml-2 lg:hidden">
          <Link to={backTo} aria-label="Toutes les conversations">
            <ChevronLeft aria-hidden="true" />
          </Link>
        </Button>
        <h2 id="conversation-title" className="truncate font-semibold text-foreground">
          {name}
        </h2>
      </header>
      <QueryState query={query} skeleton={<div className="flex-1" aria-busy="true" />}>
        {() => (
          <div
            ref={scroller}
            role="log"
            aria-label={`Messages avec ${name}`}
            // Zone à défilement : le clavier doit pouvoir l'atteindre.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {query.hasNextPage && (
              <div className="mb-4 text-center">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void query.fetchNextPage()}
                >
                  Messages précédents
                </Button>
              </div>
            )}
            {messages.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Aucun message pour l'instant. Écrivez le premier !
              </p>
            ) : (
              <ol className="space-y-3">
                {messages.map((m, i) => {
                  const day = new Date(m.createdAt);
                  const previous = messages.at(i - 1);
                  const newDay = i === 0 || !previous || dayKey(new Date(previous.createdAt)) !== dayKey(day);
                  return (
                    <li key={m.id}>
                      {newDay && (
                        <p className="py-2 text-center text-xs text-muted-foreground first-letter:uppercase">
                          {formatWeekday(day)}
                        </p>
                      )}
                      <Bubble
                        message={m}
                        mine={m.sender === side}
                        author={m.sender === side ? "Vous" : name}
                        onDelete={() => setDeleting(m)}
                        onReport={() => setReporting(m)}
                      />
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </QueryState>
      {c.status === "active" ? (
        <Composer side={side} mentorshipId={c.mentorshipId} name={name} />
      ) : (
        <p className="border-t border-border p-4 text-sm text-muted-foreground">
          Cet accompagnement est terminé : la conversation reste consultable pendant 12 mois.
        </p>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Supprimer ce message ?"
        description={`Son texte disparaît pour vous et pour ${name}. S'il a été signalé, la modération peut encore le lire.`}
        confirmLabel="Supprimer"
        destructive
        onConfirm={() => {
          if (deleting)
            void remove
              .mutateAsync(deleting.id)
              .catch((e: unknown) => toast.error("Suppression impossible", { description: errorMessage(e) }));
          setDeleting(null);
        }}
      />
      {reporting && <ReportDialog side={side} message={reporting} onClose={() => setReporting(null)} />}
    </section>
  );
}

function Bubble({
  message: m,
  mine,
  author,
  onDelete,
  onReport,
}: {
  message: MessageView;
  mine: boolean;
  author: string;
  onDelete: () => void;
  onReport: () => void;
}) {
  const time = formatTime(new Date(m.createdAt));
  return (
    <div className={cn("flex items-end gap-1", mine && "flex-row-reverse")}>
      <div
        className={cn(
          "min-w-0 max-w-[80%] rounded-lg px-3 py-2",
          m.removedBy
            ? "border border-dashed border-border"
            : mine
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground",
        )}
      >
        <span className="sr-only">{author} : </span>
        {m.removedBy ? (
          <p className="text-sm italic text-muted-foreground">
            {m.removedBy === "author" ? "Message supprimé" : "Message retiré par la modération"}
          </p>
        ) : (
          <p className="whitespace-pre-line break-words text-sm">{m.body}</p>
        )}
        <p
          className={cn(
            "mt-1 text-xs",
            mine && !m.removedBy ? "text-primary-foreground" : "text-muted-foreground",
          )}
        >
          <time dateTime={m.createdAt}>{time}</time>
          {m.reported && " · Signalé"}
        </p>
      </div>
      {!m.removedBy && !m.reported && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              aria-label={
                mine ? `Actions pour votre message de ${time}` : `Actions pour le message de ${time}`
              }
            >
              <EllipsisVertical aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align={mine ? "end" : "start"}>
            {mine ? (
              <DropdownMenuItem onSelect={onDelete}>
                <Trash2 aria-hidden="true" />
                Supprimer
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onSelect={onReport}>
                <Flag aria-hidden="true" />
                Signaler
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function Composer({ side, mentorshipId, name }: { side: MentoringSide; mentorshipId: string; name: string }) {
  const [body, setBody] = useState("");
  const send = useSendMentoringMessage(side);
  const empty = body.trim() === "";

  const submit = () => {
    if (empty || send.isPending) return;
    send.mutateAsync({ mentorshipId, body: body.trim() }).then(
      () => setBody(""),
      (e: unknown) => toast.error("Message non envoyé", { description: errorMessage(e) }),
    );
  };

  return (
    <form
      className="border-t border-border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Label htmlFor="message-body" className="sr-only">
        Votre message à {name}
      </Label>
      <div className="flex items-end gap-2">
        <Textarea
          id="message-body"
          rows={2}
          maxLength={MAX_LENGTH}
          value={body}
          readOnly={send.isPending}
          placeholder="Votre message…"
          className="max-h-40 min-h-0 flex-1"
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Button type="submit" disabled={empty || send.isPending}>
          <SendHorizontal aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Envoyer</span>
        </Button>
      </div>
    </form>
  );
}

function ReportDialog({
  side,
  message,
  onClose,
}: {
  side: MentoringSide;
  message: MessageView;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const report = useReportMessage(side);
  const short = reason.trim().length < 5;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Signaler ce message</DialogTitle>
          <DialogDescription>
            Un administrateur lira ce message et votre motif, pas le reste de la conversation. L'auteur ne
            saura pas que vous l'avez signalé, mais il sera prévenu si son message est retiré.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            report.mutateAsync({ messageId: message.id, reason: reason.trim() }).then(
              () => {
                toast.success("Message signalé", {
                  description: "La décision vous sera envoyée.",
                });
                onClose();
              },
              () => undefined, // affichée dans le formulaire
            );
          }}
        >
          <blockquote className="max-h-32 overflow-y-auto whitespace-pre-line break-words border-l-2 border-border pl-3 text-sm text-muted-foreground">
            {message.body}
          </blockquote>
          <div>
            <Label htmlFor="report-reason">Motif</Label>
            <Textarea
              id="report-reason"
              rows={3}
              maxLength={500}
              className="mt-1.5"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex. : propos injurieux, demande déplacée."
            />
          </div>
          <FormError id="report-error" message={report.error ? errorMessage(report.error) : undefined} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" variant="destructive" disabled={short || report.isPending}>
              Signaler
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
