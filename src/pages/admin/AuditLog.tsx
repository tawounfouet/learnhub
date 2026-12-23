import { useState } from "react";
import { ScrollText } from "lucide-react";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorState } from "@/components/common/ErrorState";
import { TableSkeleton } from "@/components/common/Skeletons";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuditLog } from "@/hooks/queries";
import type { AuditEntryView } from "@/data/api";
import { COURSE_STATUS_LABELS, ROLE_LABELS } from "@/domain/labels";
import { fullName } from "@/domain/selectors";
import type { CourseStatus, Role } from "@/domain/types";
import { formatDate } from "@/lib/format";

const ACTION_LABELS: Record<string, string> = {
  "course.publish": "Cours publié",
  "course.reject": "Cours refusé",
  "course.unpublish": "Cours dépublié",
  "course.approve_revision": "Revue validée",
  "user.create": "Compte créé",
  "user.role": "Rôle modifié",
  "user.suspend": "Compte suspendu",
  "user.reactivate": "Compte réactivé",
  "review.hide": "Avis masqué",
  "review.show": "Avis réaffiché",
  "message.view": "Message signalé lu",
  "message.remove": "Message signalé retiré",
  "message.dismiss": "Signalement classé sans suite",
  "payment.refund": "Remboursement demandé",
  "payment.refunded": "Paiement remboursé",
  "course.edit": "Cours modifié par un admin",
  "course.archive": "Cours archivé",
  "course.unarchive": "Cours désarchivé",
  "course.schedule": "Publication replanifiée",
  "course.unschedule": "Planification annulée",
  "course.trash": "Cours mis à la corbeille",
  "course.restore": "Cours restauré",
  "course.delete": "Cours supprimé",
  "backoffice.view": "Fiche consultée (back-office)",
};

/** Tables du back-office sans libellé dans l'admin du produit. */
const BACKOFFICE_TARGETS: Record<string, string> = {
  sessions: "Session",
  enrollments: "Inscription",
  certificates: "Certificat",
  comments: "Commentaire",
  notification_outbox: "E-mail en file",
};

const TYPES = [
  { value: "all", label: "Toutes les actions" },
  { value: "course", label: "Cours" },
  { value: "user", label: "Comptes" },
  { value: "review", label: "Avis" },
  { value: "message_report", label: "Messages signalés" },
  { value: "payment", label: "Paiements" },
] as const;

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

function label(value: unknown, kind: "status" | "role"): string {
  if (typeof value !== "string") return String(value);
  if (kind === "status") return COURSE_STATUS_LABELS[value as CourseStatus] ?? value;
  return ROLE_LABELS[value as Role] ?? value;
}

/** Détails lisibles : avant → après, motif. */
function describe(entry: AuditEntryView): string {
  const d = entry.details;
  const parts: string[] = [];
  const kind = entry.action === "user.role" ? "role" : "status";
  if (d.before !== undefined && d.after !== undefined && d.before !== d.after)
    parts.push(`${label(d.before, kind)} → ${label(d.after, kind)}`);
  else if (entry.action === "user.create" && d.role !== undefined) parts.push(label(d.role, "role"));
  const why = d.note ?? d.reason;
  if (typeof why === "string") parts.push(`motif : ${why}`);
  if (Array.isArray(d.youtube_videos))
    parts.push(`${d.youtube_videos.length} vidéo(s) YouTube renseignée(s)`);
  return parts.join(" · ");
}

export default function AuditLog() {
  const [type, setType] = useState<(typeof TYPES)[number]["value"]>("all");
  const query = useAuditLog(type === "all" ? {} : { targetType: type });
  const entries = query.data ?? [];

  return (
    <>
      <PageHeader
        title="Journal d'audit"
        description="Toutes les actions d'administration, les plus récentes d'abord. Le journal ne se modifie pas."
      />
      <div className="mb-6 max-w-xs">
        <Label htmlFor="audit-type">Type d'action</Label>
        <Select value={type} onValueChange={(v) => setType(v as typeof type)}>
          <SelectTrigger id="audit-type" className="mt-1.5">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TYPES.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {query.isPending ? (
        <TableSkeleton rows={6} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : entries.length === 0 ? (
        <div className="card-flat">
          <EmptyState icon={ScrollText} title="Aucune action enregistrée" />
        </div>
      ) : (
        <div className="card-flat overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Journal d'audit</caption>
            <thead className="border-b border-border text-xs uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-3 font-medium">
                  Date
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Action
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Cible
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Par
                </th>
                <th scope="col" className="px-4 py-3 font-medium">
                  Détails
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                    <time dateTime={e.createdAt}>
                      {formatDate(e.createdAt)} {time(e.createdAt)}
                    </time>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-medium text-foreground">
                    {ACTION_LABELS[e.action] ?? e.action}
                  </td>
                  <td className="px-4 py-3 text-foreground">
                    {e.targetLabel ??
                      (BACKOFFICE_TARGETS[e.targetType]
                        ? `${BACKOFFICE_TARGETS[e.targetType]} ${e.targetId.slice(0, 8)}`
                        : "Élément supprimé")}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">
                    {e.actor ? fullName(e.actor) : "Système"}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">{describe(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
