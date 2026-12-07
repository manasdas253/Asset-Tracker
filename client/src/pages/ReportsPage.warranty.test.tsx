// @vitest-environment jsdom
import React from "react";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { state, query } = vi.hoisted(() => ({
  state: {
    rows: [] as Array<Record<string, unknown>>,
    lastListInput: undefined as unknown,
    recordExport: vi.fn(() => Promise.resolve({ recorded: true })),
  },
  query: (data: unknown) => ({
    useQuery: () => ({ data, isLoading: false, isError: false }),
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    asset: {
      dashboard: query({ kpis: { total: 3 } }),
      catalog: query({ categories: [] }),
      list: {
        useQuery: (input: unknown) => {
          state.lastListInput = input;
          return {
            data: { rows: state.rows, total: state.rows.length },
            isLoading: false,
            isError: false,
          };
        },
      },
    },
    useUtils: () => ({
      client: {
        securityAudit: { recordExport: { mutate: state.recordExport } },
      },
    }),
  },
}));
vi.mock("@/components/PhysicalVerificationPanel", () => ({
  PhysicalVerificationPanel: () => null,
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { ReportsPage } from "./OperationsPages";

(globalThis as unknown as { React: typeof React }).React = React;

let downloaded: Blob | undefined;
let fileName: string | undefined;
beforeEach(() => {
  downloaded = undefined;
  fileName = undefined;
  state.rows = [
    {
      id: 1,
      assetId: "AST-001",
      name: "Office laptop",
      locationName: "Hyderabad HO",
      status: "available",
      warrantyExpiryDate: new Date(2027, 2, 15),
    },
    {
      id: 2,
      assetId: "AST-002",
      name: "Projector",
      locationName: null,
      status: "under_maintenance",
      warrantyExpiryDate: null,
    },
    {
      id: 3,
      assetId: "AST-003",
      name: "Desk",
      locationName: "Pune",
      status: "available",
      warrantyExpiryDate: null,
    },
  ];
  URL.createObjectURL = vi.fn((blob: Blob) => {
    downloaded = blob;
    return "blob:test";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    fileName = this.download;
  });
  toast.success.mockReset();
  toast.error.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Reports > Warranty report", () => {
  it("downloads an .xlsx of the warranty attention queue for the current filters", async () => {
    render(<ReportsPage />);
    fireEvent.change(screen.getAllByRole("combobox")[0], {
      target: { value: "available" },
    });
    expect(state.lastListInput).toMatchObject({ status: "available" });
    fireEvent.click(screen.getByText("Coverage windows and attention queue"));

    expect(fileName).toBe("assettrack-warranty-report.xlsx");
    expect(downloaded?.type).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    const workbook = XLSX.read(
      new Uint8Array(await downloaded!.arrayBuffer()),
      { type: "array" }
    );
    const rows = XLSX.utils.sheet_to_json<unknown[]>(
      workbook.Sheets["Warranty Report"],
      { header: 1, raw: false }
    );
    expect(rows.slice(2).map(row => row[0])).toEqual(["AST-001", "AST-002"]);
    expect(toast.success).toHaveBeenCalledWith("2 warranty records exported");
    // The download is recorded in the Security Audit Report.
    expect(state.recordExport).toHaveBeenCalledWith({
      report: "warranty_report_xlsx",
      rowCount: 2,
      filters: { status: "available" },
    });
  });

  it("downloads nothing when no asset needs a warranty decision", () => {
    state.rows = [state.rows[2]];
    render(<ReportsPage />);
    fireEvent.click(screen.getByText("Coverage windows and attention queue"));
    expect(downloaded).toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith(
      "No assets match the current report filters. No file was downloaded."
    );
  });
});
