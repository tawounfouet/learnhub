import { describe, expect, it } from "vitest";
import { appointmentEnd, appointmentState, dayKey, monthGrid } from "./selectors";

describe("agenda", () => {
  it("couvre le mois par semaines complètes, du lundi au dimanche", () => {
    const december = monthGrid(new Date(2026, 11, 15));
    expect(december).toHaveLength(5);
    expect(december.every((week) => week.length === 7 && week[0].getDay() === 1)).toBe(true);
    expect(dayKey(december[0][0])).toBe("2026-11-30");
    expect(dayKey(december[4][6])).toBe("2027-01-03");
    expect(monthGrid(new Date(2027, 1, 1))).toHaveLength(4); // février 2027 commence un lundi
  });

  it("donne le statut vu par chaque personne", () => {
    const now = new Date("2026-12-23T10:00:00Z");
    const a = { status: "proposed", proposedBy: "tutor", startsAt: "2026-12-24T10:00:00Z" } as const;
    expect(appointmentState(a, "tutor", now)).toBe("waiting");
    expect(appointmentState(a, "learner", now)).toBe("to_answer");
    expect(appointmentState({ ...a, startsAt: "2026-12-23T09:00:00Z" }, "learner", now)).toBe("unanswered");
    expect(appointmentState({ ...a, status: "confirmed" }, "learner", now)).toBe("confirmed");
  });

  it("calcule la fin", () => {
    const end = appointmentEnd({ startsAt: "2026-12-24T10:00:00Z", durationMinutes: 45 });
    expect(end.toISOString()).toBe("2026-12-24T10:45:00.000Z");
  });
});
