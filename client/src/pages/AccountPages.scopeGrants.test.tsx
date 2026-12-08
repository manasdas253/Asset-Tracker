// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  scopeMutate: vi.fn(),
  assetMutate: vi.fn(),
  scopeQueryInput: vi.fn(),
  scopeGrants: [] as { scopeType: "department" | "location"; scopeValue: string }[],
  scopeFetching: false,
  options: { categories: [] as string[], departments: ["Finance", "IT"], locations: ["Chennai Plant", "Pune Office"] },
  assetGrants: [{ assetId: 11 }],
  error: vi.fn(),
  mutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ auth: { invalidate: vi.fn(), audit: { invalidate: vi.fn() } } }),
  asset: {
    list: { useQuery: () => ({ data: { rows: [{ id: 11, assetId: "AST-011", name: "Granted laptop" }, { id: 12, assetId: "AST-012", name: "Other laptop" }], total: 2 } }) },
    registerFilters: { useQuery: () => ({ data: mocks.options, isError: false }) },
  },
  auth: {
    accounts: { useQuery: () => ({ data: [{ id: 7, name: "Asha", employeeId: "EMP007", role: "employee", isActive: true, mustChangePassword: false }], isError: false }) },
    permissions: { useQuery: () => ({ data: mocks.assetGrants, isError: false, isFetching: false }) },
    scopeGrants: { useQuery: (input: unknown) => { mocks.scopeQueryInput(input); return { data: mocks.scopeGrants, isError: false, isFetching: mocks.scopeFetching }; } },
    audit: { useQuery: () => ({ data: [] }) },
    auditExport: { useMutation: mocks.mutation },
    setScopeGrant: { useMutation: () => ({ mutate: mocks.scopeMutate, isPending: false }) },
    setAssetPermission: { useMutation: () => ({ mutate: mocks.assetMutate, isPending: false }) },
    registerEmployee: { useMutation: mocks.mutation }, resetPassword: { useMutation: mocks.mutation }, setActive: { useMutation: mocks.mutation },
  },
} }));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: vi.fn() } }));

import { EmployeeAccountsPage } from "./AccountPages";
(globalThis as unknown as { React: typeof React }).React = React;
beforeEach(() => { mocks.scopeGrants = [{ scopeType: "department", scopeValue: "IT" }]; mocks.scopeFetching = false; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
function openPermissions() {
  render(<EmployeeAccountsPage />);
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
}

describe("Employee Access → Permissions: department and location grants", () => {
  it("lists every department and location with current grants checked", () => {
    openPermissions();
    expect(mocks.scopeQueryInput).toHaveBeenLastCalledWith({ accountId: 7 });
    expect(screen.getByRole("group", { name: "Department access" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Location access" })).toBeTruthy();
    expect(box("Department access: IT").checked).toBe(true);
    expect(box("Department access: Finance").checked).toBe(false);
    expect(box("Location access: Chennai Plant").checked).toBe(false);
    expect(box("Location access: Pune Office").checked).toBe(false);
    expect(screen.getByText("1 granted")).toBeTruthy();
    expect(screen.getByText("No locations granted")).toBeTruthy();
  });

  it("grants one or more departments and locations and revokes them", () => {
    openPermissions();
    fireEvent.click(box("Department access: Finance"));
    fireEvent.click(box("Location access: Chennai Plant"));
    fireEvent.click(box("Location access: Pune Office"));
    fireEvent.click(box("Department access: IT"));
    expect(mocks.scopeMutate.mock.calls.map(call => call[0])).toEqual([
      { accountId: 7, scopeType: "department", value: "Finance", allowed: true },
      { accountId: 7, scopeType: "location", value: "Chennai Plant", allowed: true },
      { accountId: 7, scopeType: "location", value: "Pune Office", allowed: true },
      { accountId: 7, scopeType: "department", value: "IT", allowed: false },
    ]);
  });

  it("matches grants case-insensitively and revokes using the stored spelling", () => {
    mocks.scopeGrants = [{ scopeType: "department", scopeValue: "it" }];
    openPermissions();
    expect(box("Department access: IT").checked).toBe(true);
    fireEvent.click(box("Department access: IT"));
    expect(mocks.scopeMutate).toHaveBeenCalledWith({ accountId: 7, scopeType: "department", value: "it", allowed: false });
  });

  it("keeps a grant for a removed location visible so it can be revoked", () => {
    mocks.scopeGrants = [{ scopeType: "location", scopeValue: "Old Depot" }];
    openPermissions();
    expect(screen.getByText("(no longer in the register)")).toBeTruthy();
    expect(box("Location access: Old Depot").checked).toBe(true);
    fireEvent.click(box("Location access: Old Depot"));
    expect(mocks.scopeMutate).toHaveBeenCalledWith({ accountId: 7, scopeType: "location", value: "Old Depot", allowed: false });
  });

  it("disables the pickers while grants reload", () => {
    mocks.scopeFetching = true;
    openPermissions();
    expect(box("Department access: Finance").disabled).toBe(true);
  });

  it("keeps individual asset grants working as before", () => {
    openPermissions();
    expect(screen.getByText("Individual assets")).toBeTruthy();
    const granted = screen.getByText("AST-011").closest("label")!.querySelector("input")!;
    const other = screen.getByText("AST-012").closest("label")!.querySelector("input")!;
    expect(granted.checked).toBe(true);
    expect(other.checked).toBe(false);
    fireEvent.click(other);
    expect(mocks.assetMutate).toHaveBeenCalledWith({ accountId: 7, assetId: 12, allowed: true });
    expect(mocks.scopeMutate).not.toHaveBeenCalled();
  });
});
