// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PhysicalVerificationPanel } from "./PhysicalVerificationPanel";
import type { VerificationRow } from "@shared/physicalVerification";

const mocks = vi.hoisted(() => ({ report: {} as any, export: vi.fn(), review: vi.fn(), cycle: vi.fn() }));
// New Photos & Documents components have their own tests.
vi.mock("@/components/PhotoComparisonReview", () => ({ PhotoComparisonReview: () => null }));
vi.mock("@/lib/trpc", () => ({
  trpc: { useUtils: () => ({}), asset: { verification: {
    report: { useQuery: () => mocks.report },
    review: { useMutation: () => ({ mutate: mocks.review }) },
    startCycle: { useMutation: () => ({ mutate: mocks.cycle }) },
  } } },
}));
vi.mock("@/lib/physicalVerificationXlsx", () => ({ downloadPhysicalVerificationXlsx: mocks.export }));

const row = (n: number, extra: Partial<VerificationRow> = {}): VerificationRow => ({
  id: n, assetDbId: n, assetCode: `AST-${String(n).padStart(3, "0")}`, assetName: `Asset ${n}`, category: n % 2 ? "IT" : "Furniture",
  status: n % 10 === 0 ? "Flagged" : n % 3 === 0 ? "Pending" : "Verified", employeeName: n % 4 === 0 ? "Riya Sharma" : "Arun Kumar", employeeCode: `E${n}`,
  date: "2026-11-16", time: "08:05", location: "Main Store", registeredLocation: "Main Store", condition: "good", photos: [], remarks: "",
  latestVerificationDate: "2026-11-16 08:05", review: "", ...extra,
});
const rows = Array.from({ length: 60 }, (_, index) => row(index + 1));
const codes = () => within(screen.getByRole("region", { name: "Verification records" })).queryAllByRole("link").map(link => link.textContent);
const range = () => screen.getByTestId("Verification records pages-range").textContent;

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/audit");
  mocks.report = { data: { cycle: { name: "Year-end count" }, rows, history: rows.slice(0, 30) }, refetch: vi.fn() };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("verification register pagination", () => {
  it("shows 25 rows per page with the full total and moves between pages", () => {
    render(<PhysicalVerificationPanel />);
    expect(codes()).toHaveLength(25);
    expect(codes()[0]).toBe("AST-001");
    expect(range()).toBe("Showing 1–25 of 60 assets");
    expect(screen.getByText("60 assets")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Verification records pages: next page" }));
    expect(codes()[0]).toBe("AST-026");
    fireEvent.click(screen.getByRole("button", { name: "Verification records pages: last page" }));
    expect(codes()).toEqual(["AST-051", "AST-052", "AST-053", "AST-054", "AST-055", "AST-056", "AST-057", "AST-058", "AST-059", "AST-060"]);
    expect(range()).toBe("Showing 51–60 of 60 assets");
    expect((screen.getByRole("button", { name: "Verification records pages: next page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Verification records pages: go to page"), { target: { value: "2" } });
    expect(codes()[0]).toBe("AST-026");
  });

  it("changes rows per page, remembers it, and goes back to page 1", () => {
    render(<PhysicalVerificationPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Verification records pages: next page" }));
    fireEvent.change(screen.getByLabelText("Verification records pages: rows per page"), { target: { value: "50" } });
    expect(codes()).toHaveLength(50);
    expect(codes()[0]).toBe("AST-001");
    expect(window.localStorage.getItem("av-verification-page-size")).toBe("50");
    cleanup();
    render(<PhysicalVerificationPanel />);
    expect(codes()).toHaveLength(50);
  });

  it("searches and filters across every page, restarting at page 1", () => {
    render(<PhysicalVerificationPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Verification records pages: last page" }));
    fireEvent.change(screen.getByLabelText("Asset / category"), { target: { value: "AST-05" } });
    expect(codes()).toEqual(["AST-050", "AST-051", "AST-052", "AST-053", "AST-054", "AST-055", "AST-056", "AST-057", "AST-058", "AST-059"]);
    expect(range()).toBe("Showing 1–10 of 10 assets");
    fireEvent.change(screen.getByLabelText("Asset / category"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter Flagged assets" }));
    expect(codes()).toEqual(["AST-010", "AST-020", "AST-030", "AST-040", "AST-050", "AST-060"]);
    expect(range()).toBe("Showing 1–6 of 6 assets");
  });

  it("keeps the summary counts and the export on all matching rows, not just the page", () => {
    render(<PhysicalVerificationPanel />);
    const flagged = within(screen.getByRole("button", { name: "Filter Flagged assets" })).getByText("6");
    expect(flagged).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Verification Status"), { target: { value: "Verified" } });
    fireEvent.click(screen.getByRole("button", { name: "Download Physical Verification Report (.xlsx)" }));
    const exported = mocks.export.mock.calls[0][0] as VerificationRow[];
    expect(exported).toHaveLength(rows.filter(item => item.status === "Verified").length);
    expect(exported.length).toBeGreaterThan(25);
    expect(mocks.export.mock.calls[0][1]).toBe("Year-end count");
  });

  it("opens the page that holds a #verification link and expands it", () => {
    window.history.replaceState(null, "", "/audit#verification-28");
    render(<PhysicalVerificationPanel />);
    expect(screen.getByRole("button", { name: /All history/ }).getAttribute("aria-pressed")).toBe("true");
    expect(codes()).toContain("AST-028");
    expect(range()).toBe("Showing 26–30 of 30 records");
    expect(document.getElementById("av-detail-28")).toBeTruthy();
  });

  it("switching to All history restarts at page 1 with its own total", () => {
    render(<PhysicalVerificationPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Verification records pages: next page" }));
    fireEvent.click(screen.getByRole("button", { name: /All history/ }));
    expect(range()).toBe("Showing 1–25 of 30 records");
    expect(codes()[0]).toBe("AST-001");
  });

  it("hides the page bar when nothing matches", () => {
    render(<PhysicalVerificationPanel />);
    fireEvent.change(screen.getByLabelText("Asset / category"), { target: { value: "nothing-matches" } });
    expect(screen.queryByRole("navigation", { name: "Verification records pages" })).toBeNull();
    expect(screen.getByText("No matching records")).toBeTruthy();
  });
});
