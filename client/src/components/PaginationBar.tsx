import React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;

/** Page count for a total (at least 1, so "Page 1 of 1" shows for empty lists). */
export function totalPages(total: number, pageSize: number) {
  return Math.max(1, Math.ceil(Math.max(0, total) / Math.max(1, pageSize)));
}

/** Keeps a page inside 1…pages. */
export function clampToPages(page: number, pages: number) {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(1, Math.floor(page)), Math.max(1, pages));
}

/** "Showing 26–50 of 5,037". */
export function rangeText(page: number, pageSize: number, total: number) {
  if (total <= 0) return "Showing 0 of 0";
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  return `Showing ${first.toLocaleString("en-IN")}–${last.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")}`;
}

/** Reads a remembered page size, falling back when missing, invalid or storage is blocked. */
export function readPageSize(key: string, fallback: number) {
  try {
    const value = Number(window.localStorage.getItem(key));
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function savePageSize(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* storage blocked: the choice simply isn't remembered */
  }
}

/**
 * Records-per-page, total count and First / Prev / page picker / Next / Last.
 * Every control has its own label so screen readers and tests can tell two bars apart.
 */
export function PaginationBar({
  label,
  itemLabel,
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  className = "",
  busy = false,
}: {
  label: string;
  itemLabel: string;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  className?: string;
  busy?: boolean;
}) {
  const pages = totalPages(total, pageSize);
  const current = clampToPages(page, pages);
  const button = "inline-flex h-8 min-w-8 items-center justify-center rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-600 transition hover:border-[#e7bfc2] hover:text-[#a50f16] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:text-slate-600";
  return (
    <nav aria-label={label} aria-busy={busy} className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
        <span role="status" aria-live="polite" data-testid={`${label}-range`}>
          {rangeText(current, pageSize, total)} {itemLabel}
        </span>
        <label className="flex items-center gap-2">
          <span>Rows per page</span>
          <select
            aria-label={`${label}: rows per page`}
            className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
            value={pageSize}
            onChange={event => onPageSizeChange(Number(event.target.value))}
          >
            {PAGE_SIZE_OPTIONS.map(option => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" className={button} disabled={current <= 1} onClick={() => onPageChange(1)} aria-label={`${label}: first page`}><ChevronsLeft size={14} /></button>
        <button type="button" className={button} disabled={current <= 1} onClick={() => onPageChange(current - 1)} aria-label={`${label}: previous page`}><ChevronLeft size={14} /></button>
        <select
          aria-label={`${label}: go to page`}
          className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
          value={current}
          onChange={event => onPageChange(Number(event.target.value))}
        >
          {Array.from({ length: pages }, (_, index) => <option key={index + 1} value={index + 1}>Page {index + 1} of {pages}</option>)}
        </select>
        <button type="button" className={button} disabled={current >= pages} onClick={() => onPageChange(current + 1)} aria-label={`${label}: next page`}><ChevronRight size={14} /></button>
        <button type="button" className={button} disabled={current >= pages} onClick={() => onPageChange(pages)} aria-label={`${label}: last page`}><ChevronsRight size={14} /></button>
      </div>
    </nav>
  );
}
