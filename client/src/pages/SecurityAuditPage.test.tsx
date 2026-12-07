// @vitest-environment jsdom
import React from "react";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

const state = vi.hoisted(() => ({
  listInputs: [] as Array<Record<string, unknown>>,
  exportRows: vi.fn(),
  rows: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      securityAudit: { exportRows: { fetch: state.exportRows } },
    }),
    securityAudit: {
      filterOptions: {
        useQuery: () => ({
          data: {
            users: [
              { loginId: "ADMIN001", name: "Admin One" },
              { loginId: "EMP001", name: null },
            ],
            actions: ["asset_updated", "login"],
          },
        }),
      },
      list: {
        useQuery: (input: Record<string, unknown>) => {
          state.listInputs.push(input);
          return {
            data: {
              rows: state.rows,
              total: state.rows.length,
              page: 1,
              pageSize: 25,
              pages: 1,
            },
            isLoading: false,
            isError: false,
            isFetching: false,
          };
        },
      },
    },
  },
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { SecurityAuditPage } from "./SecurityAuditPage";

(globalThis as unknown as { React: typeof React }).React = React;

const entry = {
  id: 7,
  occurredAt: new Date(2026, 11, 7, 14, 5, 9),
  userId: "ADMIN001",
  userName: "Admin One",
  action: "asset_updated",
  outcome: "success",
  targetType: "asset",
  targetId: "1",
  targetLabel: "AST-001 · Office laptop",
  changes: [
    { field: "Location Name", before: "Hyderabad HO", after: "Pune Office" },
  ],
  details: null,
  ipAddress: "10.0.0.5",
};

let downloaded: Blob | undefined;
beforeEach(() => {
  state.listInputs = [];
  state.rows = [entry];
  state.exportRows.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  downloaded = undefined;
  window.localStorage.clear();
  URL.createObjectURL = vi.fn((blob: Blob) => {
    downloaded = blob;
    return "blob:test";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Security audit report page", () => {
  it("shows who did what, when, to which record, with before/after values", () => {
    render(<SecurityAuditPage />);
    const table = within(screen.getByRole("table"));
    for (const text of [
      "ADMIN001",
      "Admin One",
      "Asset edited",
      "Success",
      "AST-001 · Office laptop",
    ])
      expect(table.getByText(text)).toBeTruthy();
    expect(table.getByText(/Hyderabad HO → Pune Office/)).toBeTruthy();
    // Read-only: no edit or delete controls for entries.
    expect(
      screen.queryByRole("button", { name: /delete|edit|remove/i })
    ).toBeNull();
  });

  it("filters by user, date range, action and outcome", () => {
    render(<SecurityAuditPage />);
    fireEvent.change(screen.getByLabelText("Filter by user"), {
      target: { value: "EMP001" },
    });
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-12-01" },
    });
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-12-07" },
    });
    fireEvent.change(screen.getByLabelText("Filter by action"), {
      target: { value: "login" },
    });
    fireEvent.change(screen.getByLabelText("Filter by outcome"), {
      target: { value: "denied" },
    });
    const last = state.listInputs.at(-1)!;
    expect(last).toMatchObject({
      user: "EMP001",
      action: "login",
      outcome: "denied",
      page: 1,
    });
    expect((last.from as Date).getTime()).toBe(
      new Date(2026, 11, 1, 0, 0, 0, 0).getTime()
    );
    expect((last.to as Date).getTime()).toBe(
      new Date(2026, 11, 7, 23, 59, 59, 999).getTime()
    );
    expect(screen.getByText(/Filtered by User EMP001/)).toBeTruthy();
  });

  it("flags a From date after the To date", () => {
    render(<SecurityAuditPage />);
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-12-09" },
    });
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-12-01" },
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "after the To date"
    );
  });

  it("downloads the filtered report as .xlsx", async () => {
    state.exportRows.mockResolvedValue({
      rows: [entry],
      total: 1,
      truncated: false,
    });
    render(<SecurityAuditPage />);
    fireEvent.change(screen.getByLabelText("Filter by outcome"), {
      target: { value: "success" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Download Excel/ }));
    });
    expect(state.exportRows).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "success" }),
      expect.anything()
    );
    expect(downloaded?.type).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    const workbook = XLSX.read(
      new Uint8Array(await downloaded!.arrayBuffer()),
      { type: "array" }
    );
    const rows = XLSX.utils.sheet_to_json<unknown[]>(
      workbook.Sheets["Security Audit"],
      { header: 1, raw: false }
    );
    expect(String(rows[1][0])).toContain("Outcome Success");
    expect(rows[3].slice(1, 5)).toEqual([
      "ADMIN001",
      "Admin One",
      "Asset edited",
      "Success",
    ]);
    expect(toast.success).toHaveBeenCalledWith("1 audit entry exported");
  });

  it("downloads nothing when no entries match", async () => {
    state.exportRows.mockResolvedValue({
      rows: [],
      total: 0,
      truncated: false,
    });
    render(<SecurityAuditPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Download Excel/ }));
    });
    expect(downloaded).toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith(
      "No audit entries match these filters. No file was downloaded."
    );
  });
});
