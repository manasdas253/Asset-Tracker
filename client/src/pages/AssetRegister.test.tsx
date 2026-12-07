// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listQuery = vi.fn();
const rows = Array.from({ length: 25 }, (_, index) => ({ id: index + 1, assetId: `IIMS-${String(index + 1).padStart(4, "0")}`, name: `Laptop ${index + 1}`, status: "available", condition: "good", categoryName: "IT Equipment", locationName: "Hyderabad HQ", departmentName: "IT", assignedEmployeeName: null, serialNumber: `SN-${index}`, lastActivityAt: new Date("2026-12-03T10:00:00Z"), isDemo: 0 }));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    asset: {
      list: { useQuery: (input: unknown) => { listQuery(input); return { isLoading: false, isFetching: false, data: { rows, total: 5035, page: 1, pageSize: 25 } }; } },
      registerFilters: { useQuery: () => ({ data: { categories: ["Furniture", "IT Equipment"], departments: ["Finance", "IT"], locations: ["Hyderabad HQ", "Pune Office"] } }) },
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

describe("asset register filters", () => {
  const optionsOf = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map(option => option.textContent);
  const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("lists the department, location and category values the assets use", () => {
    render(<AssetRegistry />);
    expect(optionsOf("Category")).toEqual(["All categories", "Furniture", "IT Equipment"]);
    expect(optionsOf("Department")).toEqual(["All departments", "Finance", "IT"]);
    expect(optionsOf("Location")).toEqual(["All locations", "Hyderabad HQ", "Pune Office"]);
  });

  it.each([
    ["Department", "department", "Finance"],
    ["Location", "location", "Pune Office"],
    ["Category", "category", "Furniture"],
  ] as const)("filters by %s on its own", (label, key, value) => {
    render(<AssetRegistry />);
    choose(label, value);
    const others = { status: "all", category: "all", department: "all", location: "all", [key]: value };
    expect(lastInput()).toMatchObject({ ...others, page: 1 });
    expect(lastInput().search).toBeUndefined();
    expect(window.location.search).toContain(`${key}=${encodeURIComponent(value).replace(/%20/g, "+")}`);
  });

  it("combines department, location and category with status and search", () => {
    vi.useFakeTimers();
    try {
      render(<AssetRegistry />);
      choose("Status", "available");
      choose("Department", "IT");
      choose("Location", "Hyderabad HQ");
      choose("Category", "IT Equipment");
      fireEvent.change(screen.getByLabelText("Search the register"), { target: { value: "Laptop" } });
      act(() => { vi.advanceTimersByTime(350); });
      expect(lastInput()).toMatchObject({ search: "Laptop", status: "available", department: "IT", location: "Hyderabad HQ", category: "IT Equipment", page: 1 });
      expect(screen.getByRole("button", { name: /Reset \(5\)/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: /Reset/ }));
      act(() => { vi.advanceTimersByTime(350); });
      expect(lastInput()).toMatchObject({ status: "all", department: "all", location: "all", category: "all", page: 1 });
      expect(lastInput().search).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the Status filter working as before", () => {
    window.history.replaceState({}, "", "/assets?status=checked_out");
    render(<AssetRegistry />);
    expect((screen.getByLabelText("Status") as HTMLSelectElement).value).toBe("checked_out");
    expect(lastInput()).toMatchObject({ status: "checked_out", department: "all", location: "all", category: "all" });
    choose("Status", "all");
    expect(lastInput()).toMatchObject({ status: "all" });
  });

  it("restores filters from a shared link, even a value no asset uses any more", () => {
    window.history.replaceState({}, "", "/assets?department=Retired+Dept&location=Pune+Office&status=available");
    render(<AssetRegistry />);
    expect((screen.getByLabelText("Department") as HTMLSelectElement).value).toBe("Retired Dept");
    expect(optionsOf("Department")).toContain("Retired Dept");
    expect(lastInput()).toMatchObject({ department: "Retired Dept", location: "Pune Office", status: "available" });
  });
});
