import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { buildSecurityAuditXlsx, securityAuditFileName, SECURITY_AUDIT_COLUMNS, type SecurityAuditRow } from "./securityAuditExcelExport";

const base = Date.parse("2026-01-01T00:00:00.000Z");
function auditRows(count: number): SecurityAuditRow[] {
  // Returned oldest first, so the builder's own ordering is what is under test.
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    accountId: index % 3 === 0 ? null : 7,
    actor: index % 3 === 0 ? null : "ADMIN001",
    action: index % 2 ? "login" : "asset_access",
    outcome: index % 5 ? "success" : "denied",
    assetId: index % 2 ? null : 42,
    ipAddress: "10.0.0.5",
    details: index % 2 ? null : `{"seq":${index + 1}}`,
    occurredAt: new Date(base + index * 60_000).toISOString(),
  }));
}
function readSheet(bytes: ArrayBuffer) {
  const workbook = XLSX.read(bytes, { type: "array" });
  return { workbook, rows: XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["Security Audit"], { header: 1, defval: "" }) };
}

describe("Security audit workbook", () => {
  it("exports every record, including those beyond the latest 100, newest first", () => {
    const { workbook, rows } = readSheet(buildSecurityAuditXlsx(auditRows(250)));
    expect(workbook.SheetNames).toEqual(["Security Audit"]);
    const data = rows.slice(2);
    expect(data).toHaveLength(250);
    expect(data.map(row => row[0])).toEqual(Array.from({ length: 250 }, (_, index) => 250 - index));
    // The oldest records (IDs 1-150) would never appear in the on-screen latest-100 list.
    expect(data.at(-1)?.[0]).toBe(1);
  });

  it("includes every stored audit field with a header row", () => {
    const { rows } = readSheet(buildSecurityAuditXlsx(auditRows(3)));
    expect(rows[0][0]).toBe("Security Audit Log");
    expect(rows[1]).toEqual(SECURITY_AUDIT_COLUMNS.map(column => column.label));
    expect(rows[1]).toEqual(["Audit ID", "Occurred At", "Occurred At (UTC)", "Actor", "Account ID", "Action", "Outcome", "Asset ID", "IP Address", "Details"]);
    const newest = rows[2];
    expect(newest[0]).toBe(3);
    expect(typeof newest[1]).toBe("number");
    expect(newest[2]).toBe("2026-01-01T00:02:00.000Z");
    expect(newest.slice(3)).toEqual(["ADMIN001", 7, "asset_access", "success", 42, "10.0.0.5", "{\"seq\":3}"]);
    expect(rows[3].slice(3)).toEqual(["ADMIN001", 7, "login", "success", "", "10.0.0.5", ""]);
    const oldest = rows[4];
    expect(oldest.slice(3)).toEqual(["", "", "asset_access", "denied", 42, "10.0.0.5", '{"seq":1}']);
  });

  it("shows Occurred At as an exact local date-time cell, including in India (IST)", () => {
    const originalTz = process.env.TZ;
    process.env.TZ = "Asia/Kolkata";
    try {
      const row = { ...auditRows(1)[0], occurredAt: "2026-12-08T06:48:11.000Z" };
      const workbook = XLSX.read(buildSecurityAuditXlsx([row]), { type: "array", cellNF: true });
      const cell = workbook.Sheets["Security Audit"].B3;
      expect(cell.t).toBe("n");
      expect(cell.z).toBe("yyyy-mm-dd hh:mm:ss");
      // 06:48:11 UTC is 12:18:11 IST; SheetJS's own date conversion would give 12:18:21 here.
      expect(XLSX.SSF.format(cell.z as string, cell.v as number)).toBe("2026-12-08 12:18:11");
      expect(workbook.Sheets["Security Audit"].C3.v).toBe("2026-12-08T06:48:11.000Z");
    } finally {
      if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz;
    }
  });

  it("breaks timestamp ties by ID so same-second events keep their order", () => {
    const sameTime = "2026-02-02T10:00:00.000Z";
    const rows = [5, 9, 7].map(id => ({ ...auditRows(1)[0], id, occurredAt: sameTime }));
    expect(readSheet(buildSecurityAuditXlsx(rows)).rows.slice(2).map(row => row[0])).toEqual([9, 7, 5]);
  });

  it("produces a valid, empty-but-headed workbook when there are no records", () => {
    const { rows } = readSheet(buildSecurityAuditXlsx([]));
    expect(rows).toHaveLength(2);
  });

  it("names the file with the export date", () => {
    expect(securityAuditFileName(new Date(2026, 11, 8, 9, 30))).toBe("assettrack-security-audit-2026-12-08.xlsx");
  });
});
