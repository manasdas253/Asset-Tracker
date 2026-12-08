import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTRPCProxyClient, httpLink } from "@trpc/client";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import superjson from "superjson";
import { and, eq } from "drizzle-orm";
import { appRouter, type AppRouter } from "./routers";
import { createContext } from "./_core/context";
import { requestSecurity } from "./_core/requestSecurity";
import { assets, authAccounts, authRateLimits, authSessions, departments, employeeAssetPermissions, employeeAssetScopeGrants, locations, qrCodes, securityAuditLogs } from "../drizzle/schema";
import { requireDb } from "./_core/localAuth";
import { hashPassword } from "./_core/passwords";

const enabled = Boolean(process.env.ACCESS_TEST_DATABASE_URL);
const password = "Scoped access password 123!";

// Each fixture is reachable by exactly one route (or none), so every grant type is tested on its own.
const FIXTURES = [
  { assetId: "IND-1", name: "Individually granted laptop", departmentName: "Finance", locationName: "Pune Office", token: "QR-SCOPE-IND-0001" },
  { assetId: "DEP-1", name: "IT department laptop", departmentName: "IT", locationName: "Hyderabad HQ", token: "QR-SCOPE-DEP-0001" },
  { assetId: "DEP-2", name: "IT department monitor (lower-case)", departmentName: "it", locationName: "Store Room", token: "QR-SCOPE-DEP-0002" },
  { assetId: "LOC-1", name: "Chennai plant scanner", departmentName: "Operations", locationName: "Chennai Plant", token: "QR-SCOPE-LOC-0001" },
  { assetId: "NONE-1", name: "Ungranted printer", departmentName: "Operations", locationName: "Store Room", token: "QR-SCOPE-NONE-0001" },
  { assetId: "NULL-1", name: "Unassigned phone", departmentName: null, locationName: null, token: "QR-SCOPE-NULL-0001" },
] as const;
type Code = (typeof FIXTURES)[number]["assetId"];

describe.skipIf(!enabled)("employee asset access by individual, department and location grants (real Express/tRPC/MySQL)", () => {
  let db: Awaited<ReturnType<typeof requireDb>>;
  let server: Server;
  let endpoint: string;
  let adminId: number;
  let employeeId: number;
  let otherEmployeeId: number;
  const ids = {} as Record<Code, number>;
  const token = (code: Code) => FIXTURES.find(item => item.assetId === code)!.token;

  function browser() {
    let cookie = "";
    const client = createTRPCProxyClient<AppRouter>({ links: [httpLink({ url: endpoint, transformer: superjson, fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("origin", "http://localhost:3000");
      if (cookie) headers.set("cookie", cookie);
      const response = await fetch(url, { ...init, headers });
      const value = response.headers.get("set-cookie");
      if (value) cookie = value.split(";")[0];
      return response;
    } })] });
    return client;
  }
  async function signIn(id: string) {
    const client = browser();
    await client.auth.login.mutate({ employeeId: id, password });
    return client;
  }
  type Client = Awaited<ReturnType<typeof signIn>>;
  const visibleCodes = async (client: Client) => (await client.asset.accessible.query({ page: 1, pageSize: 100 })).rows.map(row => row.assetId).sort();
  const canOpen = async (client: Client, code: Code) => {
    try { return (await client.asset.byId.query({ id: ids[code] }))?.asset.assetId === code; }
    catch (error) { if ((error as { data?: { code?: string } }).data?.code === "FORBIDDEN") return false; throw error; }
  };
  const directLinkResults = async (client: Client) => Object.fromEntries(await Promise.all(FIXTURES.map(async item => [item.assetId, await canOpen(client, item.assetId)] as const)));
  const grantScope = (admin: Client, scopeType: "department" | "location", value: string, allowed = true, accountId = employeeId) => admin.auth.setScopeGrant.mutate({ accountId, scopeType, value, allowed });

  beforeAll(async () => {
    const url = new URL(process.env.ACCESS_TEST_DATABASE_URL!);
    if (!/^\/asset_tracker_access_test_\d+$/.test(url.pathname) || process.env.DATABASE_URL !== url.toString()) throw new Error("Use the disposable integration runner.");
    db = await requireDb();
    await db.insert(departments).values([{ name: "Finance", code: "FIN" }, { name: "IT", code: "IT" }, { name: "Operations", code: "OPS" }]);
    await db.insert(locations).values([{ name: "Pune Office" }, { name: "Hyderabad HQ" }, { name: "Store Room" }, { name: "Chennai Plant" }]);
    for (const item of FIXTURES) {
      const id = Number((await db.insert(assets).values({ assetId: item.assetId, name: item.name, departmentName: item.departmentName, locationName: item.locationName }))[0].insertId);
      ids[item.assetId] = id;
      await db.insert(qrCodes).values({ assetId: id, token: item.token, publicUrl: `http://localhost:3000/asset/${item.token}`, qrDataUrl: "data:image/png;base64,fixture" });
    }
    const app = express();
    app.use(express.json());
    app.use("/api", requestSecurity);
    app.use("/api/trpc", createExpressMiddleware({ router: appRouter, createContext }));
    server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
  }, 30_000);
  beforeEach(async () => {
    for (const table of [authSessions, employeeAssetScopeGrants, employeeAssetPermissions, securityAuditLogs, authRateLimits]) await db.delete(table);
    await db.delete(authAccounts);
    const passwordHash = await hashPassword(password);
    adminId = Number((await db.insert(authAccounts).values({ loginId: "ADMIN001", name: "Admin", role: "admin", passwordHash, mustChangePassword: 0 }))[0].insertId);
    employeeId = Number((await db.insert(authAccounts).values({ loginId: "EMP001", name: "Scoped Employee", role: "employee", passwordHash, mustChangePassword: 0 }))[0].insertId);
    otherEmployeeId = Number((await db.insert(authAccounts).values({ loginId: "EMP002", name: "Other Employee", role: "employee", passwordHash, mustChangePassword: 0 }))[0].insertId);
    // Restore fixture placement, in case a test moved an asset.
    for (const item of FIXTURES) await db.update(assets).set({ departmentName: item.departmentName, locationName: item.locationName }).where(eq(assets.id, ids[item.assetId]));
  }, 30_000);
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  it("shows an employee nothing until access is granted, and every asset to admins", async () => {
    const anonymous = browser();
    await expect(anonymous.asset.accessible.query({})).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    await expect(anonymous.asset.byId.query({ id: ids["DEP-1"] })).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
    const employee = await signIn("EMP001");
    expect(await visibleCodes(employee)).toEqual([]);
    expect(Object.values(await directLinkResults(employee)).every(open => !open)).toBe(true);
    const admin = await signIn("ADMIN001");
    expect(await visibleCodes(admin)).toEqual(FIXTURES.map(item => item.assetId).sort());
  });

  it("grants individual, department and location access, each on its own", async () => {
    const admin = await signIn("ADMIN001");
    const employee = await signIn("EMP001");

    await admin.auth.setAssetPermission.mutate({ accountId: employeeId, assetId: ids["IND-1"], allowed: true });
    expect(await visibleCodes(employee)).toEqual(["IND-1"]);
    expect(await directLinkResults(employee)).toEqual({ "IND-1": true, "DEP-1": false, "DEP-2": false, "LOC-1": false, "NONE-1": false, "NULL-1": false });

    await grantScope(admin, "department", "IT");
    // "it" is the same department as "IT", matching how the register's filters treat it.
    expect(await visibleCodes(employee)).toEqual(["DEP-1", "DEP-2", "IND-1"]);
    expect(await directLinkResults(employee)).toEqual({ "IND-1": true, "DEP-1": true, "DEP-2": true, "LOC-1": false, "NONE-1": false, "NULL-1": false });

    await grantScope(admin, "location", "Chennai Plant");
    expect(await visibleCodes(employee)).toEqual(["DEP-1", "DEP-2", "IND-1", "LOC-1"]);
    expect(await directLinkResults(employee)).toEqual({ "IND-1": true, "DEP-1": true, "DEP-2": true, "LOC-1": true, "NONE-1": false, "NULL-1": false });

    // Totals, paging and search are computed over visible assets only.
    const page = await employee.asset.accessible.query({ page: 2, pageSize: 3 });
    expect(page).toMatchObject({ total: 4, page: 2 });
    expect(page.rows.map(row => row.assetId)).toEqual(["LOC-1"]);
    expect((await employee.asset.accessible.query({ search: "printer" })).total).toBe(0);
    expect((await employee.asset.accessible.query({ search: "laptop" })).rows.map(row => row.assetId).sort()).toEqual(["DEP-1", "IND-1"]);

    // Grants belong to one employee only.
    const other = await signIn("EMP002");
    expect(await visibleCodes(other)).toEqual([]);
    expect(await canOpen(other, "DEP-1")).toBe(false);

    const scopes = await admin.auth.scopeGrants.query({ accountId: employeeId });
    expect(scopes.map(row => [row.scopeType, row.scopeValue, row.grantedBy])).toEqual([["department", "IT", adminId], ["location", "Chennai Plant", adminId]]);
  });

  it("applies the same rule to QR links and asset media, and refuses direct links to ungranted assets", async () => {
    const admin = await signIn("ADMIN001");
    await grantScope(admin, "department", "IT");
    await grantScope(admin, "location", "Chennai Plant");
    const employee = await signIn("EMP001");
    expect((await employee.asset.publicByToken.query({ token: token("DEP-1") }))?.asset.assetId).toBe("DEP-1");
    expect((await employee.asset.publicByToken.query({ token: token("LOC-1") }))?.asset.assetId).toBe("LOC-1");
    for (const code of ["NONE-1", "NULL-1", "IND-1"] as const) await expect(employee.asset.publicByToken.query({ token: token(code) })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    expect(await employee.asset.media.list.query({ assetId: ids["DEP-1"] })).toMatchObject({ canManage: false });
    await expect(employee.asset.media.list.query({ assetId: ids["NONE-1"] })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    // A missing asset id is refused the same way, without revealing whether it exists.
    await expect(employee.asset.byId.query({ id: 999_999 })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

    // Scope-granted detail is the same read-only view as an individual grant: no private history.
    const detail = await employee.asset.byId.query({ id: ids["DEP-1"] });
    expect(detail).toMatchObject({ events: [], transactions: [], assignments: [], maintenance: [], audits: [], documents: [] });

    const denials = await db.select().from(securityAuditLogs).where(and(eq(securityAuditLogs.action, "asset_access"), eq(securityAuditLogs.outcome, "denied"), eq(securityAuditLogs.accountId, employeeId)));
    expect(denials.map(row => row.assetId)).toEqual(expect.arrayContaining([ids["NONE-1"], ids["NULL-1"], ids["IND-1"]]));
  });

  it("revokes department, location and individual access immediately for an existing session", async () => {
    const admin = await signIn("ADMIN001");
    await admin.auth.setAssetPermission.mutate({ accountId: employeeId, assetId: ids["IND-1"], allowed: true });
    await grantScope(admin, "department", "IT");
    await grantScope(admin, "location", "Chennai Plant");
    const employee = await signIn("EMP001");
    expect(await visibleCodes(employee)).toEqual(["DEP-1", "DEP-2", "IND-1", "LOC-1"]);

    await grantScope(admin, "department", "IT", false);
    expect(await visibleCodes(employee)).toEqual(["IND-1", "LOC-1"]);
    expect(await canOpen(employee, "DEP-1")).toBe(false);
    await expect(employee.asset.publicByToken.query({ token: token("DEP-2") })).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

    await grantScope(admin, "location", "Chennai Plant", false);
    expect(await visibleCodes(employee)).toEqual(["IND-1"]);
    expect(await canOpen(employee, "LOC-1")).toBe(false);

    await admin.auth.setAssetPermission.mutate({ accountId: employeeId, assetId: ids["IND-1"], allowed: false });
    expect(await visibleCodes(employee)).toEqual([]);
    expect(await canOpen(employee, "IND-1")).toBe(false);
    expect(await admin.auth.scopeGrants.query({ accountId: employeeId })).toEqual([]);

    const changes = await db.select().from(securityAuditLogs).where(eq(securityAuditLogs.action, "asset_scope_permission_changed"));
    expect(changes.map(row => JSON.parse(row.details!))).toEqual([
      { targetAccountId: employeeId, scopeType: "department", value: "IT", allowed: true },
      { targetAccountId: employeeId, scopeType: "location", value: "Chennai Plant", allowed: true },
      { targetAccountId: employeeId, scopeType: "department", value: "IT", allowed: false },
      { targetAccountId: employeeId, scopeType: "location", value: "Chennai Plant", allowed: false },
    ]);
  });

  it("follows the asset: moving it out of a granted location removes access, moving it in adds access", async () => {
    const admin = await signIn("ADMIN001");
    await grantScope(admin, "location", "Chennai Plant");
    const employee = await signIn("EMP001");
    expect(await canOpen(employee, "LOC-1")).toBe(true);
    await db.update(assets).set({ locationName: "Pune Office" }).where(eq(assets.id, ids["LOC-1"]));
    expect(await canOpen(employee, "LOC-1")).toBe(false);
    await db.update(assets).set({ locationName: "Chennai Plant" }).where(eq(assets.id, ids["NONE-1"]));
    expect(await visibleCodes(employee)).toEqual(["NONE-1"]);
  });

  it("keeps edit, checkout, reports and administration restricted for scope-granted employees", async () => {
    const admin = await signIn("ADMIN001");
    await grantScope(admin, "department", "IT");
    await grantScope(admin, "location", "Chennai Plant");
    const employee = await signIn("EMP001");
    const forbidden = { data: { code: "FORBIDDEN" } };
    for (const route of ["list", "dashboard", "catalog", "registerFilters", "exportCsv", "movementReport", "qrSheet"]) await expect((employee.asset as any)[route].query({})).rejects.toMatchObject(forbidden);
    for (const route of ["update", "checkout", "checkin", "transfer", "reportDamage", "setLifecycle", "bulkUpdate", "addDocument"]) await expect((employee.asset as any)[route].mutate({ id: ids["DEP-1"] })).rejects.toMatchObject(forbidden);
    await expect(employee.asset.media.addPhoto.mutate({ assetId: ids["DEP-1"] } as any)).rejects.toMatchObject(forbidden);
    await expect(employee.auth.scopeGrants.query({ accountId: employeeId })).rejects.toMatchObject(forbidden);
    await expect(employee.auth.setScopeGrant.mutate({ accountId: employeeId, scopeType: "location", value: "Store Room", allowed: true })).rejects.toMatchObject(forbidden);
    await expect(employee.auth.setAssetPermission.mutate({ accountId: employeeId, assetId: ids["NONE-1"], allowed: true })).rejects.toMatchObject(forbidden);
    expect(await canOpen(employee, "NONE-1")).toBe(false);
    expect(await admin.auth.scopeGrants.query({ accountId: employeeId })).toHaveLength(2);
  });

  it("validates grants and leaves existing individual grants untouched", async () => {
    const admin = await signIn("ADMIN001");
    // An individual grant that predates department/location access.
    await db.insert(employeeAssetPermissions).values({ accountId: employeeId, assetId: ids["IND-1"], grantedBy: adminId });
    const before = await db.select().from(employeeAssetPermissions);
    const bad = { data: { code: "BAD_REQUEST" } };
    await expect(grantScope(admin, "department", "Not A Department")).rejects.toMatchObject(bad);
    await expect(grantScope(admin, "location", "Nowhere")).rejects.toMatchObject(bad);
    await expect(grantScope(admin, "department", "IT", true, adminId)).rejects.toMatchObject(bad);
    await expect(grantScope(admin, "department", "IT", true, 999_999)).rejects.toMatchObject(bad);
    await grantScope(admin, "department", "IT");
    await grantScope(admin, "department", "IT"); // Granting twice is harmless.
    await grantScope(admin, "department", "Retired Department", false); // Revoking an unknown value is a no-op.
    expect(await admin.auth.scopeGrants.query({ accountId: employeeId })).toHaveLength(1);
    expect(await db.select().from(employeeAssetPermissions)).toEqual(before);
    expect(await admin.auth.permissions.query({ accountId: employeeId })).toEqual(before);
    const employee = await signIn("EMP001");
    expect(await visibleCodes(employee)).toEqual(["DEP-1", "DEP-2", "IND-1"]);
  });
});
