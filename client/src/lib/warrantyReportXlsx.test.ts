import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  buildWarrantyReportXlsx,
  needsWarrantyAttention,
} from "./warrantyReportXlsx";

describe("Warranty Report workbook", () => {
  it("creates a native Excel workbook with the attention-queue columns", () => {
    const bytes = buildWarrantyReportXlsx([
      {
        assetId: "AST-001",
        name: "Office laptop",
        locationName: "Hyderabad HO",
        status: "available",
        warrantyExpiryDate: new Date(2027, 2, 15),
      },
      {
        assetId: "AST-002",
        name: "Projector",
        locationName: null,
        status: "under_maintenance",
        warrantyExpiryDate: null,
      },
    ]);
    // xlsx files are ZIP archives.
    expect(Array.from(new Uint8Array(bytes).slice(0, 2))).toEqual([0x50, 0x4b]);
    const workbook = XLSX.read(bytes, { type: "array", cellNF: true });
    const sheet = workbook.Sheets["Warranty Report"];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      raw: false,
    });

    expect(workbook.SheetNames).toEqual(["Warranty Report"]);
    expect(rows[1]).toEqual([
      "Asset ID",
      "Asset Name",
      "Location",
      "Type",
      "Warranty Expiry",
    ]);
    expect(rows[2]).toEqual([
      "AST-001",
      "Office laptop",
      "Hyderabad HO",
      "Warranty",
      "15-Mar-2027",
    ]);
    expect(rows[3].slice(0, 4)).toEqual([
      "AST-002",
      "Projector",
      "Location pending",
      "In service",
    ]);
    // Expiry is a real date cell, so Excel can sort and filter it.
    expect(sheet.E3.t).toBe("n");
    expect(sheet.E3.z).toBe("dd-mmm-yyyy");
  });

  it("selects the same assets as the Maintenance & warranty attention queue", () => {
    expect(
      needsWarrantyAttention({
        status: "under_maintenance",
        warrantyExpiryDate: null,
      })
    ).toBe(true);
    expect(
      needsWarrantyAttention({
        status: "available",
        warrantyExpiryDate: "2027-03-15",
      })
    ).toBe(true);
    expect(
      needsWarrantyAttention({ status: "available", warrantyExpiryDate: null })
    ).toBe(false);
  });
});
