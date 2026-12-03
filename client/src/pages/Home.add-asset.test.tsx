// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("wouter", () => ({
  Link: ({ href, children, onClick, ...props }: any) => (
    <a href={href} onClick={(event) => {
      onClick?.(event);
      if (!event.defaultPrevented) navigate(href);
    }} {...props}>{children}</a>
  ),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    asset: {
      dashboard: { useQuery: () => ({ isLoading: false, data: { kpis: { total: 9, available: 3, inUse: 3, needsAttention: 2, assigned: 1, checkedOut: 2, underMaintenance: 1, damaged: 0, lost: 1, retired: 1, conditionReview: 1, utilization: 33, totalCost: 123456789, dueWarranty: 0, maintenanceDue: 0 }, status: [{ key: "available", name: "Available", value: 3 }, { key: "assigned", name: "Assigned", value: 1 }, { key: "checked_out", name: "Checked Out", value: 2 }, { key: "under_maintenance", name: "Under Maintenance", value: 1 }, { key: "lost", name: "Lost", value: 1 }, { key: "damaged", name: "Damaged", value: 1 }, { key: "retired", name: "Retired", value: 1 }, { key: "disposed", name: "Disposed", value: 0 }], conditions: [{ key: "good", name: "Good", value: 7 }, { key: "damaged", name: "Damaged", value: 1 }], categories: [], departments: [], activity: [], warranty: [] }, refetch: vi.fn() }) },
      seedDemo: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
    },
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/button", () => ({ Button: ({ children, ...props }: any) => <button {...props}>{children}</button> }));
vi.mock("recharts", () => {
  const Box = ({ children }: any) => <div>{children}</div>;
  const Empty = () => null;
  return { Bar: Empty, BarChart: Box, CartesianGrid: Empty, Cell: Empty, Line: Empty, LineChart: Box, Pie: Empty, PieChart: Box, ResponsiveContainer: Box, Tooltip: Empty, XAxis: Empty, YAxis: Empty };
});

import Home from "./Home";

afterEach(() => { cleanup(); navigate.mockReset(); });

describe("Home Add asset CTA", () => {
  it("renders current statuses separately from actions and condition signals", () => {
    render(<Home />);
    const statusCard = within(screen.getByTestId("asset-status-card"));
    expect(statusCard.getAllByText("Available").length).toBe(3);
    expect(statusCard.getAllByText("Checked Out").length).toBe(2);
    expect(statusCard.getByText("Under Maintenance")).toBeTruthy();
    expect(statusCard.getByText("Lost")).toBeTruthy();
    expect(statusCard.getByText("Retired")).toBeTruthy();
    expect(statusCard.getByText("Disposed")).toBeTruthy();
    expect(statusCard.queryByText("Assigned")).toBeNull();
    expect(statusCard.getByText("Check Out")).toBeTruthy();
    expect(statusCard.getByText("Check In")).toBeTruthy();
    expect(statusCard.getByText(/Condition signal · Damaged/)).toBeTruthy();
    expect(statusCard.getByText("Lifecycle flow")).toBeTruthy();
  });

  it("shows tiles that add up to Total, each linking to the matching asset list", () => {
    render(<Home />);
    const tile = (label: string) => screen.getAllByText(label).map(node => node.closest("a")).find(link => link?.querySelector("p, span, div")) as HTMLAnchorElement;
    expect(screen.getByText("incl. 1 retired / disposed")).toBeTruthy();
    expect(screen.getByText(/2 checked out · 1 assigned · 33% utilization/)).toBeTruthy();
    expect(screen.getByText(/1 maintenance · 0 damaged · 1 lost/)).toBeTruthy();
    const split = within(screen.getByTestId("status-split"));
    expect(split.getByText(/3 \+ 3 \+ 2 \+ 1 =/)).toBeTruthy();
    const hrefs = split.getAllByRole("link").map(link => link.getAttribute("href"));
    expect(hrefs).toEqual(["/assets?status=available", "/assets?status=group:in_use", "/assets?status=group:needs_attention", "/assets?status=group:retired", "/assets?status=review:condition"]);
    expect(screen.getByTestId("condition-review").textContent).toContain("1 asset is in service but marked Damaged or Critical");
    const tileHrefs = ["Available", "In use", "Needs attention"].map(label => tile(label)?.getAttribute("href"));
    expect(tileHrefs).toContain("/assets?status=group:in_use");
    expect(tileHrefs).toContain("/assets?status=group:needs_attention");
  });

  it("shows total asset value in crore with the exact rupee amount underneath", () => {
    render(<Home />);
    expect(screen.getByTestId("total-value").textContent).toBe("₹12.35 Cr");
    expect(screen.getByTestId("total-value-exact").textContent).toBe("₹12,34,56,789 exact");
    expect(document.body.textContent).not.toMatch(/USD|\$/);
  });

  it("navigates to the Registration page when clicked", () => {
    render(<Home />);
    const addAsset = screen.getByRole("link", { name: /Add asset/i });
    expect(addAsset.getAttribute("href")).toBe("/assets/new");
    fireEvent.click(addAsset);
    expect(navigate).toHaveBeenCalledWith("/assets/new");
  });
});
