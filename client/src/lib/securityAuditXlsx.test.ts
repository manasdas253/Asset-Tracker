import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { buildSecurityAuditXlsx } from "./securityAuditXlsx";

describe("Security Audit workbook", () => {
  it("creates a native Excel workbook with one row per entry", () => {
    const bytes = buildSecurityAuditXlsx(
      [
        {
          occurredAt: new Date(2026, 11, 7, 14, 5, 9),
          userId: "ADMIN001",
          userName: "Admin One",
          action: "asset_updated",
          outcome: "success",
          targetType: "asset",
          targetLabel: "AST-001 · Office laptop",
          changes: [
            {
              field: "Location Name",
              before: "Hyderabad HO",
              after: "Pune Office",
            },
          ],
          details: null,
          ipAddress: "10.0.0.5",
        },
        {
          occurredAt: new Date(2026, 11, 7, 9, 0, 0),
          userId: "NOBODY",
          userName: null,
          action: "login",
          outcome: "denied",
          targetType: null,
          targetLabel: null,
          changes: [],
          details: null,
          ipAddress: null,
        },
      ],
      "Outcome Success"
    );
    expect(Array.from(new Uint8Array(bytes).slice(0, 2))).toEqual([0x50, 0x4b]);
    const workbook = XLSX.read(bytes, { type: "array", cellNF: true });
    const sheet = workbook.Sheets["Security Audit"];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
      defval: "",
    });
    expect(rows[0][0]).toBe("Security Audit Report");
    expect(String(rows[1][0])).toContain("Filters: Outcome Success");
    expect(rows[2]).toEqual([
      "Date & Time",
      "User ID",
      "User Name",
      "Action",
      "Outcome",
      "Record Type",
      "Affected Record",
      "Changes (before → after)",
      "Details",
      "IP Address",
    ]);
    expect(rows[3]).toEqual([
      "07-Dec-2026 14:05:09",
      "ADMIN001",
      "Admin One",
      "Asset edited",
      "Success",
      "asset",
      "AST-001 · Office laptop",
      "Location Name: Hyderabad HO → Pune Office",
      "",
      "10.0.0.5",
    ]);
    expect(rows[4].slice(0, 5)).toEqual([
      "07-Dec-2026 09:00:00",
      "NOBODY",
      "",
      "Sign-in",
      "Denied",
    ]);
    expect(sheet.A4.t).toBe("n");
  });
});
