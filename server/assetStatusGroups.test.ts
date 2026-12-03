import { describe, expect, it } from "vitest";
import { ASSET_STATUSES, CONDITION_REVIEW_FILTER, STATUS_GROUPS, countStatusGroups, groupFilterValue, parseStatusFilter, statusGroupOf } from "../shared/assetStatusGroups";

const CONDITIONS = ["new", "good", "fair", "damaged", "critical"] as const;

describe("dashboard status groups", () => {
  it("puts every status in exactly one group", () => {
    for (const status of ASSET_STATUSES) {
      const groups = Object.values(STATUS_GROUPS).filter(group => (group.statuses as readonly string[]).includes(status));
      expect(groups, status).toHaveLength(1);
    }
  });

  it("always adds up to the total, whatever the mix of status and condition", () => {
    const rows = ASSET_STATUSES.flatMap(status => CONDITIONS.map(condition => ({ status, condition })));
    const counts = countStatusGroups(rows);
    expect(counts.available + counts.in_use + counts.needs_attention + counts.retired).toBe(counts.total);
    expect(counts.total).toBe(ASSET_STATUSES.length * CONDITIONS.length);
  });

  it("counts a repaired asset (Available, still marked Damaged) once, and flags it for review", () => {
    const counts = countStatusGroups([{ status: "available", condition: "damaged" }, { status: "under_maintenance", condition: "damaged" }, { status: "lost", condition: "critical" }, { status: "checked_out", condition: "critical" }, { status: "disposed", condition: "damaged" }]);
    expect(counts).toMatchObject({ total: 5, available: 1, in_use: 1, needs_attention: 2, retired: 1, conditionReview: 2 });
  });

  it("matches the worked example from the proposal", () => {
    const rows = [
      ...Array.from({ length: 55 }, () => ({ status: "available", condition: "good" })),
      ...Array.from({ length: 5 }, () => ({ status: "available", condition: "damaged" })),
      ...Array.from({ length: 20 }, () => ({ status: "checked_out", condition: "good" })),
      ...Array.from({ length: 5 }, () => ({ status: "assigned", condition: "good" })),
      ...Array.from({ length: 2 }, () => ({ status: "under_maintenance", condition: "fair" })),
      ...Array.from({ length: 2 }, () => ({ status: "under_maintenance", condition: "damaged" })),
      ...Array.from({ length: 3 }, () => ({ status: "damaged", condition: "damaged" })),
      ...Array.from({ length: 2 }, () => ({ status: "lost", condition: "good" })),
      ...Array.from({ length: 6 }, () => ({ status: "retired", condition: "fair" })),
    ];
    expect(countStatusGroups(rows)).toMatchObject({ total: 100, available: 60, in_use: 25, needs_attention: 9, retired: 6, conditionReview: 5 });
  });

  it("parses list filter values: single status, group, condition review, all, unknown", () => {
    expect(parseStatusFilter(undefined)).toEqual({ kind: "all" });
    expect(parseStatusFilter("all")).toEqual({ kind: "all" });
    expect(parseStatusFilter("lost")).toEqual({ kind: "statuses", statuses: ["lost"] });
    expect(parseStatusFilter(groupFilterValue("in_use"))).toEqual({ kind: "statuses", statuses: ["checked_out", "assigned"] });
    expect(parseStatusFilter(groupFilterValue("needs_attention"))).toEqual({ kind: "statuses", statuses: ["under_maintenance", "damaged", "lost"] });
    expect(parseStatusFilter(CONDITION_REVIEW_FILTER)).toEqual({ kind: "conditionReview", statuses: ["available", "checked_out", "assigned"], conditions: ["damaged", "critical"] });
    expect(parseStatusFilter("group:nonsense")).toEqual({ kind: "statuses", statuses: [] });
    expect(parseStatusFilter("broken")).toEqual({ kind: "statuses", statuses: [] });
  });

  it("links single-status groups by the plain status", () => {
    expect(groupFilterValue("available")).toBe("available");
    expect(groupFilterValue("retired")).toBe("group:retired");
    expect(statusGroupOf("assigned")).toBe("in_use");
  });
});
