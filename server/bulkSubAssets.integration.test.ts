import * as XLSX from "xlsx";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc, sql } from "drizzle-orm";
import { appRouter } from "./routers";
import { requireDb } from "./_core/localAuth";
import type { TrpcContext } from "./_core/context";
import { assets } from "../drizzle/schema";
import { BULK_BATCH_SIZE, importInBatches, missingBulkColumns, readBulkSheet, validateInBatches, type BulkCheck } from "../client/src/lib/bulkUpload";

const context: TrpcContext = { user: { id: 1, employeeId: "ADMIN-B", name: "Bulk Admin", employeeRecordId: null, mustChangePassword: false, role: "admin", email: null }, req: { headers: {} } as TrpcContext["req"], res: {} as TrpcContext["res"] };
const COST = "Purchase cost (INR ₹)";
const HEADER = ["Asset name", "Asset ID", "Sub Asset ID", "Purchase date", COST, "Location"];
type Sheet = (string | number)[][];

const csvCell = (value: string | number) => /[",\n]/.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
const csvFile = (rows: Sheet) => new TextEncoder().encode(rows.map(row => row.map(csvCell).join(",")).join("\n")).buffer as ArrayBuffer;
/** Numbers stay numeric Excel cells; `formats` sets a display format per cell, e.g. { "E2": "#,##0" }. */
function xlsxFile(rows: Sheet, formats: Record<string, string> = {}) {
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  for (const [address, format] of Object.entries(formats)) sheet[address].z = format;
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Asset Master");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}
const fileFor = (format: "xlsx" | "csv", rows: Sheet, formats?: Record<string, string>) => format === "xlsx" ? xlsxFile(rows, formats) : csvFile(rows);
/** Rows without an explicit cost or Location get a valid ₹500 and "HQ" so other tests stay focused. */
const withCost = (body: Sheet) => body.map(row => {
  const filled = [...row];
  while (filled.length < 4) filled.push("");
  if (filled.length < 5) filled.push("500");
  if (filled.length < 6) filled.push("HQ");
  return filled;
});

/** Same steps as the Bulk Upload page: check required columns → read file → validate (preview) → import valid rows. */
async function upload(format: "xlsx" | "csv", body: Sheet, options: { header?: (string | number)[]; formats?: Record<string, string> } = {}) {
  const caller = appRouter.createCaller(context);
  const fileName = `assets.${format}`;
  const data = fileFor(format, [options.header ?? HEADER, ...(options.header ? body : withCost(body))], options.formats);
  const missingColumns = missingBulkColumns(data, fileName);
  if (missingColumns.length) return { missingColumns, checks: [] as BulkCheck[], imported: { successfulRows: 0, failures: [], stoppedEarly: false } };
  const rows = readBulkSheet(data, fileName);
  const checks: BulkCheck[] = await validateInBatches(rows, (batch, ctx) => caller.asset.bulkValidate({ rows: batch, ...ctx }));
  const validRows = rows.flatMap((row, index) => checks[index].valid ? [{ row: row as typeof row & { name: string; assetId: string }, rowNumber: index + 2 }] : []);
  const imported = await importInBatches(validRows, batch => caller.asset.bulkCreate({ fileName, rows: batch }));
  return { missingColumns, checks, imported };
}

describe.skipIf(!process.env.BULK_TEST_DATABASE_URL)("Bulk upload Asset ID + Sub Asset ID combinations with disposable MySQL", () => {
  let db: Awaited<ReturnType<typeof requireDb>>;
  const pairs = async () => (await db.select({ assetId: assets.assetId, subAssetId: assets.subAssetId }).from(assets).orderBy(asc(assets.id))).map(row => `${row.assetId}/${row.subAssetId ?? ""}`);

  beforeAll(async () => {
    const url = new URL(process.env.BULK_TEST_DATABASE_URL!);
    if (!/^\/asset_tracker_bulk_test_\d+$/.test(url.pathname) || process.env.DATABASE_URL !== url.toString()) throw new Error("Use the disposable bulk upload integration runner.");
    db = await requireDb();
  });

  beforeEach(async () => {
    // Keep the legacy rows seeded before the migration; reset everything else.
    await db.execute(sql`DELETE FROM qr_codes WHERE assetId IN (SELECT id FROM assets WHERE assetId NOT LIKE 'LEGACY-%')`);
    for (const table of ["asset_events", "audit_logs", "import_errors", "import_jobs"]) await db.execute(sql.raw(`DELETE FROM ${table}`));
    await db.execute(sql`DELETE FROM assets WHERE assetId NOT LIKE 'LEGACY-%'`);
    await db.insert(assets).values([{ assetId: "DBMAIN-001", name: "Existing main" }, { assetId: "DBMAIN-001", subAssetId: "DB-SUB-1", name: "Existing sub" }]);
  });

  it("keeps records saved before the migration", async () => {
    expect(await pairs()).toEqual(expect.arrayContaining(["LEGACY-1/", "LEGACY-2/OLD-SUB", "LEGACY-3/"]));
  });

  it("enforces unique Asset ID + Sub Asset ID combinations (blank included) in the database", async () => {
    await expect(db.insert(assets).values({ assetId: "DBMAIN-001", name: "Second main" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "dbmain-001", subAssetId: "db-sub-1", name: "Same pair, other case" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "LEGACY-3", subAssetId: "", name: "Blank equals main" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "DBMAIN-001", subAssetId: "DB-SUB-2", name: "Another sub" })).resolves.toBeDefined();
  });

  for (const format of ["xlsx", "csv"] as const) {
    describe(format === "xlsx" ? "Excel" : "CSV", () => {
      it("imports rows that share an Asset ID with different Sub Asset IDs, with no blank Sub Asset ID row", async () => {
        const { checks, imported } = await upload(format, [["Part 1", "13000340", "01"], ["Part 2", "13000340", "02"]]);
        expect(checks.map(check => check.valid)).toEqual([true, true]);
        expect(imported).toMatchObject({ successfulRows: 2, failures: [] });
        expect((await pairs()).filter(pair => pair.startsWith("13000340/"))).toEqual(["13000340/01", "13000340/02"]);
      });

      it("imports a standalone asset with a blank Sub Asset ID", async () => {
        const { checks, imported } = await upload(format, [["Chair", "CHAIR-001", ""]]);
        expect(checks).toEqual([expect.objectContaining({ rowNumber: 2, valid: true, errors: [] })]);
        expect(imported).toMatchObject({ successfulRows: 1, failures: [] });
        expect(await pairs()).toContain("CHAIR-001/");
      });

      it("rejects repeated combinations within the file and against the database, by row number", async () => {
        const { checks, imported } = await upload(format, [
          ["Part 1", "13000340", "01"], // 2 valid
          ["Part 1 again", "13000340", "01"], // 3 same combination as row 2
          ["Chair", "CHAIR-001", ""], // 4 valid
          ["Chair again", "chair-001", ""], // 5 same Asset ID with blank Sub Asset ID as row 4
          ["Existing blank again", "DBMAIN-001", ""], // 6 blank combination already in database
          ["Existing pair again", "dbmain-001", "db-sub-1"], // 7 combination already in database
          ["New sub of existing ID", "DBMAIN-001", "DB-SUB-2"], // 8 valid
          ["Broken row", "BAD-001", "", "2024-13-01"], // 9 other validation still applies
        ]);
        const byRow = Object.fromEntries(checks.map(check => [check.rowNumber, check.errors.join(" ")]));
        expect(checks.filter(check => check.valid).map(check => check.rowNumber)).toEqual([2, 4, 8]);
        expect(byRow[3]).toBe('Asset ID "13000340" with Sub Asset ID "01" is already in row 2.');
        expect(byRow[5]).toBe('Asset ID "chair-001" with a blank Sub Asset ID is already in row 4.');
        expect(byRow[6]).toBe('Asset ID "DBMAIN-001" with a blank Sub Asset ID already exists in the database.');
        expect(byRow[7]).toBe('Asset ID "dbmain-001" with Sub Asset ID "db-sub-1" already exists in the database.');
        expect(byRow[9]).toMatch(/Purchase date/);
        expect(imported).toMatchObject({ successfulRows: 3, failures: [] });

        const again = await upload(format, [["Part 1", "13000340", "01"], ["Chair", "CHAIR-001", ""]]);
        expect(again.checks.map(check => check.errors)).toEqual([['Asset ID "13000340" with Sub Asset ID "01" already exists in the database.'], ['Asset ID "CHAIR-001" with a blank Sub Asset ID already exists in the database.']]);
      });

      it("catches a repeated combination in a later batch of a large file", async () => {
        const filler = Array.from({ length: BULK_BATCH_SIZE + 10 }, (_, index) => [`Item ${index}`, `FILL-${index}`, ""]);
        const { checks, imported } = await upload(format, [["Part 1", "13000340", "01"], ...filler, ["Part 1 again", "13000340", "01"]]);
        const last = checks[checks.length - 1];
        expect(last).toMatchObject({ rowNumber: filler.length + 3, valid: false, errors: ['Asset ID "13000340" with Sub Asset ID "01" is already in row 2.'] });
        expect(imported).toMatchObject({ successfulRows: filler.length + 1, failures: [] });
      }, 120_000);
    });
  }

  it("applies the same rules when saving, even without a preview", async () => {
    const caller = appRouter.createCaller(context);
    const result = await caller.asset.bulkCreate({ fileName: "direct.xlsx", rows: [
      { rowNumber: 2, row: { assetId: "13000340", subAssetId: "01", name: "Part 1", purchaseCost: "500", locationName: "HQ" } },
      { rowNumber: 3, row: { assetId: "13000340", subAssetId: "02", name: "Part 2", purchaseCost: "500", locationName: "HQ" } },
      { rowNumber: 4, row: { assetId: "13000340", subAssetId: "01", name: "Part 1 again", purchaseCost: "500", locationName: "HQ" } },
      { rowNumber: 5, row: { assetId: "DBMAIN-001", name: "Repeated blank", purchaseCost: "500", locationName: "HQ" } },
      { rowNumber: 6, row: { assetId: "DBMAIN-001", subAssetId: "DB-SUB-1", name: "Repeated pair", purchaseCost: "500", locationName: "HQ" } },
    ] });
    expect(result.successfulRows).toBe(2);
    expect(result.failures).toEqual([
      { rowNumber: 4, message: 'Asset ID "13000340" with Sub Asset ID "01" already exists in the database.' },
      { rowNumber: 5, message: 'Asset ID "DBMAIN-001" with a blank Sub Asset ID already exists in the database.' },
      { rowNumber: 6, message: 'Asset ID "DBMAIN-001" with Sub Asset ID "DB-SUB-1" already exists in the database.' },
    ]);
  });

  it("applies the same rules on the CSV import page", async () => {
    const caller = appRouter.createCaller(context);
    const csv = ["Asset Name,Asset ID,Sub Asset ID,Purchase Cost (INR ₹),Location", "Part 1,13000340,01,500,HQ", "Part 2,13000340,02,500,HQ", "Chair,CHAIR-001,,500,HQ", "Part 1 again,13000340,01,500,HQ", "Chair again,CHAIR-001,,500,HQ", "Existing blank,DBMAIN-001,,500,HQ", "Existing pair,DBMAIN-001,DB-SUB-1,500,HQ"].join("\n");
    const result = await caller.asset.importCsv({ fileName: "assets.csv", csv });
    expect(result.successfulRows).toBe(3);
    expect(result.errors.map(error => [error.rowNumber, error.message])).toEqual([
      [5, 'Asset ID "13000340" with Sub Asset ID "01" is already in row 2.'],
      [6, 'Asset ID "CHAIR-001" with a blank Sub Asset ID is already in row 4.'],
      [7, 'Asset ID "DBMAIN-001" with a blank Sub Asset ID already exists in the database.'],
      [8, 'Asset ID "DBMAIN-001" with Sub Asset ID "DB-SUB-1" already exists in the database.'],
    ]);
    expect(await pairs()).toEqual(expect.arrayContaining(["13000340/01", "13000340/02", "CHAIR-001/"]));
  });

  describe("Purchase Cost (INR ₹)", () => {
    const costOf = async (assetId: string) => (await db.select({ purchaseCost: assets.purchaseCost }).from(assets).where(sql`${assets.assetId} = ${assetId}`))[0]?.purchaseCost;
    const REQUIRED = "Purchase Cost (INR ₹) is required.";
    const NOT_POSITIVE = "Purchase Cost (INR ₹) must be greater than ₹0.";
    const ROUNDS = "Purchase Cost (INR ₹) must be at least ₹0.01; this amount would be saved as ₹0.00.";
    const INVALID = "Purchase Cost (INR ₹) must be a number greater than ₹0, e.g. 500 or 18,000.";

    for (const format of ["xlsx", "csv"] as const) {
      describe(format === "xlsx" ? "Excel" : "CSV", () => {
        it("accepts 0.01, 500 and 18,000 and saves them to the paisa", async () => {
          const { checks, imported } = await upload(format, [["Item A", "COST-1", "", "", "0.01"], ["Item B", "COST-2", "", "", "500"], ["Item C", "COST-3", "", "", "18,000"], ["Item D", "COST-4", "", "", "₹ 1,20,000.50"]]);
          expect(checks.map(check => check.valid)).toEqual([true, true, true, true]);
          expect(imported).toMatchObject({ successfulRows: 4, failures: [] });
          expect([await costOf("COST-1"), await costOf("COST-2"), await costOf("COST-3"), await costOf("COST-4")]).toEqual(["0.01", "500.00", "18000.00", "120000.50"]);
        });

        it("rejects blank, zero, negative, invalid and ₹0.00-rounding costs with their row numbers", async () => {
          const { checks, imported } = await upload(format, [
            ["Blank", "BADC-1", "", "", ""], // 2
            ["Zero", "BADC-2", "", "", "0"], // 3
            ["Zero decimals", "BADC-3", "", "", "0.00"], // 4
            ["Negative", "BADC-4", "", "", "-500"], // 5
            ["Text", "BADC-5", "", "", "abc"], // 6
            ["Two points", "BADC-6", "", "", "1.2.3"], // 7
            ["Rounds to zero", "BADC-7", "", "", "0.004"], // 8
            ["Valid", "GOODC-1", "", "", "500"], // 9
          ]);
          expect(checks.map(check => [check.rowNumber, check.valid ? "valid" : check.errors.join(" ")])).toEqual([
            [2, REQUIRED], [3, NOT_POSITIVE], [4, NOT_POSITIVE], [5, NOT_POSITIVE], [6, INVALID], [7, INVALID], [8, ROUNDS], [9, "valid"],
          ]);
          expect(imported).toMatchObject({ successfulRows: 1, failures: [] });
          expect((await pairs()).filter(pair => /^BADC-/.test(pair))).toEqual([]);
        });

        it("rejects a file without the Purchase Cost column before preview", async () => {
          const result = await upload(format, [["Chair", "NOCOST-1", "HQ"]], { header: ["Asset name", "Asset ID", "Location"] });
          expect(result.missingColumns).toEqual([COST]);
          expect(await pairs()).not.toContain("NOCOST-1/");
        });
      });
    }

    it("reads numeric Excel cost cells, including formatted ones", async () => {
      const { checks, imported } = await upload("xlsx", [["Item A", "XNUM-1", "", "", 18000], ["Item B", "XNUM-2", "", "", 0.01], ["Item C", "XNUM-3", "", "", 0], ["Item D", "XNUM-4", "", "", -500], ["Item E", "XNUM-5", "", "", 0.004]], { formats: { E2: "#,##0" } });
      expect(checks.map(check => check.valid ? "valid" : check.errors.join(" "))).toEqual(["valid", "valid", NOT_POSITIVE, NOT_POSITIVE, ROUNDS]);
      expect(imported).toMatchObject({ successfulRows: 2 });
      expect([await costOf("XNUM-1"), await costOf("XNUM-2")]).toEqual(["18000.00", "0.01"]);
    });

    it("rejects bad costs when saving, even without a preview", async () => {
      const caller = appRouter.createCaller(context);
      const result = await caller.asset.bulkCreate({ fileName: "direct.xlsx", rows: [
        { rowNumber: 2, row: { assetId: "SAVE-1", name: "No cost", locationName: "HQ" } },
        { rowNumber: 3, row: { assetId: "SAVE-2", name: "Zero", purchaseCost: "0", locationName: "HQ" } },
        { rowNumber: 4, row: { assetId: "SAVE-3", name: "Negative", purchaseCost: -5, locationName: "HQ" } },
        { rowNumber: 5, row: { assetId: "SAVE-4", name: "Rounds", purchaseCost: "0.004", locationName: "HQ" } },
        { rowNumber: 6, row: { assetId: "SAVE-5", name: "Ok", purchaseCost: "18,000", locationName: "HQ" } },
      ] });
      expect(result.successfulRows).toBe(1);
      expect(result.failures).toEqual([{ rowNumber: 2, message: REQUIRED }, { rowNumber: 3, message: NOT_POSITIVE }, { rowNumber: 4, message: NOT_POSITIVE }, { rowNumber: 5, message: ROUNDS }]);
      expect(await costOf("SAVE-5")).toBe("18000.00");
    });

    it("applies the same rule on the CSV import page, and rejects a CSV without the column", async () => {
      const caller = appRouter.createCaller(context);
      const csv = ["Asset Name,Asset ID,Purchase Cost (INR ₹),Location", "Item A,IMP-1,0.01,HQ", "Item B,IMP-2,500,HQ", 'Item C,IMP-3,"18,000",HQ', "Item D,IMP-4,,HQ", "Item E,IMP-5,0,HQ", "Item F,IMP-6,-500,HQ", "Item G,IMP-7,abc,HQ", "Item H,IMP-8,0.004,HQ"].join("\n");
      const result = await caller.asset.importCsv({ fileName: "assets.csv", csv });
      expect(result.successfulRows).toBe(3);
      expect(result.errors.map(error => [error.rowNumber, error.fieldName, error.message])).toEqual([
        [5, "Purchase Cost (INR ₹)", REQUIRED], [6, "Purchase Cost (INR ₹)", NOT_POSITIVE], [7, "Purchase Cost (INR ₹)", NOT_POSITIVE], [8, "Purchase Cost (INR ₹)", INVALID], [9, "Purchase Cost (INR ₹)", ROUNDS],
      ]);
      expect([await costOf("IMP-1"), await costOf("IMP-2"), await costOf("IMP-3")]).toEqual(["0.01", "500.00", "18000.00"]);
      await expect(caller.asset.importCsv({ fileName: "nocost.csv", csv: "Asset Name,Asset ID\nChair,NOCOL-1" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "The file must include a Purchase Cost (INR ₹) column." });
      expect(await pairs()).not.toContain("NOCOL-1/");
    });

    it("Register an asset enforces the same rule on the server before saving; editing stays unchanged", async () => {
      const caller = appRouter.createCaller(context);
      for (const [assetId, purchaseCost, message] of [["MANUAL-0", undefined, REQUIRED], ["MANUAL-Z", "0", NOT_POSITIVE], ["MANUAL-N", "-500", NOT_POSITIVE], ["MANUAL-X", "abc", INVALID], ["MANUAL-R", "0.004", ROUNDS]] as const) {
        await expect(caller.asset.create({ assetId, name: "Manual asset", purchaseCost, locationName: "HQ" })).rejects.toMatchObject({ code: "BAD_REQUEST", message });
        expect(await pairs()).not.toContain(`${assetId}/`);
      }
      const created = await caller.asset.create({ assetId: "MANUAL-1", name: "Manual asset", purchaseCost: "18,000", locationName: "HQ" });
      expect(await costOf("MANUAL-1")).toBe("18000.00");
      // Editing an existing asset keeps its old rules: the cost can still be cleared.
      await caller.asset.update({ id: created.id, changes: { purchaseCost: "" } });
      expect(await costOf("MANUAL-1")).toBeNull();
    });
  });

  describe("Location", () => {
    const locationOf = async (assetId: string) => (await db.select({ locationName: assets.locationName }).from(assets).where(sql`${assets.assetId} = ${assetId}`))[0]?.locationName;
    const REQUIRED = "Location is required";

    for (const format of ["xlsx", "csv"] as const) {
      describe(format === "xlsx" ? "Excel" : "CSV", () => {
        it("flags blank and whitespace-only Locations by row number and imports the rest", async () => {
          const { checks, imported } = await upload(format, [
            ["Filled", "LOC-1", "", "", "500", "Hyderabad HQ"], // 2
            ["Blank", "LOC-2", "", "", "500", ""], // 3
            ["Spaces", "LOC-3", "", "", "500", "   "], // 4
            ["Padded", "LOC-4", "", "", "500", "  Pune Office  "], // 5
          ]);
          expect(checks.map(check => [check.rowNumber, check.valid ? "valid" : check.errors.join(" ")])).toEqual([[2, "valid"], [3, REQUIRED], [4, REQUIRED], [5, "valid"]]);
          expect(imported).toMatchObject({ successfulRows: 2, failures: [] });
          expect([await locationOf("LOC-1"), await locationOf("LOC-4")]).toEqual(["Hyderabad HQ", "Pune Office"]);
          expect((await pairs()).some(pair => /^LOC-[23]\//.test(pair))).toBe(false);
        });

        it("rejects a file without the Location column before preview", async () => {
          const result = await upload(format, [["Chair", "NOLOC-1", "", "", "500"]], { header: ["Asset name", "Asset ID", "Sub Asset ID", "Purchase date", COST] });
          expect(result.missingColumns).toEqual(["Location"]);
          expect(await pairs()).not.toContain("NOLOC-1/");
        });
      });
    }

    it("rejects a blank Location when saving, even without a preview", async () => {
      const caller = appRouter.createCaller(context);
      const result = await caller.asset.bulkCreate({ fileName: "direct.xlsx", rows: [
        { rowNumber: 2, row: { assetId: "SAVEL-1", name: "No location", purchaseCost: "500" } },
        { rowNumber: 3, row: { assetId: "SAVEL-2", name: "Spaces", purchaseCost: "500", locationName: "   " } },
        { rowNumber: 4, row: { assetId: "SAVEL-3", name: "Ok", purchaseCost: "500", locationName: "HQ" } },
      ] });
      expect(result.successfulRows).toBe(1);
      expect(result.failures).toEqual([{ rowNumber: 2, message: REQUIRED }, { rowNumber: 3, message: REQUIRED }]);
    });

    it("applies the same rule on the CSV import page, and rejects a CSV without the column", async () => {
      const caller = appRouter.createCaller(context);
      const result = await caller.asset.importCsv({ fileName: "assets.csv", csv: ["Asset Name,Asset ID,Purchase Cost (INR ₹),Location", "Item A,IMPL-1,500,HQ", "Item B,IMPL-2,500,", "Item C,IMPL-3,500,   "].join("\n") });
      expect(result.successfulRows).toBe(1);
      expect(result.errors.map(error => [error.rowNumber, error.fieldName, error.message])).toEqual([[3, "Location", REQUIRED], [4, "Location", REQUIRED]]);
      await expect(caller.asset.importCsv({ fileName: "noloc.csv", csv: "Asset Name,Asset ID,Purchase Cost (INR ₹)\nChair,NOLOCCSV-1,500" })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "The file must include a Location column." });
      expect(await pairs()).not.toContain("NOLOCCSV-1/");
    });

    it("Register an asset requires a Location on the server; editing and existing records are unchanged", async () => {
      const caller = appRouter.createCaller(context);
      for (const locationName of [undefined, "", "   "]) {
        await expect(caller.asset.create({ assetId: "MANL-X", name: "Manual asset", purchaseCost: "500", locationName })).rejects.toMatchObject({ code: "BAD_REQUEST", message: REQUIRED });
      }
      expect(await pairs()).not.toContain("MANL-X/");
      const created = await caller.asset.create({ assetId: "MANL-1", name: "Manual asset", purchaseCost: "500", locationName: "HQ" });
      await caller.asset.update({ id: created.id, changes: { locationName: "" } });
      expect(await locationOf("MANL-1")).toBeNull();
      // Records saved before this rule (no Location) are still there.
      expect(await locationOf("LEGACY-1")).toBeNull();
    });
  });
});
