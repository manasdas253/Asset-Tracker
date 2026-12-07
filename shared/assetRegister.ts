/**
 * Shared contract for the asset register table: which columns can be sorted,
 * which page sizes are offered, and how the table state is kept in the URL.
 * The server whitelists sort fields from this list, so the browser can never
 * ask the database to sort by an arbitrary column.
 */

export const ASSET_SORT_FIELDS = [
  "assetId",
  "name",
  "category",
  "serialNumber",
  "department",
  "location",
  "owner",
  "status",
  "condition",
  "updatedAt",
] as const;
export type AssetSortField = (typeof ASSET_SORT_FIELDS)[number];
export type SortDirection = "asc" | "desc";

export const ASSET_PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_ASSET_PAGE_SIZE = 25;
export const DEFAULT_ASSET_SORT: { sortBy: AssetSortField; sortDir: SortDirection } = { sortBy: "updatedAt", sortDir: "desc" };

/** Optional columns the user can show or hide. "Asset" is always shown. */
export const REGISTER_COLUMNS = [
  { key: "category", label: "Category", sortField: "category", defaultVisible: true },
  { key: "serialNumber", label: "Serial no.", sortField: "serialNumber", defaultVisible: false },
  { key: "department", label: "Department", sortField: "department", defaultVisible: false },
  { key: "location", label: "Location", sortField: "location", defaultVisible: true },
  { key: "owner", label: "Assigned to", sortField: "owner", defaultVisible: true },
  { key: "condition", label: "Condition", sortField: "condition", defaultVisible: false },
  { key: "status", label: "Status", sortField: "status", defaultVisible: true },
  { key: "updatedAt", label: "Last activity", sortField: "updatedAt", defaultVisible: true },
] as const satisfies readonly { key: string; label: string; sortField: AssetSortField; defaultVisible: boolean }[];
export type RegisterColumnKey = (typeof REGISTER_COLUMNS)[number]["key"];

export const DEFAULT_VISIBLE_COLUMNS: RegisterColumnKey[] = REGISTER_COLUMNS.filter(column => column.defaultVisible).map(column => column.key);

export type RegisterState = {
  search: string;
  status: string;
  category: string;
  department: string;
  location: string;
  page: number;
  pageSize: number;
  sortBy: AssetSortField;
  sortDir: SortDirection;
};

export const DEFAULT_REGISTER_STATE: RegisterState = {
  search: "",
  status: "all",
  category: "all",
  department: "all",
  location: "all",
  page: 1,
  pageSize: DEFAULT_ASSET_PAGE_SIZE,
  ...DEFAULT_ASSET_SORT,
};

function isSortField(value: string | null): value is AssetSortField {
  return value !== null && (ASSET_SORT_FIELDS as readonly string[]).includes(value);
}

/** Read the register state from a query string, falling back to safe defaults for anything invalid. */
export function parseRegisterState(query: string, fallbackPageSize = DEFAULT_ASSET_PAGE_SIZE): RegisterState {
  const params = new URLSearchParams(query);
  const page = Number(params.get("page"));
  const size = Number(params.get("size"));
  const sort = params.get("sort");
  const dir = params.get("dir");
  const text = (key: string) => params.get(key)?.trim() || DEFAULT_REGISTER_STATE[key as "status"];
  return {
    search: params.get("search") ?? "",
    status: text("status"),
    category: text("category"),
    department: text("department"),
    location: text("location"),
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    pageSize: (ASSET_PAGE_SIZES as readonly number[]).includes(size) ? size : fallbackPageSize,
    sortBy: isSortField(sort) ? sort : DEFAULT_ASSET_SORT.sortBy,
    sortDir: dir === "asc" || dir === "desc" ? dir : DEFAULT_ASSET_SORT.sortDir,
  };
}

/** Write only the non-default values so shared links stay short. */
export function serializeRegisterState(state: RegisterState): string {
  const params = new URLSearchParams();
  if (state.search) params.set("search", state.search);
  for (const key of ["status", "category", "department", "location"] as const) if (state[key] !== "all") params.set(key, state[key]);
  if (state.page > 1) params.set("page", String(state.page));
  if (state.pageSize !== DEFAULT_ASSET_PAGE_SIZE) params.set("size", String(state.pageSize));
  if (state.sortBy !== DEFAULT_ASSET_SORT.sortBy || state.sortDir !== DEFAULT_ASSET_SORT.sortDir) {
    params.set("sort", state.sortBy);
    params.set("dir", state.sortDir);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Clicking a header: a new column starts in its natural direction, the same column flips. */
export function nextSort(current: { sortBy: AssetSortField; sortDir: SortDirection }, field: AssetSortField): { sortBy: AssetSortField; sortDir: SortDirection } {
  if (current.sortBy === field) return { sortBy: field, sortDir: current.sortDir === "asc" ? "desc" : "asc" };
  return { sortBy: field, sortDir: field === "updatedAt" ? "desc" : "asc" };
}

/** Page numbers to show, with null for a gap: 1 … 4 5 6 … 202 */
export function pageWindow(page: number, pageCount: number): (number | null)[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const pages = new Set([1, pageCount, page - 1, page, page + 1].filter(value => value >= 1 && value <= pageCount));
  const sorted = Array.from(pages).sort((a, b) => a - b);
  const result: (number | null)[] = [];
  sorted.forEach((value, index) => {
    if (index > 0 && value - sorted[index - 1] > 1) result.push(null);
    result.push(value);
  });
  return result;
}

/**
 * Filter choices for Category, Department and Location: every value the assets actually use, plus
 * the catalog entries. Trimmed, blank values dropped, and de-duplicated without regard to case
 * (the database compares them the same way), keeping the first spelling seen.
 */
export function mergeFilterValues(...lists: (readonly (string | null | undefined)[])[]): string[] {
  const seen = new Map<string, string>();
  for (const list of lists)
    for (const raw of list) {
      const value = raw?.trim();
      if (value && !seen.has(value.toLocaleLowerCase())) seen.set(value.toLocaleLowerCase(), value);
    }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
}
export type RegisterFilterOptions = { categories: string[]; departments: string[]; locations: string[] };
