import { NavLink } from "react-router";
import type { MentoringSide } from "@/domain/types";
import { appointmentState } from "@/domain/selectors";
import { useAppointments } from "@/hooks/queries";
import { cn } from "@/lib/utils";

/** Passage du suivi à l'agenda, avec le nombre de rendez-vous qui attendent une réponse. */
export function MentoringTabs({ side }: { side: MentoringSide }) {
  const root = side === "tutor" ? "/studio/mentoring" : "/mentoring";
  const now = new Date();
  const waiting = (useAppointments(side).data ?? []).filter(
    (a) => appointmentState(a, side, now) === "to_answer",
  ).length;
  const tabs = [
    { to: root, label: "Suivi", count: 0 },
    { to: `${root}/agenda`, label: "Agenda", count: waiting },
  ];
  return (
    <nav aria-label="Accompagnement" className="mb-6 flex gap-6 border-b border-border">
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end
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
              <span className="sr-only"> à confirmer</span>
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}
