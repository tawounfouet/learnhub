import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useSearchText } from "@/hooks/use-search-text";
import { toast } from "sonner";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  Handshake,
  Mail,
  MoreHorizontal,
  Search,
  Users,
} from "lucide-react";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorState } from "@/components/common/ErrorState";
import { TableSkeleton } from "@/components/common/Skeletons";
import { UserAvatar } from "@/components/common/UserAvatar";
import { ProgressBar } from "@/components/common/ProgressBar";
import { Pill } from "@/components/common/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useInstructorStudents, useSendMessage } from "@/hooks/queries";
import type { StudentRow, StudentStatus } from "@/data/api";
import { fullName } from "@/domain/selectors";
import { downloadCsv } from "@/lib/csv";
import { errorMessage } from "@/lib/errors";
import { formatDate, formatRelative, NBSP, normalizeText, plural } from "@/lib/format";

const STATUS_LABELS: Record<StudentStatus, string> = {
  active: "Actif",
  inactive: "Inactif",
  completed: "Terminé",
};
const STATUS_TONES = { active: "success", inactive: "neutral", completed: "primary" } as const;
type SortKey = "name" | "course" | "progress" | "lastActivityAt";
const PAGE_SIZE = 10;
const SORT_LABELS: Record<SortKey, string> = {
  name: "nom",
  course: "cours",
  progress: "progression",
  lastActivityAt: "dernière activité",
};

export default function Students() {
  const query = useInstructorStudents();
  const [q, setQ] = useSearchText();
  const [status, setStatus] = useState<"all" | StudentStatus>("all");
  const [course, setCourse] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({
    key: "lastActivityAt",
    dir: "desc",
  });
  const [page, setPage] = useState(1);
  const [messageTo, setMessageTo] = useState<StudentRow | null>(null);

  const rows = useMemo(() => query.data ?? [], [query.data]);
  const courses = useMemo(
    () => Array.from(new Map(rows.map((r) => [r.course.id, r.course.title])).entries()),
    [rows],
  );

  const filtered = useMemo(() => {
    const needle = normalizeText(q);
    const list = rows.filter(
      (r) =>
        (status === "all" || r.status === status) &&
        (course === "all" || r.course.id === course) &&
        (!needle || normalizeText(`${fullName(r.user)} ${r.user.email}`).includes(needle)),
    );
    const value = (r: StudentRow) =>
      sort.key === "name"
        ? fullName(r.user)
        : sort.key === "course"
          ? r.course.title
          : sort.key === "progress"
            ? r.progress
            : r.lastActivityAt;
    return [...list].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      const cmp =
        typeof va === "number" && typeof vb === "number"
          ? va - vb
          : String(va).localeCompare(String(vb), "fr");
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [rows, q, status, course, sort]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const counts = { all: rows.length, active: 0, inactive: 0, completed: 0 } as Record<
    "all" | StudentStatus,
    number
  >;
  rows.forEach((r) => (counts[r.status] += 1));

  const setSortKey = (key: SortKey) => {
    setSort((s) =>
      s.key === key
        ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
        : { key, dir: key === "name" || key === "course" ? "asc" : "desc" },
    );
    setPage(1);
  };

  const exportCsv = () =>
    downloadCsv(
      "apprenants.csv",
      ["Nom", "E-mail", "Cours", "Progression (%)", "Inscription", "Dernière activité", "Statut"],
      filtered.map((r) => [
        fullName(r.user),
        r.user.email,
        r.course.title,
        r.progress,
        formatDate(r.enrolledAt),
        formatDate(r.lastActivityAt),
        STATUS_LABELS[r.status],
      ]),
    );

  const sortHeader = (k: SortKey, label: string) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        className="px-4 py-3 text-left text-xs font-medium text-muted-foreground"
      >
        <button
          type="button"
          onClick={() => setSortKey(k)}
          className="inline-flex items-center gap-1 rounded hover:text-foreground focus-ring"
        >
          {label}
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </th>
    );
  };

  const rowActions = (row: StudentRow) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9"
          aria-label={`Actions pour ${fullName(row.user)}`}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setMessageTo(row)}>
          <Mail className="mr-2 h-4 w-4" aria-hidden="true" />
          Envoyer un message
        </DropdownMenuItem>
        {row.user.role === "learner" && (
          <DropdownMenuItem asChild>
            <Link to={`/studio/mentoring?propose=${encodeURIComponent(row.user.id)}`}>
              <Handshake className="mr-2 h-4 w-4" aria-hidden="true" />
              Proposer un accompagnement
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <a href={`mailto:${row.user.email}`}>
            <Mail className="mr-2 h-4 w-4" aria-hidden="true" />
            Écrire par e-mail
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      <PageHeader
        title="Apprenants"
        description="Les personnes inscrites à vos cours et leur avancement."
        actions={
          <Button variant="outline" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download aria-hidden="true" />
            Exporter en CSV
          </Button>
        }
      />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_auto_auto]">
        <div className="relative sm:col-span-2 xl:col-span-1">
          <label htmlFor="students-search" className="sr-only">
            Rechercher un apprenant
          </label>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            id="students-search"
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Nom ou e-mail…"
            className="pl-9"
          />
        </div>
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v as typeof status);
            setPage(1);
          }}
        >
          <SelectTrigger className="xl:w-48" aria-label="Filtrer par statut">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tous les statuts ({counts.all})</SelectItem>
            {(["active", "inactive", "completed"] as StudentStatus[]).map((s) => (
              <SelectItem key={s} value={s}>
                {STATUS_LABELS[s]} ({counts[s]})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={course}
          onValueChange={(v) => {
            setCourse(v);
            setPage(1);
          }}
        >
          <SelectTrigger className="xl:w-64" aria-label="Filtrer par cours">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Tous les cours</SelectItem>
            {courses.map(([id, title]) => (
              <SelectItem key={id} value={id}>
                {title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {query.isPending ? (
        <TableSkeleton />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => query.refetch()} />
      ) : filtered.length === 0 ? (
        <div className="card-flat">
          <EmptyState
            icon={Users}
            title={rows.length ? "Aucun apprenant ne correspond" : "Aucun apprenant pour l'instant"}
            description={
              rows.length
                ? "Modifiez la recherche ou les filtres."
                : "Les inscriptions à vos cours apparaîtront ici."
            }
          />
        </div>
      ) : (
        <>
          <p className="mb-2 text-sm text-muted-foreground" aria-live="polite">
            {plural(filtered.length, "inscription")}
          </p>
          {/* Tableau à partir de 768 px, cartes en dessous. */}
          <div className="card-flat relative hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px]">
              <caption className="sr-only">
                Apprenants inscrits à vos cours, triés par {SORT_LABELS[sort.key]}
              </caption>
              <thead className="border-b border-border bg-secondary/50">
                <tr>
                  {sortHeader("name", "Apprenant")}
                  {sortHeader("course", "Cours")}
                  {sortHeader("progress", "Progression")}
                  {sortHeader("lastActivityAt", "Dernière activité")}
                  <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                    Statut
                  </th>
                  <th scope="col" className="px-4 py-3">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((r) => (
                  <tr key={r.enrollmentId} className="hover:bg-secondary/30">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <UserAvatar user={r.user} size="sm" />
                        <div className="min-w-0">
                          <p className="font-medium text-foreground">{fullName(r.user)}</p>
                          <p className="truncate text-sm text-muted-foreground">{r.user.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-foreground">{r.course.title}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <ProgressBar
                          value={r.progress}
                          size="sm"
                          label={`Progression de ${fullName(r.user)}`}
                          className="w-24"
                        />
                        <span className="text-sm tabular-nums text-foreground">
                          {r.progress}
                          {NBSP}%
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">
                      <time dateTime={r.lastActivityAt} title={formatDate(r.lastActivityAt)}>
                        {formatRelative(r.lastActivityAt)}
                      </time>
                    </td>
                    <td className="px-4 py-3">
                      <Pill tone={STATUS_TONES[r.status]}>{STATUS_LABELS[r.status]}</Pill>
                    </td>
                    <td className="px-4 py-3 text-right">{rowActions(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 md:hidden">
            {visible.map((r) => (
              <li key={r.enrollmentId} className="card-flat p-4">
                <div className="flex items-start gap-3">
                  <UserAvatar user={r.user} size="md" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-foreground">{fullName(r.user)}</p>
                    <p className="truncate text-sm text-muted-foreground">{r.course.title}</p>
                  </div>
                  {rowActions(r)}
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <ProgressBar value={r.progress} size="sm" label={`Progression de ${fullName(r.user)}`} />
                  <span className="text-sm tabular-nums">
                    {r.progress}
                    {NBSP}%
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>Actif {formatRelative(r.lastActivityAt)}</span>
                  <Pill tone={STATUS_TONES[r.status]}>{STATUS_LABELS[r.status]}</Pill>
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={current === 1}
                onClick={() => setPage(current - 1)}
              >
                Précédent
              </Button>
              <p className="text-sm text-muted-foreground">
                Page {current} sur {pages}
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={current === pages}
                onClick={() => setPage(current + 1)}
              >
                Suivant
              </Button>
            </nav>
          )}
        </>
      )}

      <MessageDialog row={messageTo} onClose={() => setMessageTo(null)} />
    </>
  );
}

function MessageDialog({ row, onClose }: { row: StudentRow | null; onClose: () => void }) {
  const [body, setBody] = useState("");
  const send = useSendMessage();
  return (
    <Dialog
      open={row !== null}
      onOpenChange={(o) => {
        if (!o) {
          setBody("");
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Message à {row ? fullName(row.user) : ""}</DialogTitle>
          <DialogDescription>
            Il sera envoyé comme notification dans LearnHub, à propos du cours « {row?.course.title} ».
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!row) return;
            send.mutate(
              { toId: row.user.id, body },
              {
                onSuccess: () => {
                  toast.success("Message envoyé");
                  setBody("");
                  onClose();
                },
                onError: (err) => toast.error("Envoi impossible", { description: errorMessage(err) }),
              },
            );
          }}
          className="space-y-4"
        >
          <div>
            <Label htmlFor="message-body">Message</Label>
            <Textarea
              id="message-body"
              rows={5}
              className="mt-1.5"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={1000}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Annuler
            </Button>
            <Button type="submit" disabled={body.trim().length < 2 || send.isPending}>
              {send.isPending ? "Envoi…" : "Envoyer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
