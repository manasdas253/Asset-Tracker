import { getTableName, type SQL } from "drizzle-orm";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import QRCode from "qrcode";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { assetRouter } from "./assetRouter";
import type { TrpcContext } from "./_core/context";

const state = vi.hoisted(() => ({ rows: {} as Record<string, any[]>, failQr: false }));
vi.mock("./db", () => ({ getDb: async () => fakeDb }));
const dialect = new MySqlDialect();
const fakeDb: any = {
  insert: (table: any) => ({ values: async (values: any) => {
    const name = getTableName(table);
    if (name === "qr_codes" && state.failQr) throw new Error("QR storage failed");
    const rows = state.rows[name] ??= [];
    const id = rows.length + 1;
    rows.push({ id, isActive: 1, createdAt: new Date(), updatedAt: new Date(), ...values });
    return [{ insertId: id }];
  } }),
  select: () => ({ from: (table: any) => {
    const name = getTableName(table);
    let rows = state.rows[name] ?? [];
    const chain: any = {
      where: (sql: SQL) => {
        const params = dialect.sqlToQuery(sql).params;
        rows = rows.filter(row => name === "qr_codes" ? (typeof params[0] === "string" ? row.token === params[0] && row.isActive === params[1] : row.assetId === params[0]) : name === "assets" ? (typeof params[0] === "string" ? String(row.assetId).toLowerCase() === params[0].toLowerCase() : row.id === params[0]) : row.assetId === params[0]);
        return chain;
      },
      limit: (n: number) => Promise.resolve(rows.slice(0, n)),
      orderBy: () => chain,
      then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
    };
    return chain;
  } }),
  update: (table: any) => ({ set: (patch: any) => ({ where: async (sql: SQL) => {
    const [id] = dialect.sqlToQuery(sql).params;
    const row = state.rows[getTableName(table)]?.find(row => row.id === id);
    if (row) Object.assign(row, Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)));
  } }) }),
  transaction: async (callback: any) => {
    const snapshot = structuredClone(state.rows);
    try { return await callback(fakeDb); }
    catch (error) { state.rows = snapshot; throw error; }
  },
};
const context = (authenticated = true): TrpcContext => ({
  user: authenticated ? { id: 1, role: "admin" } as TrpcContext["user"] : null,
  req: { protocol: "http", headers: {}, get: () => "localhost:3000" } as TrpcContext["req"],
  res: {} as TrpcContext["res"],
});

beforeEach(() => { state.rows = {}; state.failQr = false; vi.stubEnv("APP_BASE_URL", "https://assets.example.com/"); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("persistent QR registration and lookup", () => {
  it("validates and persists optional Sub Asset IDs in bulk uploads", async () => {
    const caller = assetRouter.createCaller(context());
    const rows = [
      { assetId: "BULK-1", name: "First laptop", subAssetId: "  PART-A  ", purchaseCost: "500", locationName: "HQ" },
      { assetId: "BULK-2", name: "Second laptop", purchaseCost: "18,000", locationName: "HQ" },
      { assetId: "BULK-3", name: "Invalid laptop", subAssetId: "A".repeat(81), purchaseCost: "500", locationName: "HQ" },
    ];
    const checks = await caller.bulkValidate({ rows });
    expect(checks.map(row => row.valid)).toEqual([true, true, false]);
    expect(checks[2].errors.join(" ")).toContain("subAssetId");
    await expect(caller.bulkCreate({ fileName: "assets.xlsx", rows: rows.slice(0, 2).map((row, index) => ({ row, rowNumber: index + 2 })) })).resolves.toMatchObject({ successfulRows: 2, failedRows: 0 });
    expect(state.rows.assets[0]).toMatchObject({ assetId: "BULK-1", subAssetId: "PART-A" });
    expect(state.rows.assets[1].subAssetId).toBeUndefined();
    expect(state.rows.qr_codes).toHaveLength(2);
  });

  it("imports Sub Asset IDs from CSV and reports overlong values", async () => {
    const result = await assetRouter.createCaller(context()).importCsv({
      fileName: "assets.csv",
      csv: `Asset Name,Asset ID,Sub Asset ID,Purchase Cost (INR ₹),Location\nFirst laptop,CSV-1, PART-A ,500,HQ\nSecond laptop,CSV-2,,0.01,HQ\nInvalid laptop,CSV-3,${"A".repeat(81)},500,HQ`,
    });
    expect(result).toMatchObject({ successfulRows: 2, failedRows: 1 });
    expect(result.errors[0]).toMatchObject({ rowNumber: 4, fieldName: "Sub Asset ID" });
    expect(state.rows.assets[0]).toMatchObject({ assetId: "CSV-1", subAssetId: "PART-A" });
    expect(state.rows.assets[1].subAssetId).toBeUndefined();
  });

  it("saves, edits, and clears an optional Sub Asset ID without changing Asset ID", async () => {
    const caller = assetRouter.createCaller(context());
    const created = await caller.create({ assetId: "TEST-1", name: "Laptop", subAssetId: "  PART-A  ", purchaseCost: "500", locationName: "HQ" });
    expect((await caller.byId({ id: created.id }))?.asset).toMatchObject({ assetId: "TEST-1", subAssetId: "PART-A" });
    await caller.update({ id: created.id, changes: { name: "Renamed laptop" } });
    expect((await caller.byId({ id: created.id }))?.asset.subAssetId).toBe("PART-A");
    await caller.update({ id: created.id, changes: { subAssetId: "  PART-B  " } });
    expect((await caller.byId({ id: created.id }))?.asset.subAssetId).toBe("PART-B");
    await caller.update({ id: created.id, changes: { subAssetId: "  " } });
    expect((await caller.byId({ id: created.id }))?.asset).toMatchObject({ assetId: "TEST-1", subAssetId: null });
    await expect(caller.create({ assetId: "TEST-2", name: "Second laptop", purchaseCost: "500", locationName: "HQ" })).resolves.toMatchObject({ assetId: "TEST-2" });
    await expect(caller.create({ name: "Invalid laptop", subAssetId: "A".repeat(81), purchaseCost: "500", locationName: "HQ" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("records the condition after repair when maintenance ends, and bulk update can set condition", async () => {
    const caller = assetRouter.createCaller(context());
    const fixed = await caller.create({ assetId: "MNT-1", name: "Repaired laptop", condition: "damaged", purchaseCost: "500", locationName: "HQ" });
    await caller.setLifecycle({ id: fixed.id, action: "maintenance_start" });
    await caller.setLifecycle({ id: fixed.id, action: "maintenance_end" });
    const row = (id: number) => state.rows.assets.find(item => item.id === id)!;
    expect(row(fixed.id)).toMatchObject({ status: "available", condition: "good" });

    const broken = await caller.create({ assetId: "MNT-2", name: "Still broken", condition: "damaged", purchaseCost: "500", locationName: "HQ" });
    await caller.setLifecycle({ id: broken.id, action: "maintenance_start" });
    await caller.setLifecycle({ id: broken.id, action: "maintenance_end", condition: "critical" });
    expect(row(broken.id)).toMatchObject({ status: "damaged", condition: "critical" });

    await caller.setLifecycle({ id: broken.id, action: "retire" });
    expect(row(broken.id)).toMatchObject({ status: "retired", condition: "critical" });

    await caller.bulkUpdate({ ids: [fixed.id], status: "available", condition: "fair", confirm: true });
    expect(row(fixed.id)).toMatchObject({ status: "available", condition: "fair" });
    await caller.bulkUpdate({ ids: [fixed.id], locationName: "Noida", confirm: true });
    expect(row(fixed.id)).toMatchObject({ status: "available", condition: "fair", locationName: "Noida" });
  });

  it("clears emptied fields on edit and rejects unreadable costs or dates instead of dropping them", async () => {
    const caller = assetRouter.createCaller(context());
    const created = await caller.create({ assetId: "EDIT-1", name: "Laptop", vendor: "Old Vendor", serialNumber: "SER-1", notes: "old note", categoryName: "Computers", purchaseCost: "1,20,000", purchaseDate: "2024-03-15", locationName: "HQ" });
    const asset = () => state.rows.assets.find(row => row.id === created.id)!;
    expect(asset()).toMatchObject({ purchaseCost: "120000.00" });
    expect(asset().purchaseDate.toISOString().slice(0, 10)).toBe("2024-03-15");

    await caller.update({ id: created.id, changes: { vendor: "", serialNumber: "  ", notes: "", categoryName: "", purchaseCost: "", purchaseDate: "" } });
    expect(asset()).toMatchObject({ vendor: null, serialNumber: null, notes: null, categoryName: null, purchaseCost: null, purchaseDate: null, name: "Laptop" });

    await caller.update({ id: created.id, changes: { purchaseCost: "₹ 1,20,000.50" } });
    expect(asset().purchaseCost).toBe("120000.50");
    await expect(caller.update({ id: created.id, changes: { purchaseCost: "twelve thousand" } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Purchase cost") });
    await expect(caller.update({ id: created.id, changes: { purchaseCost: "-5" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.update({ id: created.id, changes: { purchaseDate: "31/02/2024" } })).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("Purchase date") });
    expect(asset().purchaseCost).toBe("120000.50");

    // Required columns are never blanked by an empty edit.
    expect(asset().currency).toBe("INR");
    await caller.update({ id: created.id, changes: { currency: "" } });
    expect(asset().currency).toBe("INR");
    await expect(caller.update({ id: created.id, changes: { name: "" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await expect(caller.create({ assetId: "EDIT-2", name: "Bad cost", purchaseCost: "abc", locationName: "HQ" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(state.rows.assets.some(row => row.assetId === "EDIT-2")).toBe(false);
    const checks = await caller.bulkValidate({ rows: [{ assetId: "EDIT-3", name: "Ok", purchaseCost: "1,20,000", locationName: "HQ" }, { assetId: "EDIT-4", name: "Bad", purchaseCost: "1.2.3", purchaseDate: "2024-13-01", locationName: "HQ" }] });
    expect(checks[0]).toMatchObject({ valid: true });
    expect(checks[1].errors.join(" ")).toMatch(/Purchase date.*Purchase Cost \(INR ₹\) must be a number greater than ₹0/);
  });

  it("Register an asset requires Purchase Cost greater than ₹0 and checks it on the server before saving", async () => {
    const caller = assetRouter.createCaller(context());
    const cases: [unknown, string][] = [
      [undefined, "Purchase Cost (INR ₹) is required."], ["", "Purchase Cost (INR ₹) is required."],
      ["0", "Purchase Cost (INR ₹) must be greater than ₹0."], [0, "Purchase Cost (INR ₹) must be greater than ₹0."], ["-500", "Purchase Cost (INR ₹) must be greater than ₹0."],
      ["abc", "Purchase Cost (INR ₹) must be a number greater than ₹0, e.g. 500 or 18,000."],
      ["0.004", "Purchase Cost (INR ₹) must be at least ₹0.01; this amount would be saved as ₹0.00."],
    ];
    for (const [purchaseCost, message] of cases) {
      await expect(caller.create({ assetId: "COST-X", name: "Laptop", purchaseCost: purchaseCost as any, locationName: "HQ" })).rejects.toMatchObject({ code: "BAD_REQUEST", message });
    }
    expect(state.rows.assets ?? []).toHaveLength(0);
    for (const [index, purchaseCost] of ["0.01", "500", "18,000"].entries()) await caller.create({ assetId: `COST-${index}`, name: "Laptop", purchaseCost, locationName: "HQ" });
    expect(state.rows.assets.map(row => row.purchaseCost)).toEqual(["0.01", "500.00", "18000.00"]);
    // Editing keeps its old rules: an existing asset's cost can still be cleared.
    await caller.update({ id: state.rows.assets[0].id, changes: { purchaseCost: "" } });
    expect(state.rows.assets[0].purchaseCost).toBeNull();
  });

  it("Register an asset and bulk preview require a Location; editing can still clear it", async () => {
    const caller = assetRouter.createCaller(context());
    for (const locationName of [undefined, "", "   "]) {
      await expect(caller.create({ assetId: "LOC-X", name: "Laptop", purchaseCost: "500", locationName })).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Location is required" });
    }
    expect(state.rows.assets ?? []).toHaveLength(0);
    const checks = await caller.bulkValidate({ rows: [{ assetId: "LOC-1", name: "Blank", purchaseCost: "500", locationName: "  " }, { assetId: "LOC-2", name: "Missing", purchaseCost: "500" }, { assetId: "LOC-3", name: "Filled", purchaseCost: "500", locationName: "Pune" }] });
    expect(checks.map(check => [check.rowNumber, check.valid, check.errors])).toEqual([[2, false, ["Location is required"]], [3, false, ["Location is required"]], [4, true, []]]);
    const created = await caller.create({ assetId: "LOC-OK", name: "Laptop", purchaseCost: "500", locationName: " HQ " });
    expect(state.rows.assets[0].locationName).toBe("HQ");
    await caller.update({ id: created.id, changes: { locationName: "" } });
    expect(state.rows.assets[0].locationName).toBeNull();
  });

  it("requires a user-entered Asset ID everywhere and never generates one", async () => {
    const caller = assetRouter.createCaller(context());
    await expect(caller.create({ name: "No ID laptop", purchaseCost: "500", locationName: "HQ" } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.create({ assetId: "   ", name: "Blank ID laptop", purchaseCost: "500", locationName: "HQ" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(caller.create({ assetId: "  IIMS-LAP-0001  ", name: "Laptop", purchaseCost: "500", locationName: "HQ" })).resolves.toMatchObject({ assetId: "IIMS-LAP-0001" });
    await expect(caller.create({ assetId: "IIMS-LAP-0001", name: "Duplicate laptop", purchaseCost: "500", locationName: "HQ" })).rejects.toMatchObject({ code: "CONFLICT", message: 'Asset ID "IIMS-LAP-0001" already exists.' });
    expect(state.rows.assets).toHaveLength(1);

    const checks = await caller.bulkValidate({ rows: [{ name: "Missing ID", purchaseCost: "500", locationName: "HQ" }, { assetId: "IIMS-LAP-0002", name: "Ok", purchaseCost: "500", locationName: "HQ" }] });
    expect(checks.map(row => row.valid)).toEqual([false, true]);
    expect(checks[0].errors.join(" ")).toContain("Asset ID is required.");

    const imported = await caller.importCsv({ fileName: "assets.csv", csv: "Asset Name,Asset ID,Purchase Cost (INR ₹),Location\nNo ID laptop,,500,HQ\nTagged laptop,IIMS-LAP-0003,500,HQ" });
    expect(imported).toMatchObject({ successfulRows: 1, failedRows: 1 });
    expect(imported.errors[0]).toMatchObject({ rowNumber: 2, fieldName: "Asset ID", message: "Asset ID is required." });
    expect(state.rows.assets.map(row => row.assetId)).toEqual(["IIMS-LAP-0001", "IIMS-LAP-0003"]);
    expect(state.rows.assets.some(row => /^AST-/.test(row.assetId))).toBe(false);
  });

  it("automatically saves distinct QR identities and encodes the canonical public URL", async () => {
    const encode = vi.spyOn(QRCode, "toDataURL");
    const caller = assetRouter.createCaller(context());
    const first = await caller.create({ assetId: "TEST-1", name: "First laptop", purchaseCost: "500", locationName: "HQ" });
    const second = await caller.create({ assetId: "TEST-2", name: "Second laptop", purchaseCost: "500", locationName: "HQ" });
    expect(first.qr.token).not.toBe(second.qr.token);
    expect(first.qr.publicUrl).toBe(`https://assets.example.com/asset/${first.qr.token}`);
    expect(first.qr.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(encode).toHaveBeenCalledWith(first.qr.publicUrl, expect.objectContaining({ margin: 4 }));
    expect(state.rows.qr_codes).toHaveLength(2);
  });

  it("serves current details to an authorized admin through the unchanged QR after an edit", async () => {
    const caller = assetRouter.createCaller(context());
    const created = await caller.create({ assetId: "TEST-1", name: "Laptop", model: "5440", serialNumber: "SN-1", locationName: "HQ", purchaseCost: "500" });
    const publicCaller = assetRouter.createCaller(context());
    expect((await publicCaller.publicByToken({ token: created.qr.token }))?.asset.locationName).toBe("HQ");
    await caller.update({ id: created.id, changes: { name: "Updated laptop", locationName: "Branch office", model: "5450", purchaseDate: "2026-03-15" } });
    const scanned = await publicCaller.publicByToken({ token: created.qr.token });
    expect(scanned?.asset).toMatchObject({ name: "Updated laptop", locationName: "Branch office", model: "5450", serialNumber: "SN-1" });
    expect(scanned?.qr).toMatchObject(created.qr);
    expect(state.rows.qr_codes).toHaveLength(1);
    await expect(assetRouter.createCaller(context(false)).create({ name: "Unauthorized asset", purchaseCost: "500", locationName: "HQ" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("returns no details for unknown and inactive tokens", async () => {
    const created = await assetRouter.createCaller(context()).create({ assetId: "TEST-1", name: "Laptop", purchaseCost: "500", locationName: "HQ" });
    const caller = assetRouter.createCaller(context());
    await expect(caller.publicByToken({ token: "QR-DOES-NOT-EXIST" })).resolves.toBeUndefined();
    state.rows.qr_codes[0].isActive = 0;
    await expect(caller.publicByToken({ token: created.qr.token })).resolves.toBeUndefined();
  });

  it("rolls back registration when QR persistence fails", async () => {
    state.failQr = true;
    await expect(assetRouter.createCaller(context()).create({ assetId: "TEST-1", name: "Laptop", purchaseCost: "500", locationName: "HQ" })).rejects.toThrow("Could not save");
    expect(state.rows.assets ?? []).toHaveLength(0);
    expect(state.rows.qr_codes ?? []).toHaveLength(0);
  });
});
