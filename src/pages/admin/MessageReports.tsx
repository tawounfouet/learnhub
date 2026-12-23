import { useState } from "react";
import { toast } from "sonner";
import { Eye, Flag } from "lucide-react";
import { Pill } from "@/components/common/Badges";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { TableSkeleton } from "@/components/common/Skeletons";
import { UserAvatar } from "@/components/common/UserAvatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { MessageReportDetail, ReportState } from "@/data/api";
import { REPORT_STATUS_LABELS } from "@/domain/labels";
import { fullName } from "@/domain/selectors";
import { useMessageReports, useOpenMessageReport, useResolveMessageReport } from "@/hooks/queries";
import { errorMessage } from "@/lib/errors";
import { formatDateTime, formatRelative } from "@/lib/format";

/** Messages d'accompagnement signalés. Le texte s'ouvre un par un, avec une trace au journal d'audit. */
export default function MessageReports() {
  const [opened, setOpened] = useState<MessageReportDetail | null>(null);
  return (
    <>
      <PageHeader
        title="Messages signalés"
        description="Un tuteur ou un élève vous transmet un message reçu. Vous ne voyez que ce message, et chaque lecture est inscrite au journal d'audit."
      />
      <Tabs defaultValue="open">
        <TabsList>
          <TabsTrigger value="open">À traiter</TabsTrigger>
          <TabsTrigger value="resolved">Traités</TabsTrigger>
        </TabsList>
        <TabsContent value="open" className="mt-6">
          <ReportList state="open" onOpen={setOpened} />
        </TabsContent>
        <TabsContent value="resolved" className="mt-6">
          <ReportList state="resolved" onOpen={setOpened} />
        </TabsContent>
      </Tabs>
      {opened && <ReportDialog report={opened} onClose={() => setOpened(null)} />}
    </>
  );
}

function ReportList({
  state,
  onOpen,
}: {
  state: ReportState;
  onOpen: (report: MessageReportDetail) => void;
}) {
  const query = useMessageReports(state);
  const open = useOpenMessageReport();
  return (
    <QueryState query={query} skeleton={<TableSkeleton rows={3} />}>
      {(reports) =>
        reports.length === 0 ? (
          <div className="card-flat">
            <EmptyState
              icon={Flag}
              title={state === "open" ? "Aucun signalement à traiter" : "Aucun signalement traité"}
            />
          </div>
        ) : (
          <ul className="space-y-4">
            {reports.map((r) => (
              <li key={r.id} className="card-flat flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
                <UserAvatar user={r.author} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <span className="font-medium text-foreground">Message de {fullName(r.author)}</span>
                    {r.status !== "open" && (
                      <Pill tone={r.status === "removed" ? "warning" : "neutral"}>
                        {REPORT_STATUS_LABELS[r.status]}
                      </Pill>
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Signalé par {fullName(r.reporter)}, {formatRelative(r.createdAt)}
                  </p>
                  <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground">
                    Motif : {r.reason}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={open.isPending}
                  onClick={() =>
                    void open
                      .mutateAsync(r.id)
                      .then(onOpen, (e: unknown) =>
                        toast.error("Lecture impossible", { description: errorMessage(e) }),
                      )
                  }
                >
                  <Eye aria-hidden="true" />
                  Lire le message
                  <span className="sr-only"> de {fullName(r.author)}</span>
                </Button>
              </li>
            ))}
          </ul>
        )
      }
    </QueryState>
  );
}

function ReportDialog({ report: r, onClose }: { report: MessageReportDetail; onClose: () => void }) {
  const resolve = useResolveMessageReport();
  const decide = (decision: "removed" | "dismissed") =>
    void resolve.mutateAsync({ reportId: r.id, decision }).then(
      () => {
        toast.success(REPORT_STATUS_LABELS[decision], {
          description: `Votre décision est envoyée à ${fullName(r.reporter)}.`,
        });
        onClose();
      },
      (e: unknown) => toast.error("Action impossible", { description: errorMessage(e) }),
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Message de {fullName(r.author)}</DialogTitle>
          <DialogDescription>
            Envoyé à {fullName(r.reporter)} le {formatDateTime(r.messageSentAt)}
          </DialogDescription>
        </DialogHeader>
        <blockquote className="whitespace-pre-line break-words rounded-md bg-muted p-4 text-sm text-foreground">
          {r.messageBody}
        </blockquote>
        <p className="text-sm text-muted-foreground">Motif du signalement : {r.reason}</p>
        {r.messageRemovedBy === "author" && (
          <p className="text-sm text-muted-foreground">L'auteur a depuis supprimé ce message.</p>
        )}
        {r.status === "open" ? (
          <DialogFooter>
            <Button variant="outline" disabled={resolve.isPending} onClick={() => decide("dismissed")}>
              Classer sans suite
            </Button>
            <Button variant="destructive" disabled={resolve.isPending} onClick={() => decide("removed")}>
              Retirer le message
            </Button>
          </DialogFooter>
        ) : (
          <p className="text-sm text-foreground">Décision : {REPORT_STATUS_LABELS[r.status]}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
