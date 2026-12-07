import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { keepPreviousData } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  FileUp,
  MapPin,
  Package,
  QrCode,
  Rows3,
  Rows4,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { trpc } from "@/lib/trpc";
import { conditionLabel, conditionStyle, statusFilterOptions, statusLabel, statusStyle } from "@/lib/assetStatusUi";
import { QrExportButton } from "@/components/QrExportButton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ASSET_PAGE_SIZES,
  DEFAULT_ASSET_PAGE_SIZE,
  DEFAULT_VISIBLE_COLUMNS,
  REGISTER_COLUMNS,
  nextSort,
  pageWindow,
  parseRegisterState,
  serializeRegisterState,
  type AssetSortField,
  type RegisterColumnKey,
  type RegisterState,
} from "@shared/assetRegister";

const STORAGE = { columns: "assetRegister.columns.v1", pageSize: "assetRegister.pageSize.v1", density: "assetRegister.density.v1" };
const LABEL_SHEET_LIMIT = 100;

/** Browser storage can be unavailable (private mode, blocked cookies); the table must still work. */
function readStored<T>(key: string, fallback: T, isValid: (value: unknown) => value is T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw);
    return isValid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}
function writeStored(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* preference simply isn't remembered */
  }
}
const isColumnList = (value: unknown): value is RegisterColumnKey[] =>
  Array.isArray(value) && value.every(item => REGISTER_COLUMNS.some(column => column.key === item));
const isPageSize = (value: unknown): value is number => (ASSET_PAGE_SIZES as readonly number[]).includes(value as number);
const isDensity = (value: unknown): value is "comfortable" | "compact" => value === "comfortable" || value === "compact";

function initialState(): RegisterState {
  const state = parseRegisterState(window.location.search, readStored(STORAGE.pageSize, DEFAULT_ASSET_PAGE_SIZE, isPageSize));
  // Dashboard tiles link here with ?status=…; ignore values the filter doesn't offer.
  if (!statusFilterOptions.some(([key]) => key === state.status)) state.status = "all";
  return state;
}

export function AssetRegistry() {
  const [state, setState] = useState<RegisterState>(initialState);
  const [searchInput, setSearchInput] = useState(state.search);
  const [selected, setSelected] = useState<number[]>([]);
  const [columns, setColumns] = useState<RegisterColumnKey[]>(() => readStored(STORAGE.columns, DEFAULT_VISIBLE_COLUMNS, isColumnList));
  const [density, setDensity] = useState<"comfortable" | "compact">(() => readStored(STORAGE.density, "comfortable", isDensity));

  /** Any change other than paging sends the user back to page 1. */
  const update = (patch: Partial<RegisterState>) => setState(current => ({ ...current, page: 1, ...patch }));

  // Debounce typing so the server isn't queried on every keystroke.
  useEffect(() => {
    if (searchInput.trim() === state.search) return;
    const timer = window.setTimeout(() => update({ search: searchInput.trim() }), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the URL in step so refresh, back button and shared links restore the same view.
  useEffect(() => {
    const next = `${window.location.pathname}${serializeRegisterState(state)}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", next);
  }, [state]);

  // A selection made under one filter shouldn't silently carry into a different result set.
  useEffect(() => setSelected([]), [state.search, state.status, state.category, state.department, state.location]);

  useEffect(() => writeStored(STORAGE.columns, columns), [columns]);
  useEffect(() => writeStored(STORAGE.density, density), [density]);

  const query = trpc.asset.list.useQuery(
    {
      search: state.search || undefined,
      status: state.status,
      category: state.category,
      department: state.department,
      location: state.location,
      page: state.page,
      pageSize: state.pageSize,
      sortBy: state.sortBy,
      sortDir: state.sortDir,
    },
    { placeholderData: keepPreviousData },
  );
  const filterValues = trpc.asset.registerFilters.useQuery();

  const rows: any[] = query.data?.rows ?? [];
  const total = query.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / state.pageSize));
  const firstRow = total ? (state.page - 1) * state.pageSize + 1 : 0;
  const lastRow = Math.min(total, state.page * state.pageSize);

  // A shared link or a deletion can leave us past the last page.
  useEffect(() => {
    if (query.data && state.page > pageCount) setState(current => ({ ...current, page: pageCount }));
  }, [query.data, pageCount, state.page]);

  const activeFilterCount = (["status", "category", "department", "location"] as const).filter(key => state[key] !== "all").length + (state.search ? 1 : 0);
  const visibleColumns = REGISTER_COLUMNS.filter(column => columns.includes(column.key));
  const pageIds = rows.map(row => row.id as number);
  const selectedOnPage = pageIds.filter(id => selected.includes(id)).length;
  const allOnPageSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;

  const togglePage = () =>
    setSelected(current => (allOnPageSelected ? current.filter(id => !pageIds.includes(id)) : Array.from(new Set([...current, ...pageIds]))));
  const toggleRow = (id: number) => setSelected(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]));
  const sortBy = (field: AssetSortField) => update(nextSort(state, field));
  const resetFilters = () => {
    setSearchInput("");
    update({ search: "", status: "all", category: "all", department: "all", location: "all" });
  };
  const setPageSize = (size: number) => {
    writeStored(STORAGE.pageSize, size);
    update({ pageSize: size });
  };

  // Values the assets actually use (plus catalog entries). A value from a shared link that is no
  // longer in use stays selectable, so the dropdown never shows blank.
  const options = (values: string[] | undefined, current: string, allLabel: string): [string, string][] => {
    const list = values ?? [];
    const extra = current !== "all" && !list.some(value => value.toLocaleLowerCase() === current.toLocaleLowerCase()) ? [current] : [];
    return [["all", allLabel], ...[...list, ...extra].map(value => [value, value] as [string, string])];
  };
  const cellPad = density === "compact" ? "py-2" : "py-3.5";

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 pb-16">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[#c5161d]">Registry</p>
          <h1 className="mt-1 text-3xl font-black tracking-[-0.06em] text-slate-900">Asset register</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-500">Search, sort and filter the complete record for every tracked asset.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/assets/new">
            <Button className="rounded-xl bg-[#151a20] text-white hover:bg-[#7f0d12]">
              <Package className="mr-2 h-4 w-4" /> Register asset
            </Button>
          </Link>
          <Link href="/bulk-upload">
            <Button variant="outline" className="rounded-xl border-slate-200 bg-white">
              <FileUp className="mr-2 h-4 w-4" /> Bulk upload
            </Button>
          </Link>
          <Link href="/qr-labels">
            <Button variant="outline" className="rounded-xl border-slate-200 bg-white">
              <QrCode className="mr-2 h-4 w-4" /> QR labels
            </Button>
          </Link>
        </div>
      </div>

      <section aria-label="Asset register" className="overflow-hidden rounded-[22px] border border-slate-200/80 bg-white shadow-[0_12px_36px_rgba(26,67,85,0.05)]">
        {/* Toolbar: search and filters */}
        <div className="grid gap-2.5 border-b border-slate-100 p-4 lg:grid-cols-[minmax(260px,1.8fr)_repeat(4,minmax(0,1fr))_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              aria-label="Search the register"
              className="h-10 rounded-xl border-slate-200 pl-9 pr-9 text-sm shadow-none"
              value={searchInput}
              onChange={event => setSearchInput(event.target.value)}
              placeholder="Search ID, name, serial…"
            />
            {searchInput && (
              <button type="button" aria-label="Clear search" onClick={() => setSearchInput("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <FilterSelect label="Status" value={state.status} onChange={value => update({ status: value })} options={statusFilterOptions} />
          <FilterSelect label="Category" value={state.category} onChange={value => update({ category: value })} options={options(filterValues.data?.categories, state.category, "All categories")} />
          <FilterSelect label="Department" value={state.department} onChange={value => update({ department: value })} options={options(filterValues.data?.departments, state.department, "All departments")} />
          <FilterSelect label="Location" value={state.location} onChange={value => update({ location: value })} options={options(filterValues.data?.locations, state.location, "All locations")} />
          <Button variant="ghost" disabled={!activeFilterCount} className="h-10 rounded-xl text-xs font-bold text-slate-500" onClick={resetFilters}>
            <X className="mr-1.5 h-3.5 w-3.5" /> Reset{activeFilterCount ? ` (${activeFilterCount})` : ""}
          </Button>
        </div>

        {/* Summary row, or the bulk-action bar when rows are selected */}
        {selected.length ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f1d3d5] bg-[#fdf4f4] px-5 py-2.5">
            <p className="text-sm font-bold text-[#7f0d12]">
              {selected.length} selected
              {selected.length > LABEL_SHEET_LIMIT && <span className="ml-2 text-xs font-semibold text-[#a50f16]">· labels print up to {LABEL_SHEET_LIMIT} at a time</span>}
            </p>
            <div className="flex items-center gap-2">
              <Link href={`/qr-labels?ids=${selected.slice(0, LABEL_SHEET_LIMIT).join(",")}`}>
                <Button size="sm" className="h-8 rounded-lg bg-[#151a20] text-xs text-white hover:bg-[#7f0d12]">
                  <QrCode className="mr-1.5 h-3.5 w-3.5" /> Print labels
                </Button>
              </Link>
              <Button size="sm" variant="ghost" className="h-8 rounded-lg text-xs font-bold text-slate-600" onClick={() => setSelected([])}>
                Clear selection
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-2.5">
            <p className="text-sm text-slate-500" aria-live="polite">
              {query.isLoading ? "Loading assets…" : total ? (
                <>Showing <span className="font-bold text-slate-800">{firstRow.toLocaleString("en-IN")}–{lastRow.toLocaleString("en-IN")}</span> of <span className="font-bold text-slate-800">{total.toLocaleString("en-IN")}</span> assets</>
              ) : "No assets"}
            </p>
            <div className="flex items-center gap-2">
              <MobileSort state={state} onChange={field => sortBy(field)} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="hidden h-8 rounded-lg border-slate-200 text-xs font-bold md:inline-flex">
                    <Columns3 className="mr-1.5 h-3.5 w-3.5" /> Columns
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuLabel className="text-xs">Show columns</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {REGISTER_COLUMNS.map(column => (
                    <DropdownMenuCheckboxItem
                      key={column.key}
                      checked={columns.includes(column.key)}
                      onSelect={event => event.preventDefault()}
                      onCheckedChange={checked => setColumns(current => (checked ? REGISTER_COLUMNS.map(c => c.key).filter(key => key === column.key || current.includes(key)) : current.filter(key => key !== column.key)))}
                    >
                      {column.label}
                    </DropdownMenuCheckboxItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setColumns(DEFAULT_VISIBLE_COLUMNS)} className="text-xs">Restore default columns</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                variant="outline"
                size="sm"
                aria-label={density === "compact" ? "Comfortable rows" : "Compact rows"}
                title={density === "compact" ? "Comfortable rows" : "Compact rows"}
                className="hidden h-8 w-8 rounded-lg border-slate-200 p-0 md:inline-flex"
                onClick={() => setDensity(density === "compact" ? "comfortable" : "compact")}
              >
                {density === "compact" ? <Rows3 className="h-3.5 w-3.5" /> : <Rows4 className="h-3.5 w-3.5" />}
              </Button>
              <QrExportButton
                filters={{ search: state.search, status: state.status, category: state.category, department: state.department, location: state.location }}
                label="Export QR"
                className="h-8 rounded-lg border-slate-200 bg-white px-2.5 text-xs font-bold text-[#a50f16]"
              />
            </div>
          </div>
        )}

        {/* Desktop table */}
        <div className={`relative hidden max-h-[calc(100vh-300px)] min-h-[320px] overflow-auto md:block ${query.isFetching && !query.isLoading ? "opacity-70 transition-opacity" : ""}`}>
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500 shadow-[inset_0_-1px_0_rgb(241,245,249)]">
              <tr>
                <th scope="col" className="w-12 py-3 pl-5 pr-2">
                  <HeaderCheckbox checked={allOnPageSelected} indeterminate={selectedOnPage > 0 && !allOnPageSelected} onChange={togglePage} />
                </th>
                <SortHeader label="Asset" field="name" state={state} onSort={sortBy} className="pl-2" />
                {visibleColumns.map(column => (
                  <SortHeader key={column.key} label={column.label} field={column.sortField} state={state} onSort={sortBy} />
                ))}
                <th scope="col" className="w-12 px-4 py-3"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {query.isLoading
                ? Array.from({ length: 8 }, (_, index) => <SkeletonRow key={index} cells={visibleColumns.length} pad={cellPad} />)
                : rows.map(row => (
                    <tr key={row.id} className={`group transition-colors ${selected.includes(row.id) ? "bg-[#fdf4f4]" : "hover:bg-slate-50/80"}`}>
                      <td className={`${cellPad} pl-5 pr-2`}>
                        <input aria-label={`Select ${row.name}`} type="checkbox" checked={selected.includes(row.id)} onChange={() => toggleRow(row.id)} className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-[#c5161d]" />
                      </td>
                      <td className={`${cellPad} px-2`}>
                        <Link href={`/assets/${row.id}`} className="flex min-w-[220px] items-center gap-3">
                          {density === "comfortable" && (
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#f7e8e9] text-[#c5161d]"><Package className="h-4 w-4" /></span>
                          )}
                          <span className="min-w-0">
                            <span className="block truncate font-bold text-slate-800 group-hover:text-[#a50f16]">{row.name}</span>
                            <span className="mt-0.5 block font-mono text-[11px] text-slate-400">
                              {row.assetId}
                              {row.subAssetId && <span className="ml-2">· {row.subAssetId}</span>}
                              {row.isDemo ? <span className="ml-2 rounded bg-amber-50 px-1 font-sans text-[10px] font-bold text-amber-700">DEMO</span> : null}
                            </span>
                          </span>
                        </Link>
                      </td>
                      {visibleColumns.map(column => (
                        <td key={column.key} className={`${cellPad} px-4 align-middle`}>
                          <Cell column={column.key} row={row} />
                        </td>
                      ))}
                      <td className={`${cellPad} px-4 text-right`}>
                        <Link href={`/assets/${row.id}`} aria-label={`Open ${row.assetId}`}>
                          <ArrowUpRight className="ml-auto h-4 w-4 text-slate-300 group-hover:text-[#c5161d]" />
                        </Link>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
          {!query.isLoading && !rows.length && <EmptyState filtered={activeFilterCount > 0} onReset={resetFilters} />}
        </div>

        {/* Mobile cards */}
        <div className="divide-y divide-slate-100 md:hidden">
          {rows.map(row => (
            <Link key={row.id} href={`/assets/${row.id}`} className="flex items-start gap-3 p-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#f7e8e9] text-[#c5161d]"><Package className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-bold text-slate-800">{row.name}</span>
                    <span className="mt-0.5 block font-mono text-[11px] text-slate-400">{row.assetId}</span>
                  </span>
                  <StatusBadge status={row.status} />
                </span>
                <span className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] text-slate-500">
                  <span className="truncate">{row.categoryName ?? "Uncategorized"}</span>
                  <span className="truncate">{row.locationName ?? "No location"}</span>
                  <span className="col-span-2 truncate">{row.assignedEmployeeName ?? "Unassigned"}</span>
                </span>
              </span>
            </Link>
          ))}
          {!query.isLoading && !rows.length && <EmptyState filtered={activeFilterCount > 0} onReset={resetFilters} />}
        </div>

        {/* Footer: page size and pagination */}
        <div className="flex flex-col items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 sm:flex-row">
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            Rows per page
            <select
              aria-label="Rows per page"
              value={state.pageSize}
              onChange={event => setPageSize(Number(event.target.value))}
              className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700"
            >
              {ASSET_PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <nav aria-label="Pagination" className="flex items-center gap-1">
            <PageButton label="First page" disabled={state.page <= 1} onClick={() => setState(s => ({ ...s, page: 1 }))}><ChevronsLeft className="h-4 w-4" /></PageButton>
            <PageButton label="Previous page" disabled={state.page <= 1} onClick={() => setState(s => ({ ...s, page: s.page - 1 }))}><ChevronLeft className="h-4 w-4" /></PageButton>
            <span className="hidden items-center gap-1 sm:flex">
              {pageWindow(state.page, pageCount).map((value, index) =>
                value === null ? (
                  <span key={`gap-${index}`} className="px-1 text-xs text-slate-400">…</span>
                ) : (
                  <button
                    key={value}
                    type="button"
                    aria-current={value === state.page ? "page" : undefined}
                    onClick={() => setState(s => ({ ...s, page: value }))}
                    className={`h-8 min-w-8 rounded-lg px-2 text-xs font-bold transition-colors ${value === state.page ? "bg-[#151a20] text-white" : "text-slate-600 hover:bg-slate-100"}`}
                  >
                    {value.toLocaleString("en-IN")}
                  </button>
                ),
              )}
            </span>
            <span className="px-2 text-xs font-semibold text-slate-500 sm:hidden">Page {state.page} of {pageCount}</span>
            <PageButton label="Next page" disabled={state.page >= pageCount} onClick={() => setState(s => ({ ...s, page: s.page + 1 }))}><ChevronRight className="h-4 w-4" /></PageButton>
            <PageButton label="Last page" disabled={state.page >= pageCount} onClick={() => setState(s => ({ ...s, page: pageCount }))}><ChevronsRight className="h-4 w-4" /></PageButton>
          </nav>
        </div>
      </section>
    </div>
  );
}

function Cell({ column, row }: { column: RegisterColumnKey; row: any }) {
  switch (column) {
    case "category":
      return (
        <>
          <p className="text-xs font-semibold text-slate-700">{row.categoryName ?? "—"}</p>
          {makeModel(row) && <p className="mt-0.5 truncate text-[11px] text-slate-400">{makeModel(row)}</p>}
        </>
      );
    case "serialNumber":
      return <span className="font-mono text-xs text-slate-600">{row.serialNumber ?? "—"}</span>;
    case "department":
      return <span className="text-xs text-slate-600">{row.departmentName ?? "—"}</span>;
    case "location":
      return row.locationName ? (
        <span className="flex items-center gap-1.5 text-xs text-slate-600"><MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />{row.locationName}</span>
      ) : (
        <span className="text-xs text-slate-400">No location</span>
      );
    case "owner":
      return row.assignedEmployeeName ? (
        <span className="flex items-center gap-1.5 text-xs text-slate-700"><UserRound className="h-3.5 w-3.5 shrink-0 text-slate-400" />{row.assignedEmployeeName}</span>
      ) : (
        <span className="text-xs text-slate-400">Unassigned</span>
      );
    case "condition":
      return <span className={`text-xs font-semibold ${conditionStyle[row.condition] ?? "text-slate-500"}`}>{conditionLabel[row.condition] ?? row.condition}</span>;
    case "status":
      return <StatusBadge status={row.status} />;
    case "updatedAt":
      return <span className="whitespace-nowrap text-xs text-slate-500">{formatActivity(row.lastActivityAt)}</span>;
  }
}

/** Brand and model, unless the asset name already says exactly that. */
function makeModel(row: any) {
  const text = [row.brand, row.model].filter(Boolean).join(" ");
  return text && text.toLowerCase() !== String(row.name ?? "").toLowerCase() ? text : "";
}

function SortHeader({ label, field, state, onSort, className = "" }: { label: string; field: AssetSortField; state: RegisterState; onSort: (field: AssetSortField) => void; className?: string }) {
  const active = state.sortBy === field;
  const Icon = !active ? ArrowUpDown : state.sortDir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" aria-sort={active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none"} className={`px-4 py-2 ${className}`}>
      <button
        type="button"
        onClick={() => onSort(field)}
        title={`Sort by ${label.toLowerCase()}`}
        className={`-mx-1.5 inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 uppercase tracking-[0.08em] transition-colors hover:bg-slate-200/60 hover:text-slate-800 ${active ? "text-slate-900" : ""}`}
      >
        {label}
        <Icon className={`h-3.5 w-3.5 ${active ? "text-[#c5161d]" : "text-slate-300"}`} />
      </button>
    </th>
  );
}

function HeaderCheckbox({ checked, indeterminate, onChange }: { checked: boolean; indeterminate: boolean; onChange: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" aria-label="Select all on this page" checked={checked} onChange={onChange} className="h-4 w-4 cursor-pointer rounded border-slate-300 accent-[#c5161d]" />;
}

/** Sorting on phones, where there are no column headers to click. */
function MobileSort({ state, onChange }: { state: RegisterState; onChange: (field: AssetSortField) => void }) {
  const fields = useMemo(() => [{ field: "name" as AssetSortField, label: "Asset name" }, ...REGISTER_COLUMNS.map(column => ({ field: column.sortField as AssetSortField, label: column.label }))], []);
  return (
    <select
      aria-label="Sort by"
      value={state.sortBy}
      onChange={event => onChange(event.target.value as AssetSortField)}
      className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-bold text-slate-700 md:hidden"
    >
      {fields.map(item => (
        <option key={item.field} value={item.field}>
          {item.label} {state.sortBy === item.field ? (state.sortDir === "asc" ? "↑" : "↓") : ""}
        </option>
      ))}
    </select>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][] }) {
  const active = value !== "all";
  return (
    <select
      aria-label={label}
      value={value}
      onChange={event => onChange(event.target.value)}
      className={`h-10 w-full min-w-0 rounded-xl border px-3 text-sm shadow-none outline-none transition-colors focus:border-[#7dcac4] focus:ring-2 focus:ring-[#ccebe7] ${active ? "border-[#e7bfc2] bg-[#fdf4f4] font-semibold text-[#7f0d12]" : "border-slate-200 bg-white text-slate-700"}`}
    >
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  );
}

function PageButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button type="button" variant="outline" size="icon" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="h-8 w-8 rounded-lg border-slate-200">
      {children}
    </Button>
  );
}

function StatusBadge({ status }: { status: string }) {
  return <Badge variant="outline" className={`whitespace-nowrap ${statusStyle[status] ?? "border-slate-200 bg-slate-100 text-slate-500"}`}>{statusLabel[status] ?? status}</Badge>;
}

function SkeletonRow({ cells, pad }: { cells: number; pad: string }) {
  return (
    <tr aria-hidden="true">
      <td className={`${pad} pl-5 pr-2`}><div className="h-4 w-4 rounded bg-slate-100" /></td>
      <td className={`${pad} px-2`}><div className="h-4 w-48 animate-pulse rounded bg-slate-100" /><div className="mt-1.5 h-3 w-24 animate-pulse rounded bg-slate-100" /></td>
      {Array.from({ length: cells }, (_, index) => <td key={index} className={`${pad} px-4`}><div className="h-4 w-20 animate-pulse rounded bg-slate-100" /></td>)}
      <td />
    </tr>
  );
}

function EmptyState({ filtered, onReset }: { filtered: boolean; onReset: () => void }) {
  return (
    <div className="p-12 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f7e8e9] text-[#c5161d]"><Search className="h-5 w-5" /></div>
      <p className="mt-4 text-sm font-bold text-slate-700">{filtered ? "No assets match these filters" : "No assets registered yet"}</p>
      <p className="mt-1 text-xs text-slate-400">{filtered ? "Try a broader search or clear the filters." : "Register the first asset or import a CSV."}</p>
      {filtered && <Button variant="outline" size="sm" className="mt-4 rounded-lg" onClick={onReset}>Clear filters</Button>}
    </div>
  );
}

/** Today shows the time, this year shows the date, older shows the year too. */
export function formatActivity(value: Date | string | null | undefined, now = new Date()) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  if (date.toDateString() === now.toDateString()) return `Today, ${date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}`;
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

