import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { assets, assetCategories, departments, locations } from "../drizzle/schema";
import { requireDb } from "./_core/localAuth";
import { parseStatusFilter } from "../shared/assetStatusGroups";
import { statusFilterOptions } from "../client/src/lib/assetStatusUi";

const enabled = Boolean(process.env.FILTERS_TEST_DATABASE_URL);

type Fixture = { assetId: string; name: string; status: "available" | "assigned" | "checked_out" | "under_maintenance" | "lost" | "damaged" | "retired" | "disposed"; condition?: "new" | "good" | "fair" | "damaged" | "critical"; departmentName: string | null; locationName: string | null; categoryName: string | null; serialNumber?: string };
// Varied on purpose: repeated values, a lower-case spelling, blanks, and every status.
const FIXTURES: Fixture[] = [
  { assetId: "A-01", name: "Laptop Dell", status: "available", departmentName: "IT", locationName: "Hyderabad HQ", categoryName: "Computers" },
  { assetId: "A-02", name: "Laptop HP", status: "checked_out", departmentName: "IT", locationName: "Pune Office", categoryName: "Computers" },
  { assetId: "A-03", name: "Desk", status: "available", departmentName: "Finance", locationName: "Hyderabad HQ", categoryName: "Furniture" },
  { assetId: "A-04", name: "Chair", status: "assigned", departmentName: "Finance", locationName: "Pune Office", categoryName: "Furniture" },
  { assetId: "A-05", name: "Laptop Lenovo", status: "under_maintenance", departmentName: "it", locationName: "Hyderabad HQ", categoryName: "Computers" },
  { assetId: "A-06", name: "Printer", status: "damaged", condition: "damaged", departmentName: "Operations", locationName: "Pune Office", categoryName: "Office Equipment" },
  { assetId: "A-07", name: "Laptop Old", status: "retired", departmentName: "IT", locationName: "Store Room", categoryName: "Computers" },
  { assetId: "A-08", name: "Phone", status: "available", condition: "critical", departmentName: null, locationName: null, categoryName: null },
  { assetId: "A-09", name: "Laptop Spare", status: "lost", departmentName: "Operations", locationName: "Store Room", categoryName: "Computers" },
  { assetId: "A-10", name: "Projector", status: "disposed", departmentName: "Finance", locationName: "Hyderabad HQ", categoryName: "Office Equipment" },
];

/** Independent expectation: what each filter means, written without the app's SQL. */
function expected(filters: { search?: string; status: string; department: string; location: string; category: string }) {
  const parsed = parseStatusFilter(filters.status);
  const same = (value: string | null, wanted: string) => wanted === "all" || (value ?? "").toLowerCase() === wanted.toLowerCase();
  return FIXTURES.filter(row => {
    if (parsed.kind === "statuses" && !(parsed.statuses as string[]).includes(row.status)) return false;
    if (parsed.kind === "conditionReview" && !((parsed.statuses as string[]).includes(row.status) && parsed.conditions.includes(row.condition ?? "good"))) return false;
    if (!same(row.departmentName, filters.department) || !same(row.locationName, filters.location) || !same(row.categoryName, filters.category)) return false;
    return !filters.search || [row.assetId, row.name, row.serialNumber].some(value => value?.toLowerCase().includes(filters.search!.toLowerCase()));
  }).map(row => row.assetId).sort();
}

describe.skipIf(!enabled)("Asset Register filters (real MySQL)", () => {
  let caller: ReturnType<typeof appRouter.createCaller>;
  const list = async (input: { search?: string; status?: string; department?: string; location?: string; category?: string }) => {
    const result = await caller.asset.list({ status: "all", department: "all", location: "all", category: "all", ...input, page: 1, pageSize: 100 });
    return { ids: result.rows.map(row => row.assetId).sort(), total: result.total };
  };

  beforeAll(async () => {
    const url = new URL(process.env.FILTERS_TEST_DATABASE_URL!);
    if (!/^\/asset_tracker_filters_test_\d+$/.test(url.pathname) || process.env.DATABASE_URL !== url.toString()) throw new Error("Use the disposable integration runner.");
    const db = await requireDb();
    await db.insert(assets).values(FIXTURES.map(row => ({ ...row, condition: row.condition ?? "good" })));
    // Catalog entries: one in use, one not used by any asset yet.
    await db.insert(departments).values([{ name: "Finance", code: "FIN" }, { name: "HR", code: "HR" }]);
    await db.insert(locations).values([{ name: "Chennai Office" }]);
    await db.insert(assetCategories).values([{ name: "Furniture" }, { name: "Vehicles" }]);
    const user = { id: 1, employeeId: "ADMIN001", employeeRecordId: null, name: "Admin", email: null, role: "admin", mustChangePassword: false } as const;
    caller = appRouter.createCaller({ user, req: { ip: "127.0.0.1", headers: {} }, res: {} } as unknown as TrpcContext);
  }, 30_000);
  afterAll(async () => undefined);

  it("offers the department, location and category values the app already uses", async () => {
    expect(await caller.asset.registerFilters()).toEqual({
      categories: ["Computers", "Furniture", "Office Equipment", "Vehicles"],
      departments: ["Finance", "HR", "IT", "Operations"],
      locations: ["Chennai Office", "Hyderabad HQ", "Pune Office", "Store Room"],
    });
  });

  it("filters by Department, Location and Category on their own", async () => {
    expect(await list({ department: "IT" })).toEqual({ ids: ["A-01", "A-02", "A-05", "A-07"], total: 4 });
    expect(await list({ department: "Finance" })).toEqual({ ids: ["A-03", "A-04", "A-10"], total: 3 });
    expect(await list({ location: "Pune Office" })).toEqual({ ids: ["A-02", "A-04", "A-06"], total: 3 });
    expect(await list({ location: "Store Room" })).toEqual({ ids: ["A-07", "A-09"], total: 2 });
    expect(await list({ category: "Furniture" })).toEqual({ ids: ["A-03", "A-04"], total: 2 });
    expect(await list({ category: "Office Equipment" })).toEqual({ ids: ["A-06", "A-10"], total: 2 });
    // A catalog value no asset uses yet returns nothing rather than everything.
    expect(await list({ department: "HR" })).toEqual({ ids: [], total: 0 });
  });

  it("combines the new filters with each other, Status and search", async () => {
    expect((await list({ department: "IT", location: "Hyderabad HQ" })).ids).toEqual(["A-01", "A-05"]);
    expect((await list({ department: "IT", category: "Computers", location: "Pune Office" })).ids).toEqual(["A-02"]);
    expect((await list({ department: "IT", status: "available" })).ids).toEqual(["A-01"]);
    expect((await list({ department: "IT", status: "group:in_use" })).ids).toEqual(["A-02"]);
    expect((await list({ category: "Computers", search: "lenovo" })).ids).toEqual(["A-05"]);
    expect((await list({ search: "Laptop", status: "group:needs_attention", department: "Operations", location: "Store Room", category: "Computers" })).ids).toEqual(["A-09"]);
  });

  it("matches the expected rows for every combination of Status, Department, Location, Category and search", async () => {
    const options = await caller.asset.registerFilters();
    const statuses = statusFilterOptions.map(([value]) => value);
    let checked = 0;
    for (const status of statuses)
      for (const department of ["all", ...options.departments])
        for (const location of ["all", ...options.locations])
          for (const category of ["all", ...options.categories])
            for (const search of [undefined, "Laptop"]) {
              const filters = { status, department, location, category, search };
              const actual = await list(filters);
              expect({ filters, ids: actual.ids, total: actual.total }).toEqual({ filters, ids: expected(filters), total: expected(filters).length });
              checked += 1;
            }
    expect(checked).toBe(statuses.length * 5 * 5 * 5 * 2);
  }, 240_000);

  it("keeps the Status filter working as before", async () => {
    expect((await list({ status: "all" })).total).toBe(FIXTURES.length);
    expect((await list({ status: "available" })).ids).toEqual(["A-01", "A-03", "A-08"]);
    expect((await list({ status: "group:in_use" })).ids).toEqual(["A-02", "A-04"]);
    expect((await list({ status: "group:needs_attention" })).ids).toEqual(["A-05", "A-06", "A-09"]);
    expect((await list({ status: "group:retired" })).ids).toEqual(["A-07", "A-10"]);
    expect((await list({ status: "review:condition" })).ids).toEqual(["A-08"]);
    expect((await list({ status: "not-a-status" })).total).toBe(0);
  });

  it("is admin-only like the rest of the register", async () => {
    const employee = appRouter.createCaller({ user: { id: 2, employeeId: "EMP001", employeeRecordId: null, name: "Emp", email: null, role: "employee", mustChangePassword: false }, req: { ip: "127.0.0.1", headers: {} }, res: {} } as unknown as TrpcContext);
    await expect(employee.asset.registerFilters()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
