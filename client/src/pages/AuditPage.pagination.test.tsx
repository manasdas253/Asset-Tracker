// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

type Input = { search?: string; page: number; pageSize: number };
const state = vi.hoisted(() => ({ calls: [] as Input[], total: 35, previous: null as any }));
const event = (n: number) => ({ event: { id: n, title: `Event ${n}`, description: `Description ${n}`, eventType: "asset_updated", occurredAt: new Date(2026, 10, 1, 12, 0, 60 - n).toISOString() }, asset: { assetId: `AST-${n}` } });
// Emulates the server plus React Query's keepPreviousData: while a new page loads, the previous page's data is shown.
function useActivityPage(input: Input) {
  state.calls.push(input);
  const total = input.search ? 3 : state.total;
  const pages = Math.max(1, Math.ceil(total / input.pageSize));
  const page = Math.min(input.page, pages);
  const data = { rows: Array.from({ length: Math.max(0, Math.min(input.pageSize, total - (page - 1) * input.pageSize)) }, (_, i) => event((page - 1) * input.pageSize + i + 1)), total, page, pageSize: input.pageSize, pages };
  const key = JSON.stringify(input);
  if (state.previous && state.previous.key !== key && !state.previous.settled) {
    state.previous.settled = true;
    return { data: state.previous.data, isPlaceholderData: true, isFetching: true, isLoading: false, isError: false };
  }
  state.previous = { key, data, settled: false };
  return { data, isPlaceholderData: false, isFetching: false, isLoading: false, isError: false };
}
vi.mock("@/lib/trpc", () => ({ trpc: { asset: { activityPage: { useQuery: (input: Input) => useActivityPage(input) } }, useUtils: () => ({}) } }));
vi.mock("@/components/PhysicalVerificationPanel", () => ({ PhysicalVerificationPanel: () => null }));

import { AuditPage } from "./OperationsPages";

// OperationsPages relies on the app build's automatic JSX runtime; give the test renderer React the same way.
(globalThis as unknown as { React: typeof React }).React = React;

beforeEach(() => { state.calls = []; state.previous = null; window.localStorage.clear(); vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const range = () => screen.getByTestId("Activity trail pages-range").textContent;

describe("audit activity trail pagination", () => {
  it("asks the server for one page at a time and shows the total", () => {
    render(<AuditPage />);
    expect(state.calls.at(-1)).toEqual({ search: undefined, page: 1, pageSize: 10 });
    expect(range()).toBe("Showing 1–10 of 35 events");
  });

  it("stays on the requested page while it loads (does not snap back to page 1)", () => {
    render(<AuditPage />);
    fireEvent.click(screen.getByRole("button", { name: "Activity trail pages: next page" }));
    act(() => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole("button", { name: "Activity trail pages: next page" }));
    act(() => { vi.advanceTimersByTime(10); });
    expect(state.calls.at(-1)?.page).toBe(3);
    expect(range()).toBe("Showing 21–30 of 35 events");
  });

  it("searches on the server and restarts at page 1", () => {
    render(<AuditPage />);
    fireEvent.click(screen.getByRole("button", { name: "Activity trail pages: last page" }));
    fireEvent.change(screen.getByLabelText("Search activity trail"), { target: { value: " AST-1 " } });
    act(() => { vi.advanceTimersByTime(350); });
    expect(state.calls.at(-1)).toEqual({ search: "AST-1", page: 1, pageSize: 10 });
    expect(range()).toBe("Showing 1–3 of 3 events");
  });

  it("changes rows per page and remembers it", () => {
    render(<AuditPage />);
    fireEvent.change(screen.getByLabelText("Activity trail pages: rows per page"), { target: { value: "25" } });
    expect(state.calls.at(-1)?.pageSize).toBe(25);
    expect(window.localStorage.getItem("audit-activity-page-size")).toBe("25");
  });

  it("moves back to the last page if the current page stops existing", () => {
    render(<AuditPage />);
    fireEvent.click(screen.getByRole("button", { name: "Activity trail pages: last page" }));
    act(() => { vi.advanceTimersByTime(10); });
    state.total = 12; state.previous = null;
    fireEvent.change(screen.getByLabelText("Activity trail pages: rows per page"), { target: { value: "10" } });
    cleanup(); state.calls = [];
    render(<AuditPage />);
    expect(range()).toBe("Showing 1–10 of 12 events");
    state.total = 35;
  });
});
