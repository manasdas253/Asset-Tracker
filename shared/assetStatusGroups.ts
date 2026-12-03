/**
 * Dashboard groups. Every asset has exactly one status, so grouping by status
 * puts every asset in exactly one group and the groups always add up to Total.
 * Condition (new/good/fair/damaged/critical) is reported separately and never
 * changes which group an asset is counted in.
 */
export const ASSET_STATUSES = ["available", "assigned", "checked_out", "under_maintenance", "lost", "damaged", "retired", "disposed"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const STATUS_GROUPS = {
  available: { label: "Available", statuses: ["available"] },
  in_use: { label: "In use", statuses: ["checked_out", "assigned"] },
  needs_attention: { label: "Needs attention", statuses: ["under_maintenance", "damaged", "lost"] },
  retired: { label: "Retired / disposed", statuses: ["retired", "disposed"] },
} as const satisfies Record<string, { label: string; statuses: readonly AssetStatus[] }>;
export type StatusGroup = keyof typeof STATUS_GROUPS;

/** Assets still in service (not needing attention, not retired) whose condition says they are not fit for use. */
export const CONDITION_REVIEW = { label: "In service but marked Damaged / Critical", statuses: ["available", "checked_out", "assigned"] as const, conditions: ["damaged", "critical"] as const };

/** Values accepted by the asset list's status filter, besides a single status or "all". */
export const GROUP_FILTER_PREFIX = "group:";
export const CONDITION_REVIEW_FILTER = "review:condition";

/** Filter value for a group; a one-status group uses the plain status so the list shows it by name. */
export function groupFilterValue(group: StatusGroup): string {
  const statuses: readonly string[] = STATUS_GROUPS[group].statuses;
  return statuses.length === 1 ? statuses[0] : `${GROUP_FILTER_PREFIX}${group}`;
}

export type StatusFilter =
  | { kind: "all" }
  | { kind: "statuses"; statuses: AssetStatus[] }
  | { kind: "conditionReview"; statuses: AssetStatus[]; conditions: string[] };

/** Turns the list's status filter value into the statuses (and conditions) it means. */
export function parseStatusFilter(value: string | undefined | null): StatusFilter {
  const text = (value ?? "").trim();
  if (!text || text === "all") return { kind: "all" };
  if (text === CONDITION_REVIEW_FILTER) return { kind: "conditionReview", statuses: [...CONDITION_REVIEW.statuses], conditions: [...CONDITION_REVIEW.conditions] };
  if (text.startsWith(GROUP_FILTER_PREFIX)) {
    const group = STATUS_GROUPS[text.slice(GROUP_FILTER_PREFIX.length) as StatusGroup];
    return group ? { kind: "statuses", statuses: [...group.statuses] } : { kind: "statuses", statuses: [] };
  }
  return (ASSET_STATUSES as readonly string[]).includes(text) ? { kind: "statuses", statuses: [text as AssetStatus] } : { kind: "statuses", statuses: [] };
}

export function statusGroupOf(status: string): StatusGroup | undefined {
  return (Object.keys(STATUS_GROUPS) as StatusGroup[]).find(group => (STATUS_GROUPS[group].statuses as readonly string[]).includes(status));
}

export type StatusGroupCounts = Record<StatusGroup, number> & { total: number; conditionReview: number; byStatus: Record<AssetStatus, number> };

/** One calculation used by every screen that shows these numbers. */
export function countStatusGroups(rows: { status: string; condition?: string | null }[]): StatusGroupCounts {
  const byStatus = Object.fromEntries(ASSET_STATUSES.map(status => [status, 0])) as Record<AssetStatus, number>;
  let conditionReview = 0;
  for (const row of rows) {
    if (row.status in byStatus) byStatus[row.status as AssetStatus] += 1;
    if ((CONDITION_REVIEW.statuses as readonly string[]).includes(row.status) && (CONDITION_REVIEW.conditions as readonly string[]).includes(row.condition ?? "")) conditionReview += 1;
  }
  const sum = (statuses: readonly AssetStatus[]) => statuses.reduce((total, status) => total + byStatus[status], 0);
  return {
    total: rows.length,
    available: sum(STATUS_GROUPS.available.statuses),
    in_use: sum(STATUS_GROUPS.in_use.statuses),
    needs_attention: sum(STATUS_GROUPS.needs_attention.statuses),
    retired: sum(STATUS_GROUPS.retired.statuses),
    conditionReview,
    byStatus,
  };
}
