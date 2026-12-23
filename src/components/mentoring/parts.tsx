import type { ReactNode } from "react";
import { Link } from "react-router";
import { BookOpen, CalendarClock, ChevronRight, ExternalLink } from "lucide-react";
import { Pill } from "@/components/common/Badges";
import type { AssignmentDetailView, AssignmentView } from "@/data/api";
import { ASSIGNMENT_STATUS_LABELS } from "@/domain/labels";
import type { AssignmentStatus } from "@/domain/types";
import { formatDateTime, formatDay } from "@/lib/format";
import { cn } from "@/lib/utils";

// Éléments communs aux écrans de l'élève et du tuteur.

const STATUS_TONES = {
  todo: "neutral",
  submitted: "primary",
  changes_requested: "warning",
  done: "success",
} as const;

export function AssignmentStatusBadge({ status }: { status: AssignmentStatus }) {
  return <Pill tone={STATUS_TONES[status]}>{ASSIGNMENT_STATUS_LABELS[status]}</Pill>;
}

export function DueDate({ assignment }: { assignment: Pick<AssignmentView, "dueOn" | "overdue"> }) {
  if (!assignment.dueOn) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1",
        assignment.overdue && "font-medium text-destructive-strong",
      )}
    >
      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
      {assignment.overdue ? "En retard : " : "Pour le "}
      {formatDay(assignment.dueOn)}
    </span>
  );
}

/** Groupe de devoirs avec son titre et son nombre ; absent s'il est vide. */
export function AssignmentGroup({
  title,
  items,
  to,
  person,
}: {
  title: string;
  items: AssignmentView[];
  to: (assignment: AssignmentView) => string;
  /** Nom affiché sur chaque ligne (l'élève peut avoir plusieurs tuteurs). */
  person?: (assignment: AssignmentView) => string;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h2 className="mb-3 flex items-center gap-2 font-semibold text-foreground">
        {title}
        <Pill>{items.length}</Pill>
      </h2>
      <ul className="card-flat divide-y divide-border overflow-hidden">
        {items.map((a) => (
          <li key={a.id} className="relative flex items-center gap-3 p-4 hover:bg-secondary/40">
            <div className="min-w-0 flex-1">
              <Link
                to={to(a)}
                className="font-medium text-foreground after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              >
                {a.title}
              </Link>
              <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                {person && <span>{person(a)}</span>}
                <DueDate assignment={a} />
                {a.course && (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{a.course.title}</span>
                  </span>
                )}
              </p>
            </div>
            <AssignmentStatusBadge status={a.status} />
            <ChevronRight
              className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block"
              aria-hidden="true"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Consignes, cours et leçon liés. */
export function Instructions({ assignment }: { assignment: AssignmentDetailView }) {
  const { course, lesson, instructions } = assignment;
  return (
    <section className="card-flat p-5 sm:p-6" aria-labelledby="instructions-title">
      <h2 id="instructions-title" className="font-semibold text-foreground">
        Consignes
      </h2>
      <p className="mt-2 whitespace-pre-line break-words text-foreground">
        {instructions || "Aucune consigne particulière."}
      </p>
      {course && (
        <Link
          to={lesson ? `/courses/${course.id}/learn/${lesson.id}` : `/courses/${course.id}`}
          className="mt-4 inline-flex items-center gap-2 rounded text-sm font-medium text-primary hover:underline focus-ring"
        >
          <BookOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
          {lesson ? `${course.title} : ${lesson.title}` : course.title}
        </Link>
      )}
    </section>
  );
}

function Message({ author, date, children }: { author: string; date: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm">
        <span className="font-medium text-foreground">{author}</span>{" "}
        <time dateTime={date} className="text-muted-foreground">
          {formatDateTime(date)}
        </time>
      </p>
      <div className="mt-1 whitespace-pre-line break-words text-foreground">{children}</div>
    </div>
  );
}

/** Rendus et retours, dans l'ordre où ils ont eu lieu. */
export function SubmissionHistory({
  assignment,
  learnerName,
  tutorName,
}: {
  assignment: AssignmentDetailView;
  learnerName: string;
  tutorName: string;
}) {
  if (assignment.submissions.length === 0) return null;
  return (
    <section aria-labelledby="history-title">
      <h2 id="history-title" className="mb-3 font-semibold text-foreground">
        Échanges
      </h2>
      <ol className="space-y-4">
        {assignment.submissions.map((s) => (
          <li key={s.id} className="card-flat p-5">
            <Message author={learnerName} date={s.createdAt}>
              {s.body}
            </Message>
            {s.link && (
              <a
                href={s.link}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded text-sm font-medium text-primary hover:underline focus-ring"
              >
                <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{s.link}</span>
                <span className="sr-only">(nouvel onglet)</span>
              </a>
            )}
            {s.reviewedAt && (
              <div className="mt-4 border-t border-border pt-4">
                <Message author={tutorName} date={s.reviewedAt}>
                  {s.feedback || "Travail validé, sans commentaire."}
                </Message>
                <Pill tone={s.decision === "approved" ? "success" : "warning"} className="mt-3">
                  {s.decision === "approved" ? "Validé" : "Reprise demandée"}
                </Pill>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function FormError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive-strong">
      {message}
    </p>
  );
}
