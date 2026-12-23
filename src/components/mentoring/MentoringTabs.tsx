import { NavLink } from "react-router";
import type { MentoringSide } from "@/domain/types";
import { appointmentState } from "@/domain/selectors";
import { useAppointments, useConversations } from "@/hooks/queries";
import { cn } from "@/lib/utils";

/** Passage entre suivi, agenda et messages, avec ce qui attend une réponse ou une lecture. */
export function MentoringTabs({ side }: { side: MentoringSide }) {
  const root = side === "tutor" ? "/studio/mentoring" : "/mentoring";
  const now = new Date();
  const waiting = (useAppointments(side).data ?? []).filter(
    (a) => appointmentState(a, side, now) === "to_answer",
  ).length;
  const unread = (useConversations(side).data ?? []).reduce((sum, c) => sum + c.unreadCount, 0);
  const tabs = [
    { to: root, label: "Suivi", count: 0, hint: "" },
    { to: `${root}/agenda`, label: "Agenda", count: waiting, hint: "à confirmer" },
    { to: `${root}/messages`, label: "Messages", count: unread, hint: unread > 1 ? "non lus" : "non lu" },
  ];
  return (
    <nav aria-label="Accompagnement" className="mb-6 flex gap-6 border-b border-border">
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.to === root}
          className={({ isActive }) =>
            cn(
              "-mb-px flex items-center gap-2 rounded-t border-b-2 px-1 pb-3 text-sm font-medium focus-ring",
              isActive
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )
          }
        >
          {t.label}
          {t.count > 0 && (
            <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
              {t.count}
              <span className="sr-only"> {t.hint}</span>
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
