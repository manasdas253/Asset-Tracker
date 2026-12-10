import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { BULK_BATCH_SIZE, excelSerialToIso, findFileDuplicates, importInBatches, missingBulkColumns, normalizeSheetDate, readBulkSheet, validateInBatches, type BulkRow } from "./bulkUpload";
import { checkAssetHierarchy } from "@shared/assetHierarchy";
import { BULK_COST_MESSAGES, bulkCostError } from "../../../server/assetValues";
import { locationError } from "@shared/assetLocation";

// Reproduce the timezone of the users who hit the off-by-one-day bug.
process.env.TZ = "Asia/Kolkata";

const csvFile = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
function xlsxFile(rows: unknown[][]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows as any[][]), "Asset Master");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

describe("bulk upload sheet reading", () => {
  it("keeps CSV IDs and serials exactly as typed, including leading zeros", () => {
    const rows = readBulkSheet(csvFile("Asset name,Asset ID,Serial number,Purchase cost (INR ₹)\nOffice chair,000123,0045001,\"1,20,000\"\n"), "assets.csv");
    expect(rows).toEqual([{ name: "Office chair", assetId: "000123", serialNumber: "0045001", purchaseCost: "1,20,000" }]);
  });

  it("reads UTF-8 CSV headers with or without a byte-order mark", () => {
    for (const prefix of ["", "\uFEFF"]) {
      const [row] = readBulkSheet(csvFile(`${prefix}Asset name,Asset ID,Purchase cost (INR ₹)\nDesk,D-1,5000\n`), "assets.csv");
      expect(row).toEqual({ name: "Desk", assetId: "D-1", purchaseCost: "5000" });
    }
  });

  it("reads invoice and purchase order numbers from the template columns", () => {
    const [csv] = readBulkSheet(csvFile("Asset name,Asset ID,Invoice number,Purchase order number\nDesk,D-2,INV-0042,PO-0007\n"), "assets.csv");
    expect(csv).toEqual({ name: "Desk", assetId: "D-2", invoiceNumber: "INV-0042", purchaseOrderNumber: "PO-0007" });
    const [xlsx] = readBulkSheet(xlsxFile([["Asset name", "Asset ID", "Invoice number", "Purchase order number"], ["Desk", "D-3", 4500123, "PO-9"]]), "assets.xlsx");
    expect(xlsx).toEqual({ name: "Desk", assetId: "D-3", invoiceNumber: "4500123", purchaseOrderNumber: "PO-9" });
  });

  it("still reads older templates without the invoice and purchase order columns", () => {
    const [row] = readBulkSheet(csvFile("Asset name,Asset ID,Vendor / supplier\nDesk,D-4,Acme\n"), "assets.csv");
    expect(row).toEqual({ name: "Desk", assetId: "D-4", vendor: "Acme" });
  });

  it("does not invent a category or asset type for blank cells", () => {
    const [row] = readBulkSheet(csvFile("Asset name,Asset ID,Category,Asset type\nOffice chair,CH-1,,\n"), "assets.csv");
    expect(row.categoryName).toBeUndefined();
    expect(row.assetType).toBeUndefined();
  });

  it("reads Excel date cells without shifting the day in India time", () => {
    const serial = 45366; // 15 Mar 2024 in Excel's date system
    const sheet = XLSX.utils.aoa_to_sheet([["Asset name", "Asset ID", "Purchase date", "Warranty expiry"], ["Printer", "PR-1", serial, serial + 365 * 3]]);
    sheet.C2.z = "dd-mm-yyyy"; sheet.D2.z = "dd-mm-yyyy";
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, "Asset Master");
    const [row] = readBulkSheet(XLSX.write(book, { type: "array", bookType: "xlsx" }), "assets.xlsx");
    expect(row).toMatchObject({ purchaseDate: "2024-03-15", warrantyExpiryDate: "2027-03-15" });
  });

  it("reads typed dates as YYYY-MM-DD or day-first DD/MM/YYYY and leaves impossible dates for the server to reject", () => {
    const rows = readBulkSheet(csvFile("Asset name,Asset ID,Purchase date,Warranty expiry\nA,A-1,03/04/2024,2027-03-15\nB,B-1,15-03-2024,31/02/2024\n"), "assets.csv");
    expect(rows[0]).toMatchObject({ purchaseDate: "2024-04-03", warrantyExpiryDate: "2027-03-15" });
    expect(rows[1]).toMatchObject({ purchaseDate: "2024-03-15", warrantyExpiryDate: "31/02/2024" });
    expect(normalizeSheetDate("next week")).toBe("next week");
  });

  it("converts Excel day numbers without the browser timezone or XLSX.SSF", () => {
    expect(excelSerialToIso(45366)).toBe("2024-03-15");
    expect(excelSerialToIso(45366.75)).toBe("2024-03-15");
    expect(excelSerialToIso(1)).toBe("1900-01-01");
    expect(excelSerialToIso(61)).toBe("1900-03-01");
    expect(excelSerialToIso(45366 - 1462, true)).toBe("2024-03-15");
    expect(excelSerialToIso(0)).toBeUndefined();
  });

  it("keeps Excel IDs stored as text or with a zero-padded format, and long numbers without scientific notation", () => {
    const sheet = XLSX.utils.aoa_to_sheet([["Asset name", "Asset ID", "Sub Asset ID", "Serial number"], ["Router", { t: "s", v: "000777" }, 42, 123456789012345]]);
    sheet.C2.z = "000000";
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, "Asset Master");
    const [row] = readBulkSheet(XLSX.write(book, { type: "array", bookType: "xlsx" }), "assets.xlsx");
    expect(row).toMatchObject({ assetId: "000777", subAssetId: "000042", serialNumber: "123456789012345" });
  });

  it("keeps a row whose cells are all in unknown columns so validation reports it", () => {
    const rows = readBulkSheet(xlsxFile([["Asset name", "Asset ID", "Extra"], ["", "", "something"]]), "assets.xlsx");
    expect(rows).toEqual([{}]);
  });
});

describe("bulk upload batching", () => {
  const rows: BulkRow[] = Array.from({ length: BULK_BATCH_SIZE + 25 }, (_, index) => ({ name: `Asset ${index}`, assetId: `ID-${index}` }));

  it("validates large files in server-sized batches with spreadsheet row numbers", async () => {
    const sizes: number[] = [];
    const checks = await validateInBatches(rows, async batch => { sizes.push(batch.length); return batch.map((_, index) => ({ rowNumber: index + 2, valid: true, errors: [] })); });
    expect(sizes).toEqual([BULK_BATCH_SIZE, 25]);
    expect(checks).toHaveLength(rows.length);
    expect(checks[BULK_BATCH_SIZE]).toMatchObject({ rowNumber: BULK_BATCH_SIZE + 2, valid: true });
  });

  it("flags duplicate IDs and serials that sit in different batches", async () => {
    const withDuplicate = rows.map((row, index) => index === BULK_BATCH_SIZE + 3 ? { ...row, assetId: "id-0", serialNumber: "S-1" } : index === 1 ? { ...row, serialNumber: "s-1" } : row);
    const checks = await validateInBatches(withDuplicate, async batch => batch.map(() => ({ rowNumber: 0, valid: true, errors: [] })));
    expect(checks[BULK_BATCH_SIZE + 3]).toMatchObject({ rowNumber: BULK_BATCH_SIZE + 5, valid: false, errors: ['Asset ID "id-0" with a blank Sub Asset ID is already in row 2.', "Serial number is duplicated."] });
    expect(checks[0].valid).toBe(true);
    expect([...findFileDuplicates(withDuplicate).keys()]).toEqual([BULK_BATCH_SIZE + 3]);
  });

  it("does not repeat a duplicate message the server already gave", async () => {
    const pair = [{ name: "A", assetId: "X" }, { name: "B", assetId: "x" }];
    const message = 'Asset ID "x" with a blank Sub Asset ID is already in row 2.';
    const checks = await validateInBatches(pair, async () => [{ rowNumber: 2, valid: true, errors: [] }, { rowNumber: 3, valid: false, errors: [message] }]);
    expect(checks[1].errors).toEqual([message]);
  });

  it("imports in batches and reports unsent rows if a batch request fails", async () => {
    const items = rows.map((row, index) => ({ row, rowNumber: index + 2 }));
    let calls = 0;
    const ok = await importInBatches(items, async batch => { calls += 1; return { successfulRows: batch.length, failures: [] }; });
    expect(ok).toEqual({ successfulRows: rows.length, failures: [], stoppedEarly: false });
    expect(calls).toBe(2);

    const stopped = await importInBatches(items, async batch => { if (batch[0].rowNumber > 2) throw new Error("Network error."); return { successfulRows: batch.length - 1, failures: [{ rowNumber: 5, message: "Asset ID already exists." }] }; });
    expect(stopped.stoppedEarly).toBe(true);
    expect(stopped.successfulRows).toBe(BULK_BATCH_SIZE - 1);
    expect(stopped.failures).toHaveLength(1 + 25);
    expect(stopped.failures[1].message).toContain("Not imported: Network error.");
  });
});

describe("Asset ID + Sub Asset ID combinations", () => {
  const existing = [{ assetId: "DB-1", subAssetId: null }, { assetId: "DB-2", subAssetId: "S-1" }];

  it("accepts rows that share an Asset ID with different Sub Asset IDs, without a blank Sub Asset ID row", () => {
    const rows: BulkRow[] = [{ name: "A", assetId: "13000340", subAssetId: "01" }, { name: "B", assetId: "13000340", subAssetId: "02" }, { name: "Chair", assetId: "CHAIR-001" }, { name: "New sub", assetId: "DB-1", subAssetId: "S-9" }];
    expect(checkAssetHierarchy(rows, { existing }).size).toBe(0);
    expect(findFileDuplicates(rows).size).toBe(0);
  });

  it("rejects repeated combinations in the file and in the database, with row numbers", () => {
    const rows: BulkRow[] = [
      { assetId: "13000340", subAssetId: "01" },
      { assetId: "13000340", subAssetId: " 01 " },
      { assetId: "CHAIR-001" },
      { assetId: "chair-001", subAssetId: " " },
      { assetId: "DB-1" },
      { assetId: "db-2", subAssetId: "s-1" },
    ];
    const errors = checkAssetHierarchy(rows, { existing });
    expect(Object.fromEntries(errors)).toEqual({
      1: ['Asset ID "13000340" with Sub Asset ID "01" is already in row 2.'],
      3: ['Asset ID "chair-001" with a blank Sub Asset ID is already in row 4.'],
      4: ['Asset ID "DB-1" with a blank Sub Asset ID already exists in the database.'],
      5: ['Asset ID "db-2" with Sub Asset ID "s-1" already exists in the database.'],
    });
  });

  it("uses the batch's own row numbers and tells the server where each batch starts", async () => {
    expect(checkAssetHierarchy([{ assetId: "X", subAssetId: "A" }, { assetId: "X", subAssetId: "A" }], { firstRowNumber: 502 }).get(1)).toEqual(['Asset ID "X" with Sub Asset ID "A" is already in row 502.']);
    const contexts: unknown[] = [];
    await validateInBatches(Array.from({ length: BULK_BATCH_SIZE + 1 }, (_, index) => ({ assetId: `R-${index}` })), async (batch, context) => { contexts.push(context); return batch.map(() => ({ rowNumber: 0, valid: true, errors: [] })); });
    expect(contexts).toEqual([{ firstRowNumber: 2 }, { firstRowNumber: BULK_BATCH_SIZE + 2 }]);
  });
});

describe("Purchase Cost (INR ₹) in bulk uploads", () => {
  it("rejects Excel and CSV files without the Purchase Cost column", () => {
    expect(missingBulkColumns(csvFile("Asset name,Asset ID,Location\nChair,C-1,HQ"), "a.csv")).toEqual(["Purchase cost (INR ₹)"]);
    expect(missingBulkColumns(xlsxFile([["Asset name", "Asset ID", "Location"], ["Chair", "C-1", "HQ"]]), "a.xlsx")).toEqual(["Purchase cost (INR ₹)"]);
    expect(missingBulkColumns(csvFile("Asset name,Asset ID, purchase COST (inr ₹) ,Location\nChair,C-1,500,HQ"), "a.csv")).toEqual([]);
    expect(missingBulkColumns(xlsxFile([["Asset name", "Asset ID", "Purchase cost (INR ₹)", "Location"]]), "a.xlsx")).toEqual([]);
  });

  it("accepts amounts above ₹0 and rejects blank, zero, negative, invalid and ₹0.00-rounding amounts", () => {
    for (const ok of ["0.01", "500", "18,000", "1,20,000.50", "₹ 500", 0.01, 18000, "0.005"]) expect(bulkCostError(ok)).toBeUndefined();
    expect([undefined, "", "  "].map(bulkCostError)).toEqual(Array(3).fill(BULK_COST_MESSAGES.required));
    expect(["0", "0.00", 0, "-500", -5, "₹ -1", "(500)"].map(bulkCostError)).toEqual(Array(7).fill(BULK_COST_MESSAGES.notPositive));
    expect(["0.004", 0.0049].map(bulkCostError)).toEqual(Array(2).fill(BULK_COST_MESSAGES.roundsToZero));
    expect(["abc", "1.2.3", "5e3", Number.NaN].map(bulkCostError)).toEqual(Array(4).fill(BULK_COST_MESSAGES.invalid));
  });
});

describe("Location in bulk uploads", () => {
  it("rejects Excel and CSV files without the Location column", () => {
    expect(missingBulkColumns(csvFile("Asset name,Asset ID,Purchase cost (INR ₹)\nChair,C-1,500"), "a.csv")).toEqual(["Location"]);
    expect(missingBulkColumns(xlsxFile([["Asset name", "Asset ID", "Purchase cost (INR ₹)"], ["Chair", "C-1", 500]]), "a.xlsx")).toEqual(["Location"]);
    expect(missingBulkColumns(csvFile("Asset name,Asset ID\nChair,C-1"), "a.csv")).toEqual(["Purchase cost (INR ₹)", "Location"]);
    expect(missingBulkColumns(csvFile("Asset name,Asset ID,Purchase cost (INR ₹), LOCATION \nChair,C-1,500,HQ"), "a.csv")).toEqual([]);
  });

  it("treats blank and whitespace-only Locations as missing", () => {
    expect([undefined, null, "", "   ", "\t"].map(locationError)).toEqual(Array(5).fill("Location is required"));
    expect(["HQ", " Pune Office "].map(locationError)).toEqual([undefined, undefined]);
  });
});
