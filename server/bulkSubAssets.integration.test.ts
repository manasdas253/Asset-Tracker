import * as XLSX from "xlsx";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc, sql } from "drizzle-orm";
import { appRouter } from "./routers";
import { requireDb } from "./_core/localAuth";
import type { TrpcContext } from "./_core/context";
import { assets } from "../drizzle/schema";
import { BULK_BATCH_SIZE, importInBatches, orderForImport, readBulkSheet, validateInBatches, type BulkCheck } from "../client/src/lib/bulkUpload";

const context: TrpcContext = { user: { id: 1, employeeId: "ADMIN-B", name: "Bulk Admin", employeeRecordId: null, mustChangePassword: false, role: "admin", email: null }, req: { headers: {} } as TrpcContext["req"], res: {} as TrpcContext["res"] };
const HEADER = ["Asset name", "Asset ID", "Sub Asset ID", "Purchase date"];
type Sheet = (string | number)[][];

const csvFile = (rows: Sheet) => new TextEncoder().encode(rows.map(row => row.join(",")).join("\n")).buffer as ArrayBuffer;
function xlsxFile(rows: Sheet) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Asset Master");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

/** Same steps as the Bulk Upload page: read file → validate (preview) → import valid rows. */
async function upload(format: "xlsx" | "csv", body: Sheet) {
  const caller = appRouter.createCaller(context);
  const fileName = `assets.${format}`;
  const rows = readBulkSheet(format === "xlsx" ? xlsxFile([HEADER, ...body]) : csvFile([HEADER, ...body]), fileName);
  const checks: BulkCheck[] = await validateInBatches(rows, (batch, ctx) => caller.asset.bulkValidate({ rows: batch, ...ctx }));
  const validRows = rows.flatMap((row, index) => checks[index].valid ? [{ row: row as typeof row & { name: string; assetId: string }, rowNumber: index + 2 }] : []);
  const imported = await importInBatches(orderForImport(validRows), batch => caller.asset.bulkCreate({ fileName, rows: batch }));
  return { checks, imported };
}

describe.skipIf(!process.env.BULK_TEST_DATABASE_URL)("Bulk upload main assets and sub-assets with disposable MySQL", () => {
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

  it("enforces one main record per Asset ID and unique Asset ID + Sub Asset ID pairs in the database", async () => {
    await expect(db.insert(assets).values({ assetId: "DBMAIN-001", name: "Second main" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "dbmain-001", subAssetId: "db-sub-1", name: "Same pair, other case" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "LEGACY-3", subAssetId: "", name: "Blank equals main" })).rejects.toMatchObject({ cause: { code: "ER_DUP_ENTRY" } });
    await expect(db.insert(assets).values({ assetId: "DBMAIN-001", subAssetId: "DB-SUB-2", name: "Another sub" })).resolves.toBeDefined();
  });

  for (const format of ["xlsx", "csv"] as const) {
    describe(format === "xlsx" ? "Excel" : "CSV", () => {
      it("imports a standalone main asset without sub-assets", async () => {
        const { checks, imported } = await upload(format, [["Chair", "CHAIR-001", ""]]);
        expect(checks).toEqual([expect.objectContaining({ rowNumber: 2, valid: true, errors: [] })]);
        expect(imported).toMatchObject({ successfulRows: 1, failures: [] });
        expect(await pairs()).toContain("CHAIR-001/");
      });

      it("imports one main record and several sub-assets, even when the main row is below its sub-assets", async () => {
        const { checks, imported } = await upload(format, [["Engine", "RIG-001", "ENGINE-01"], ["Pump", "RIG-001", "PUMP-01"], ["Rig", "RIG-001", ""]]);
        expect(checks.map(check => check.valid)).toEqual([true, true, true]);
        expect(imported).toMatchObject({ successfulRows: 3, failures: [] });
        const saved = (await pairs()).filter(pair => pair.startsWith("RIG-001/"));
        expect(saved).toEqual(["RIG-001/", "RIG-001/ENGINE-01", "RIG-001/PUMP-01"]);
      });

      it("reports a missing main asset, duplicates within the file and duplicates against the database by row number", async () => {
        const { checks, imported } = await upload(format, [
          ["Chair", "CHAIR-001", ""], // 2 valid
          ["Ghost part", "GHOST-001", "PART-1"], // 3 missing main
          ["Rig", "RIG-001", ""], // 4 valid
          ["Rig again", "rig-001", ""], // 5 second main in file
          ["Pump", "RIG-001", "PUMP-01"], // 6 valid
          ["Pump again", "RIG-001", "pump-01"], // 7 duplicate pair in file
          ["Existing main again", "DBMAIN-001", ""], // 8 main already in database
          ["Existing sub again", "DBMAIN-001", "DB-SUB-1"], // 9 pair already in database
          ["New sub of existing main", "DBMAIN-001", "DB-SUB-2"], // 10 valid: main is in the database
          ["Broken main", "BAD-001", "", "2024-13-01"], // 11 invalid date
          ["Child of broken main", "BAD-001", "KID-1"], // 12 its main row will not be imported
        ]);
        const byRow = Object.fromEntries(checks.map(check => [check.rowNumber, check.errors.join(" ")]));
        expect(checks.filter(check => check.valid).map(check => check.rowNumber)).toEqual([2, 4, 6, 10]);
        expect(byRow[3]).toContain('Main asset "GHOST-001" was not found.');
        expect(byRow[5]).toBe('Asset ID "rig-001" already has a main asset record in row 4.');
        expect(byRow[7]).toBe('Sub Asset ID "pump-01" under Asset ID "RIG-001" is already in row 6.');
        expect(byRow[8]).toBe('Asset ID "DBMAIN-001" already has a main asset record in the database.');
        expect(byRow[9]).toBe('Sub Asset ID "DB-SUB-1" already exists under Asset ID "DBMAIN-001" in the database.');
        expect(byRow[11]).toMatch(/Purchase date/);
        expect(byRow[12]).toBe('Main asset "BAD-001" (row 11) has errors, so this sub-asset cannot be imported.');
        expect(imported).toMatchObject({ successfulRows: 4, failures: [] });
        expect(await pairs()).toEqual(expect.arrayContaining(["CHAIR-001/", "RIG-001/", "RIG-001/PUMP-01", "DBMAIN-001/DB-SUB-2"]));
        expect((await pairs()).some(pair => /GHOST|BAD-001/.test(pair))).toBe(false);

        // Uploading the same file again: every row now collides with the database.
        const again = await upload(format, [["Chair", "CHAIR-001", ""], ["Pump", "RIG-001", "PUMP-01"]]);
        expect(again.checks.map(check => check.errors)).toEqual([['Asset ID "CHAIR-001" already has a main asset record in the database.'], ['Sub Asset ID "PUMP-01" already exists under Asset ID "RIG-001" in the database.']]);
      });

      it("finds a main asset in a later batch of a large file", async () => {
        const filler = Array.from({ length: BULK_BATCH_SIZE + 10 }, (_, index) => [`Item ${index}`, `FILL-${index}`, ""]);
        const { checks, imported } = await upload(format, [["Late engine", "LATE-RIG", "ENGINE-01"], ...filler, ["Late rig", "LATE-RIG", ""]]);
        expect(checks.every(check => check.valid)).toBe(true);
        expect(imported).toMatchObject({ successfulRows: filler.length + 2, failures: [] });
        expect(await pairs()).toEqual(expect.arrayContaining(["LATE-RIG/", "LATE-RIG/ENGINE-01"]));
      }, 120_000);
    });
  }

  it("applies the same rules when saving, even without a preview", async () => {
    const caller = appRouter.createCaller(context);
    const result = await caller.asset.bulkCreate({ fileName: "direct.xlsx", rows: [
      { rowNumber: 2, row: { assetId: "NOPARENT-1", subAssetId: "S-1", name: "Orphan" } },
      { rowNumber: 3, row: { assetId: "DBMAIN-001", name: "Duplicate main" } },
      { rowNumber: 4, row: { assetId: "DBMAIN-001", subAssetId: "DB-SUB-1", name: "Duplicate pair" } },
      { rowNumber: 5, row: { assetId: "NEWRIG", subAssetId: "S-1", name: "Sub listed first" } },
      { rowNumber: 6, row: { assetId: "NEWRIG", name: "Main listed second" } },
    ] });
    expect(result.successfulRows).toBe(2);
    expect(result.failures).toEqual([
      { rowNumber: 2, message: expect.stringContaining('Main asset "NOPARENT-1" was not found.') },
      { rowNumber: 3, message: 'Asset ID "DBMAIN-001" already has a main asset record in the database.' },
      { rowNumber: 4, message: 'Sub Asset ID "DB-SUB-1" already exists under Asset ID "DBMAIN-001" in the database.' },
    ]);
  });

  it("applies the same rules on the CSV import page", async () => {
    const caller = appRouter.createCaller(context);
    const csv = ["Asset Name,Asset ID,Sub Asset ID", "Chair,CHAIR-001,", "Engine,RIG-001,ENGINE-01", "Pump,RIG-001,PUMP-01", "Rig,RIG-001,", "Ghost,GHOST-001,PART-1", "Rig again,RIG-001,", "Pump again,RIG-001,PUMP-01", "Existing main,DBMAIN-001,", "Existing sub,DBMAIN-001,DB-SUB-1"].join("\n");
    const result = await caller.asset.importCsv({ fileName: "assets.csv", csv });
    expect(result.successfulRows).toBe(4);
    expect(result.errors.map(error => [error.rowNumber, error.message])).toEqual([
      [6, expect.stringContaining('Main asset "GHOST-001" was not found.')],
      [7, 'Asset ID "RIG-001" already has a main asset record in row 5.'],
      [8, 'Sub Asset ID "PUMP-01" under Asset ID "RIG-001" is already in row 4.'],
      [9, 'Asset ID "DBMAIN-001" already has a main asset record in the database.'],
      [10, 'Sub Asset ID "DB-SUB-1" already exists under Asset ID "DBMAIN-001" in the database.'],
    ]);
    expect(await pairs()).toEqual(expect.arrayContaining(["CHAIR-001/", "RIG-001/", "RIG-001/ENGINE-01", "RIG-001/PUMP-01"]));
  });
});
