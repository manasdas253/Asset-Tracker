// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ input: vi.fn(), result: { data: undefined as unknown, isLoading: false, isError: false } }));
vi.mock("@/lib/trpc", () => ({ trpc: { asset: { accessible: { useQuery: (input: unknown) => { mocks.input(input); return mocks.result; } } } } }));

import EmployeeAssetsPage from "./EmployeeAssetsPage";
(globalThis as unknown as { React: typeof React }).React = React;
afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.result = { data: undefined, isLoading: false, isError: false }; });

const row = (id: number, assetId: string, extra: Record<string, unknown> = {}) => ({ id, assetId, name: `Asset ${assetId}`, departmentName: "IT", locationName: "Hyderabad HQ", status: "available", ...extra });

describe("Employee My assets page", () => {
  it("lists only what the server returns, with links to each asset", () => {
    mocks.result = { data: { rows: [row(4, "DEP-1"), row(9, "LOC-1", { departmentName: null, status: "checked_out" })], total: 2, page: 1, pageSize: 25 }, isLoading: false, isError: false };
    render(<EmployeeAssetsPage />);
    expect(mocks.input).toHaveBeenLastCalledWith({ search: undefined, page: 1, pageSize: 25, sortBy: "assetId", sortDir: "asc" });
    expect(screen.getByRole("link", { name: "DEP-1" }).getAttribute("href")).toBe("/assets/4");
    expect(screen.getByRole("link", { name: "LOC-1" }).getAttribute("href")).toBe("/assets/9");
    expect(screen.getByText("Checked out")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("Showing 1–2 of 2")).toBeTruthy();
  });

  it("searches on the server and returns to page 1", () => {
    mocks.result = { data: { rows: Array.from({ length: 25 }, (_, index) => row(index + 1, `A-${index + 1}`)), total: 30, page: 1, pageSize: 25 }, isLoading: false, isError: false };
    render(<EmployeeAssetsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(mocks.input).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    fireEvent.change(screen.getByLabelText("Search my assets"), { target: { value: " laptop " } });
    expect(mocks.input).toHaveBeenLastCalledWith(expect.objectContaining({ search: "laptop", page: 1 }));
  });

  it("explains when nothing has been shared yet", () => {
    mocks.result = { data: { rows: [], total: 0, page: 1, pageSize: 25 }, isLoading: false, isError: false };
    render(<EmployeeAssetsPage />);
    expect(screen.getByText(/No assets have been shared with you yet/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("reports a load failure", () => {
    mocks.result = { data: undefined, isLoading: false, isError: true };
    render(<EmployeeAssetsPage />);
    expect(screen.getByRole("alert").textContent).toContain("Could not load your assets");
  });
});
