import { Link, useParams } from "react-router";
import { MessagesSquare } from "lucide-react";
import { EmptyState } from "@/components/common/EmptyState";
import { PageHeader } from "@/components/common/PageHeader";
import { QueryState } from "@/components/common/QueryState";
import { UserAvatar } from "@/components/common/UserAvatar";
import { Conversation } from "@/components/mentoring/Conversation";
import { MentoringTabs } from "@/components/mentoring/MentoringTabs";
import type { ConversationView } from "@/data/api";
import { fullName } from "@/domain/selectors";
import type { MentoringSide } from "@/domain/types";
import { useConversations } from "@/hooks/queries";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NotFoundContent } from "@/pages/NotFound";

export const LearnerMessages = () => <Messages side="learner" title="Mes messages" />;
export const TutorMessages = () => <Messages side="tutor" title="Messages" />;

function Messages({ side, title }: { side: MentoringSide; title: string }) {
  const root = side === "tutor" ? "/studio/mentoring/messages" : "/mentoring/messages";
  const { mentorshipId } = useParams();
  const query = useConversations(side);

  return (
    <>
      <PageHeader
        title={title}
        description={
          side === "tutor"
            ? "Vos échanges avec les élèves que vous accompagnez."
            : "Vos échanges avec les formateurs qui vous accompagnent."
        }
        documentTitle="Messages de l'accompagnement"
      />
      <MentoringTabs side={side} />
      <QueryState query={query}>
        {(conversations) => {
          if (conversations.length === 0)
            return (
              <div className="card-flat">
                <EmptyState
                  icon={MessagesSquare}
                  title="Aucune conversation"
                  description="Vous pourrez vous écrire une fois un accompagnement accepté."
                />
              </div>
            );
          const open = conversations.find((c) => c.mentorshipId === mentorshipId);
          if (mentorshipId && !open) return <NotFoundContent message="Conversation introuvable." />;
          return (
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
              {/* Petit écran : la liste, ou la conversation ouverte. */}
              <nav aria-label="Conversations" className={cn(open && "hidden lg:block")}>
                <ul className="card-flat divide-y divide-border overflow-hidden">
                  {conversations.map((c) => (
                    <ConversationLink
                      key={c.mentorshipId}
                      conversation={c}
                      side={side}
                      to={`${root}/${c.mentorshipId}`}
                      current={c === open}
                    />
                  ))}
                </ul>
              </nav>
              {open ? (
                <Conversation key={open.mentorshipId} conversation={open} side={side} backTo={root} />
              ) : (
                <div className="card-flat hidden lg:block">
                  <EmptyState icon={MessagesSquare} title="Choisissez une conversation" />
                </div>
              )}
            </div>
          );
        }}
      </QueryState>
    </>
  );
}

function preview({ lastMessage: last, status }: ConversationView, side: MentoringSide): string {
  if (!last) return "Aucun message pour l'instant";
  if (last.removedBy) return "Message retiré";
  const text = last.sender === side ? `Vous : ${last.body}` : last.body;
  return status === "ended" ? `Terminé · ${text}` : text;
}

function ConversationLink({
  conversation: c,
  side,
  to,
  current,
}: {
  conversation: ConversationView;
  side: MentoringSide;
  to: string;
  current: boolean;
}) {
  const other = side === "tutor" ? c.learner : c.tutor;
  return (
    <li>
      <Link
        to={to}
        aria-current={current ? "page" : undefined}
        className={cn(
          "flex items-center gap-3 p-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          current && "bg-muted",
        )}
      >
        <UserAvatar user={other} size="md" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate font-medium text-foreground">{fullName(other)}</span>
            {c.lastMessage && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatRelative(c.lastMessage.createdAt)}
              </span>
            )}
          </span>
          <span className="flex items-center justify-between gap-2">
            <span
              className={cn(
                "truncate text-sm",
                c.unreadCount > 0 ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {preview(c, side)}
            </span>
            {c.unreadCount > 0 && (
              <span className="shrink-0 rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                {c.unreadCount}
                <span className="sr-only"> {c.unreadCount > 1 ? "non lus" : "non lu"}</span>
              </span>
            )}
          </span>
        </span>
      </Link>
    </li>
  );
}
