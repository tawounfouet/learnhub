import { describe, expect, it } from "vitest";
import { toIcs } from "./ics";

const event = {
  id: "r1",
  title: "Point ; projet, suite",
  start: new Date("2026-12-30T17:00:00Z"),
  end: new Date("2026-12-30T17:45:00Z"),
};

describe("toIcs", () => {
  it("produit un événement en UTC, texte échappé", () => {
    const ics = toIcs({ ...event, description: "Ligne 1\nLigne 2" }, new Date("2026-12-23T08:00:00Z"));
    expect(ics.split("\r\n")).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//LearnHub//Accompagnement//FR",
      "BEGIN:VEVENT",
      "UID:r1@learnhub",
      "DTSTAMP:20261223T080000Z",
      "DTSTART:20261230T170000Z",
      "DTEND:20261230T174500Z",
      "SUMMARY:Point \\; projet\\, suite",
      "DESCRIPTION:Ligne 1\\nLigne 2",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ]);
  });

  it("replie les lignes longues à 75 octets sans couper un caractère", () => {
    const title = "é".repeat(100);
    const ics = toIcs({ ...event, title, url: "https://visio.example.org/salle" });
    for (const line of ics.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics.replace(/\r\n /g, "")).toContain(`SUMMARY:${title}`);
    expect(ics).toContain("URL:https://visio.example.org/salle");
  });
});
