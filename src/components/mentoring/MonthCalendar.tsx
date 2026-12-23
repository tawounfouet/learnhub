import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dayKey, monthGrid } from "@/domain/selectors";
import { formatMonthYear, formatWeekday, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];

/** Mois affiché : seuls les jours occupés se sélectionnent, pour un parcours court au clavier. */
export function MonthCalendar({
  counts,
  selected,
  onSelect,
}: {
  /** Nombre d'éléments par jour (AAAA-MM-JJ). */
  counts: Map<string, number>;
  selected: string | null;
  onSelect: (day: string | null) => void;
}) {
  const today = new Date();
  const [month, setMonth] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const move = (delta: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));

  return (
    <section aria-label="Calendrier" className="card-flat p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold text-foreground first-letter:uppercase" aria-live="polite">
          {formatMonthYear(month.toISOString())}
        </h2>
        <div className="flex">
          <Button variant="ghost" size="icon" aria-label="Mois précédent" onClick={() => move(-1)}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Mois suivant" onClick={() => move(1)}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-sm">
        {WEEKDAYS.map((d) => (
          <span key={d} aria-hidden="true" className="pb-1 text-xs text-muted-foreground">
            {d}
          </span>
        ))}
        {monthGrid(month)
          .flat()
          .map((date) => {
            const key = dayKey(date);
            if (date.getMonth() !== month.getMonth()) return <span key={key} />;
            const count = counts.get(key) ?? 0;
            const isToday = key === dayKey(today);
            const base = "mx-auto grid h-10 w-10 place-items-center rounded-full tabular-nums";
            if (!count)
              return (
                <span
                  key={key}
                  className={cn(base, "text-muted-foreground", isToday && "ring-1 ring-inset ring-primary")}
                >
                  {date.getDate()}
                </span>
              );
            const active = selected === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                aria-label={`${formatWeekday(date)}, ${plural(count, "élément")}`}
                onClick={() => onSelect(active ? null : key)}
                className={cn(
                  base,
                  "font-semibold focus-ring",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-accent text-accent-foreground hover:bg-accent/70",
                  isToday && !active && "ring-1 ring-inset ring-primary",
                )}
              >
                {date.getDate()}
              </button>
            );
          })}
      </div>
    </section>
  );
}
