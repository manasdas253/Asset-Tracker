// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const { row, query } = vi.hoisted(() => ({
  row: {
    assetId: "AST-001",
    name: "Office laptop",
    categoryName: "IT",
    status: "available",
    condition: "good",
    departmentName: "Finance",
    locationName: "Hyderabad HO",
    purchaseCost: "20000.00",
  },
  query: (data: unknown) => ({
    useQuery: () => ({ data, isLoading: false, isError: false }),
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    asset: {
      dashboard: query({
        kpis: { total: 1, utilization: 0, maintenanceDue: 0, totalCost: 20000 },
      }),
      catalog: query({ categories: [] }),
      list: query({ rows: [row], total: 1 }),
    },
    useUtils: () => ({}),
  },
}));
vi.mock("@/components/PhysicalVerificationPanel", () => ({
  PhysicalVerificationPanel: () => null,
}));

import { ReportsPage } from "./OperationsPages";

(globalThis as unknown as { React: typeof React }).React = React;

let downloaded: Blob | undefined;
beforeEach(() => {
  downloaded = undefined;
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

describe("Reports > Asset register CSV export", () => {
  it("shows ₹20,000 in Purchase Cost when opened by a spreadsheet app", async () => {
    render(<ReportsPage />);
    fireEvent.click(screen.getByText("All core fields in CSV format"));
    expect(downloaded).toBeDefined();
    const bytes = new Uint8Array(await downloaded!.arrayBuffer());
    // Excel only treats a CSV as UTF-8 when it starts with a byte-order mark.
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8").decode(bytes);
    const [header, line] = text.split("\n");
    expect(header.split(",").at(-1)).toBe("Purchase Cost (INR ₹)");
    expect(line.split('","').at(-1)).toBe('₹20,000"');
    expect(text).not.toContain("â‚¹");
  });
});
