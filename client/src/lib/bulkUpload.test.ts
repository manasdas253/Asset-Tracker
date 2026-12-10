import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { BULK_BATCH_SIZE, excelSerialToIso, findFileDuplicates, importInBatches, normalizeSheetDate, orderForImport, readBulkSheet, uploadMainAssetIds, validateInBatches, type BulkRow } from "./bulkUpload";
import { checkAssetHierarchy } from "@shared/assetHierarchy";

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
    expect(checks[BULK_BATCH_SIZE + 3]).toMatchObject({ rowNumber: BULK_BATCH_SIZE + 5, valid: false, errors: ['Asset ID "id-0" already has a main asset record in row 2.', "Serial number is duplicated."] });
    expect(checks[0].valid).toBe(true);
    expect([...findFileDuplicates(withDuplicate).keys()]).toEqual([BULK_BATCH_SIZE + 3]);
  });

  it("does not repeat a duplicate message the server already gave", async () => {
    const pair = [{ name: "A", assetId: "X" }, { name: "B", assetId: "x" }];
    const message = 'Asset ID "x" already has a main asset record in row 2.';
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

describe("main assets and sub-assets", () => {
  const existing = [{ assetId: "DB-1", subAssetId: null }, { assetId: "DB-1", subAssetId: "S-1" }];
  const rows: BulkRow[] = [
    { name: "Chair", assetId: "CHAIR-001" },
    { name: "Engine", assetId: "RIG-001", subAssetId: "ENGINE-01" },
    { name: "Pump", assetId: "RIG-001", subAssetId: "PUMP-01" },
    { name: "Rig", assetId: "RIG-001" },
    { name: "Ghost", assetId: "GHOST", subAssetId: "P" },
    { name: "Rig again", assetId: "RIG-001", subAssetId: " " },
    { name: "Pump again", assetId: "rig-001", subAssetId: "PUMP-01" },
    { name: "DB main", assetId: "DB-1" },
    { name: "DB pair", assetId: "DB-1", subAssetId: "s-1" },
    { name: "DB new sub", assetId: "DB-1", subAssetId: "S-2" },
  ];

  it("applies the main / sub-asset rules with spreadsheet row numbers", () => {
    const { errors, needsMainFromUpload } = checkAssetHierarchy(rows, { existing });
    expect([...errors.keys()]).toEqual([4, 5, 6, 7, 8]);
    expect(errors.get(4)![0]).toContain('Main asset "GHOST" was not found.');
    expect(errors.get(5)).toEqual(['Asset ID "RIG-001" already has a main asset record in row 5.']);
    expect(errors.get(6)).toEqual(['Sub Asset ID "PUMP-01" under Asset ID "rig-001" is already in row 4.']);
    expect(errors.get(7)).toEqual(['Asset ID "DB-1" already has a main asset record in the database.']);
    expect(errors.get(8)).toEqual(['Sub Asset ID "s-1" already exists under Asset ID "DB-1" in the database.']);
    expect([...needsMainFromUpload]).toEqual([1, 2, 6]);
  });

  it("counts a main asset that is only in another batch, using the batch's own row numbers", () => {
    const { errors, needsMainFromUpload } = checkAssetHierarchy([{ assetId: "RIG-9", subAssetId: "A" }, { assetId: "RIG-9", subAssetId: "A" }], { uploadMainAssetIds: ["rig-9"], firstRowNumber: 502 });
    expect(errors.get(1)).toEqual(['Sub Asset ID "A" under Asset ID "RIG-9" is already in row 502.']);
    expect(needsMainFromUpload.has(0)).toBe(true);
  });

  it("sends the file's main Asset IDs with each batch and blocks sub-assets of an invalid main row", async () => {
    const file: BulkRow[] = [{ name: "Kid", assetId: "BAD", subAssetId: "K" }, { name: "Bad main", assetId: "BAD" }];
    const contexts: unknown[] = [];
    const checks = await validateInBatches(file, async (batch, context) => { contexts.push(context); return [{ rowNumber: 2, valid: true, errors: [], needsMainFromUpload: true }, { rowNumber: 3, valid: false, errors: ["purchaseDate: invalid"] }]; });
    expect(contexts).toEqual([{ firstRowNumber: 2, uploadMainAssetIds: ["BAD"] }]);
    expect(checks[0]).toMatchObject({ valid: false, errors: ['Main asset "BAD" (row 3) has errors, so this sub-asset cannot be imported.'] });
    expect(uploadMainAssetIds(rows)).toEqual(["CHAIR-001", "RIG-001", "DB-1"]);
  });

  it("imports main assets before sub-assets and keeps file order otherwise", () => {
    const items = rows.slice(0, 4).map((row, index) => ({ row, rowNumber: index + 2 }));
    expect(orderForImport(items).map(item => item.rowNumber)).toEqual([2, 5, 3, 4]);
  });

  it("allows a standalone main asset and several sub-assets under one Asset ID in the file check", () => {
    expect(findFileDuplicates(rows.slice(0, 4)).size).toBe(0);
  });
});
