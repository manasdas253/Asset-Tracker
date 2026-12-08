// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Row = { id: number; accountId: number | null; actor: string | null; action: string; outcome: string; assetId: number | null; ipAddress: string | null; details: string | null; occurredAt: Date };
const makeRows = (count: number): Row[] => Array.from({ length: count }, (_, index) => ({ id: count - index, accountId: 1, actor: "ADMIN001", action: "login", outcome: "success", assetId: null, ipAddress: "127.0.0.1", details: null, occurredAt: new Date(Date.UTC(2026, 0, 1) + (count - index) * 60_000) }));

const mocks = vi.hoisted(() => ({
  auditInput: vi.fn(),
  exportMutate: vi.fn(),
  exportOptions: undefined as undefined | { onSuccess: (rows: unknown[]) => void; onError: (error: { message: string }) => void },
  exportPending: false,
  auditRows: [] as unknown[],
  invalidateAudit: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ auth: { invalidate: vi.fn(), audit: { invalidate: mocks.invalidateAudit } } }),
  asset: { list: { useQuery: () => ({ data: { rows: [], total: 0 } }) }, registerFilters: { useQuery: () => ({ data: { categories: [], departments: [], locations: [] } }) } },
  auth: {
    accounts: { useQuery: () => ({ data: [], isError: false }) },
    permissions: { useQuery: () => ({ data: [], isError: false, isFetching: false }) },
    scopeGrants: { useQuery: () => ({ data: [], isError: false, isFetching: false }) },
    audit: { useQuery: (input: unknown) => { mocks.auditInput(input); return { data: mocks.auditRows }; } },
    auditExport: { useMutation: (options: typeof mocks.exportOptions) => { mocks.exportOptions = options; return { mutate: mocks.exportMutate, isPending: mocks.exportPending }; } },
    registerEmployee: { useMutation: mocks.mutation }, resetPassword: { useMutation: mocks.mutation }, setActive: { useMutation: mocks.mutation }, setAssetPermission: { useMutation: mocks.mutation }, setScopeGrant: { useMutation: mocks.mutation },
  },
} }));
vi.mock("@/lib/securityAuditExcelExport", () => ({ downloadSecurityAuditXlsx: mocks.download }));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: mocks.success } }));

import { EmployeeAccountsPage } from "./AccountPages";
(globalThis as unknown as { React: typeof React }).React = React;
afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.exportPending = false; });

// The security audit is the only table on the Employee access page.
const auditTable = () => screen.getByRole("table");

describe("Employee access security audit", () => {
  it("keeps the on-screen list on the latest-100 query and shows those rows", () => {
    mocks.auditRows = makeRows(100);
    render(<EmployeeAccountsPage />);
    expect(mocks.auditInput).toHaveBeenCalledWith({ page: 1 });
    expect(screen.getByText("Security audit (latest 100)")).toBeTruthy();
    expect(within(auditTable()).getAllByRole("row")).toHaveLength(101);
    expect(within(auditTable()).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Time", "Actor", "Action", "Result", "Details"]);
  });

  it("downloads every exported record, not just the 100 on screen", () => {
    mocks.auditRows = makeRows(100);
    render(<EmployeeAccountsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Download Excel" }));
    expect(mocks.exportMutate).toHaveBeenCalledTimes(1);
    const all = makeRows(250);
    mocks.exportOptions!.onSuccess(all);
    expect(mocks.download).toHaveBeenCalledWith(all);
    expect(mocks.download.mock.calls[0][0]).toHaveLength(250);
    expect(mocks.success).toHaveBeenCalledWith("Exported 250 security audit records.");
    expect(mocks.invalidateAudit).toHaveBeenCalled();
    // The on-screen table is unchanged by the export.
    expect(within(auditTable()).getAllByRole("row")).toHaveLength(101);
  });

  it("disables the button while the export runs and reports server errors", () => {
    mocks.exportPending = true;
    render(<EmployeeAccountsPage />);
    const button = screen.getByRole("button", { name: "Preparing Excel..." }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    mocks.exportOptions!.onError({ message: "Forbidden" });
    expect(mocks.error).toHaveBeenCalledWith("Forbidden");
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("reports a failure to build the file instead of crashing", () => {
    mocks.download.mockImplementationOnce(() => { throw new Error("boom"); });
    render(<EmployeeAccountsPage />);
    mocks.exportOptions!.onSuccess(makeRows(3));
    expect(mocks.error).toHaveBeenCalledWith("Could not create the Excel file.");
  });
});
