// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listQuery = vi.fn();
const rows = Array.from({ length: 25 }, (_, index) => ({ id: index + 1, assetId: `IIMS-${String(index + 1).padStart(4, "0")}`, name: `Laptop ${index + 1}`, status: "available", condition: "good", categoryName: "IT Equipment", locationName: "Hyderabad HQ", departmentName: "IT", assignedEmployeeName: null, serialNumber: `SN-${index}`, lastActivityAt: new Date("2026-12-03T10:00:00Z"), isDemo: 0 }));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    asset: {
      list: { useQuery: (input: unknown) => { listQuery(input); return { isLoading: false, isFetching: false, data: { rows, total: 5035, page: 1, pageSize: 25 } }; } },
      catalog: { useQuery: () => ({ data: { categories: [], departments: [], locations: [] } }) },
    },
  },
}));
vi.mock("@/components/QrExportButton", () => ({ QrExportButton: () => <button type="button">Export QR</button> }));
vi.mock("wouter", () => ({ Link: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));

import { AssetRegistry, formatActivity } from "./AssetRegister";

const lastInput = () => listQuery.mock.calls.at(-1)?.[0];

beforeEach(() => { window.history.replaceState({}, "", "/assets"); window.localStorage.clear(); listQuery.mockClear(); });
afterEach(() => cleanup());

describe("asset register", () => {
  it("shows 25 rows by default with a clear range and total", () => {
    render(<AssetRegistry />);
    expect(lastInput()).toMatchObject({ page: 1, pageSize: 25, sortBy: "updatedAt", sortDir: "desc" });
    expect(screen.getByText("1–25")).toBeTruthy();
    expect(screen.getByText("5,035")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Laptop \d+/ }).length).toBeGreaterThanOrEqual(25);
  });

  it("changes page size, remembers it, and returns to page 1", () => {
    render(<AssetRegistry />);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(lastInput()).toMatchObject({ page: 2 });
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "100" } });
    expect(lastInput()).toMatchObject({ page: 1, pageSize: 100 });
    expect(window.localStorage.getItem("assetRegister.pageSize.v1")).toBe("100");
    expect(window.location.search).toContain("size=100");
  });

  it("sorts when a column heading is clicked and flips on the second click", () => {
    render(<AssetRegistry />);
    fireEvent.click(screen.getByRole("button", { name: /Status/ }));
    expect(lastInput()).toMatchObject({ sortBy: "status", sortDir: "asc" });
    fireEvent.click(screen.getByRole("button", { name: /Status/ }));
    expect(lastInput()).toMatchObject({ sortBy: "status", sortDir: "desc" });
    expect(screen.getByRole("columnheader", { name: /Status/ }).getAttribute("aria-sort")).toBe("descending");
    expect(window.location.search).toContain("sort=status");
  });

  it("restores sort and page from a shared link", () => {
    window.history.replaceState({}, "", "/assets?sort=assetId&dir=asc&page=4&size=50");
    render(<AssetRegistry />);
    expect(lastInput()).toMatchObject({ sortBy: "assetId", sortDir: "asc", page: 4, pageSize: 50 });
  });

  it("resets to page 1 when a filter changes", () => {
    window.history.replaceState({}, "", "/assets?page=5");
    render(<AssetRegistry />);
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "available" } });
    expect(lastInput()).toMatchObject({ page: 1, status: "available" });
  });

  it("selects the whole page and shows the bulk action bar", () => {
    render(<AssetRegistry />);
    fireEvent.click(screen.getByLabelText("Select all on this page"));
    expect(screen.getByText("25 selected")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Print labels/ }).getAttribute("href")).toContain("ids=1,2,3");
  });
});

describe("activity dates", () => {
  it("adds the year only when it isn't the current year", () => {
    const now = new Date("2026-12-04T10:00:00");
    expect(formatActivity("2026-11-14T10:00:00", now)).not.toMatch(/2026/);
    expect(formatActivity("2025-11-14T10:00:00", now)).toMatch(/2025/);
    expect(formatActivity(null, now)).toBe("—");
  });
});
