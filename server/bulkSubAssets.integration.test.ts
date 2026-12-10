import * as XLSX from "xlsx";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc, sql } from "drizzle-orm";
import { appRouter } from "./routers";
import { requireDb } from "./_core/localAuth";
import type { TrpcContext } from "./_core/context";
import { assets } from "../drizzle/schema";
import { BULK_BATCH_SIZE, importInBatches, readBulkSheet, validateInBatches, type BulkCheck } from "../client/src/lib/bulkUpload";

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
  const imported = await importInBatches(validRows, batch => caller.asset.bulkCreate({ fileName, rows: batch }));
  return { checks, imported };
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
      { rowNumber: 2, row: { assetId: "13000340", subAssetId: "01", name: "Part 1" } },
      { rowNumber: 3, row: { assetId: "13000340", subAssetId: "02", name: "Part 2" } },
      { rowNumber: 4, row: { assetId: "13000340", subAssetId: "01", name: "Part 1 again" } },
      { rowNumber: 5, row: { assetId: "DBMAIN-001", name: "Repeated blank" } },
      { rowNumber: 6, row: { assetId: "DBMAIN-001", subAssetId: "DB-SUB-1", name: "Repeated pair" } },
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
    const csv = ["Asset Name,Asset ID,Sub Asset ID", "Part 1,13000340,01", "Part 2,13000340,02", "Chair,CHAIR-001,", "Part 1 again,13000340,01", "Chair again,CHAIR-001,", "Existing blank,DBMAIN-001,", "Existing pair,DBMAIN-001,DB-SUB-1"].join("\n");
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
});
