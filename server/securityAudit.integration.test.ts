import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTRPCProxyClient, httpLink } from "@trpc/client";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import superjson from "superjson";
import { eq } from "drizzle-orm";
import { appRouter, type AppRouter } from "./routers";
import { createContext } from "./_core/context";
import { requestSecurity } from "./_core/requestSecurity";
import {
  appSettings,
  assetDocuments,
  assetEvents,
  assets,
  auditLogs,
  authAccounts,
  authRateLimits,
  authSessions,
  employeeAssetPermissions,
  employees,
  qrCodes,
  securityAuditLogs,
} from "../drizzle/schema";
import { requireDb } from "./_core/localAuth";
import { hashPassword } from "./_core/passwords";

const enabled = Boolean(process.env.AUDIT_TEST_DATABASE_URL);
const password = "Original secure password 123!";
const photo = {
  name: "proof.png",
  dataUrl:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
};
// "%PDF-1.4 secret document body" — the body must never reach the audit log.
const pdfBase64 = Buffer.from("%PDF-1.4 TOP-SECRET-DOCUMENT-BODY").toString(
  "base64"
);

describe.skipIf(!enabled)(
  "Security Audit Report (real Express/tRPC/MySQL)",
  () => {
    let db: Awaited<ReturnType<typeof requireDb>>;
    let server: Server;
    let endpoint: string;
    let passwordHash: string;
    let employeeAccountId: number;
    let assetDbId: number;
    const qrToken = "QR-AUDIT-TEST-TOKEN-0001";

    function browser() {
      let cookie = "";
      const client = createTRPCProxyClient<AppRouter>({
        links: [
          httpLink({
            url: endpoint,
            transformer: superjson,
            fetch: async (url, init) => {
              const headers = new Headers(init?.headers);
              headers.set("origin", "http://localhost:3000");
              if (cookie) headers.set("cookie", cookie);
              const response = await fetch(url, { ...init, headers });
              const value = response.headers.get("set-cookie");
              if (value) cookie = value.split(";")[0];
              return response;
            },
          }),
        ],
      });
      return {
        client,
        get cookie() {
          return cookie;
        },
      };
    }
    async function signIn(id: string) {
      const session = browser();
      await session.client.auth.login.mutate({ employeeId: id, password });
      return session;
    }
    const rows = () =>
      db.select().from(securityAuditLogs).orderBy(securityAuditLogs.id);
    const lastRow = async (action: string) =>
      (await rows()).filter(row => row.action === action).at(-1);
    const changesOf = (row: { changes: string | null } | undefined) =>
      row?.changes
        ? (JSON.parse(row.changes) as {
            field: string;
            before: string | null;
            after: string | null;
          }[])
        : [];

    beforeAll(async () => {
      const url = new URL(process.env.AUDIT_TEST_DATABASE_URL!);
      if (
        !/^\/asset_tracker_audit_test_\d+$/.test(url.pathname) ||
        process.env.DATABASE_URL !== url.toString()
      )
        throw new Error("Use the disposable integration runner.");
      db = await requireDb();
      passwordHash = await hashPassword(password);
      const app = express();
      app.use(express.json({ limit: "5mb" }));
      app.use("/api", requestSecurity);
      app.use(
        "/api/trpc",
        createExpressMiddleware({ router: appRouter, createContext })
      );
      server = createServer(app);
      await new Promise<void>(resolve =>
        server.listen(0, "127.0.0.1", resolve)
      );
      endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
    }, 30_000);

    beforeEach(async () => {
      for (const table of [
        authSessions,
        employeeAssetPermissions,
        securityAuditLogs,
        authRateLimits,
        assetEvents,
        auditLogs,
        assetDocuments,
        qrCodes,
        appSettings,
        assets,
        authAccounts,
        employees,
      ])
        await db.delete(table);
      const employeeRecordId = Number(
        (
          await db
            .insert(employees)
            .values({ employeeId: "EMP001", name: "First Employee" })
        )[0].insertId
      );
      await db
        .insert(authAccounts)
        .values({
          loginId: "ADMIN001",
          name: "Admin One",
          role: "admin",
          passwordHash,
          mustChangePassword: 0,
        });
      employeeAccountId = Number(
        (
          await db
            .insert(authAccounts)
            .values({
              loginId: "EMP001",
              name: "First Employee",
              role: "employee",
              employeeRecordId,
              passwordHash,
              mustChangePassword: 0,
            })
        )[0].insertId
      );
      assetDbId = Number(
        (
          await db
            .insert(assets)
            .values({
              assetId: "AST-001",
              name: "Office laptop",
              locationName: "Hyderabad HO",
              status: "available",
              condition: "good",
            })
        )[0].insertId
      );
      await db
        .insert(qrCodes)
        .values({
          assetId: assetDbId,
          token: qrToken,
          publicUrl: `http://localhost:3000/asset/${qrToken}`,
          qrDataUrl: "data:image/png;base64,AAAA",
        });
    });

    afterAll(async () => {
      if (server)
        await new Promise<void>((resolve, reject) =>
          server.close(error => (error ? reject(error) : resolve()))
        );
    });

    it("records sign-ins, failed sign-ins and sign-outs with user, time and outcome, and no password", async () => {
      const before = Date.now() - 1000;
      const failed = browser();
      await expect(
        failed.client.auth.login.mutate({
          employeeId: "EMP001",
          password: "wrong password",
        })
      ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
      await expect(
        failed.client.auth.login.mutate({ employeeId: "NOBODY", password })
      ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
      const admin = await signIn("ADMIN001");
      await admin.client.auth.logout.mutate();

      const all = await rows();
      const logins = all.filter(row => row.action === "login");
      expect(logins.map(row => [row.actor, row.outcome])).toEqual([
        ["EMP001", "denied"],
        ["NOBODY", "denied"],
        ["ADMIN001", "success"],
      ]);
      expect(logins[2]).toMatchObject({
        targetType: "account",
        targetLabel: "ADMIN001 · Admin One",
      });
      expect(all.find(row => row.action === "logout")).toMatchObject({
        actor: "ADMIN001",
        outcome: "success",
      });
      for (const row of all)
        expect(row.occurredAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      // Exactly one row per attempt (the middleware does not add a second one).
      expect(all).toHaveLength(4);
      expect(JSON.stringify(all)).not.toContain("wrong password");
      expect(JSON.stringify(all)).not.toContain(password);
    });

    it("records asset edits with only the changed fields, before and after", async () => {
      const admin = await signIn("ADMIN001");
      await admin.client.asset.update.mutate({
        id: assetDbId,
        changes: { locationName: "Pune Office", notes: "Moved for project" },
      });
      const row = await lastRow("asset_updated");
      expect(row).toMatchObject({
        actor: "ADMIN001",
        outcome: "success",
        targetType: "asset",
        targetId: String(assetDbId),
        targetLabel: "AST-001 · Office laptop",
        assetId: assetDbId,
      });
      expect(changesOf(row)).toEqual([
        {
          field: "Location Name",
          before: "Hyderabad HO",
          after: "Pune Office",
        },
        { field: "Notes", before: null, after: "Moved for project" },
      ]);

      const created = await admin.client.asset.create.mutate({
        assetId: "AST-NEW",
        name: "New monitor",
      });
      const createdRow = await lastRow("asset_created");
      expect(createdRow).toMatchObject({
        outcome: "success",
        targetId: String(created.id),
        targetLabel: "AST-NEW · New monitor",
      });
      expect(changesOf(createdRow)).toEqual(
        expect.arrayContaining([
          { field: "Asset ID", before: null, after: "AST-NEW" },
        ])
      );

      await admin.client.asset.bulkUpdate.mutate({
        ids: [assetDbId, created.id],
        status: "under_maintenance",
        confirm: true,
      });
      const bulk = await lastRow("assets_bulk_updated");
      expect(changesOf(bulk)).toEqual(
        expect.arrayContaining([
          {
            field: "AST-001 · Status",
            before: "available",
            after: "under_maintenance",
          },
          {
            field: "AST-NEW · Status",
            before: "available",
            after: "under_maintenance",
          },
        ])
      );
    });

    it("records assignments and physical verifications against the asset", async () => {
      const admin = await signIn("ADMIN001");
      await admin.client.asset.checkout.mutate({
        id: assetDbId,
        employeeName: "Ravi Kumar",
        employeeCode: "EMP-77",
        purpose: "Field work",
      });
      expect(changesOf(await lastRow("asset_checked_out"))).toEqual(
        expect.arrayContaining([
          { field: "Status", before: "available", after: "checked_out" },
          {
            field: "Assigned Employee Name",
            before: null,
            after: "Ravi Kumar",
          },
        ])
      );
      await admin.client.asset.checkin.mutate({
        id: assetDbId,
        condition: "good",
      });
      expect(changesOf(await lastRow("asset_checked_in"))).toEqual(
        expect.arrayContaining([
          {
            field: "Assigned Employee Name",
            before: "Ravi Kumar",
            after: null,
          },
        ])
      );

      await admin.client.asset.verification.submit.mutate({
        token: qrToken,
        employeeName: "Auditor",
        employeeCode: "EMP-9",
        date: "2026-11-16",
        time: "09:45",
        location: "Hyderabad HO",
        condition: "good",
        photos: [photo],
      });
      const verification = await lastRow("physical_verification_submitted");
      expect(verification).toMatchObject({
        outcome: "success",
        targetType: "asset",
        assetId: assetDbId,
        targetLabel: "AST-001 · Office laptop",
      });
      // The QR token and photo content are not stored.
      expect(JSON.stringify(verification)).not.toContain(qrToken);
      expect(JSON.stringify(verification)).not.toContain("iVBORw0KGgo");
    });

    it("records photo and document uploads without their contents", async () => {
      const admin = await signIn("ADMIN001");
      await admin.client.asset.media.addPhoto.mutate({
        assetId: assetDbId,
        photo,
      });
      await admin.client.asset.media.uploadDocument.mutate({
        assetId: assetDbId,
        fileName: "invoice.pdf",
        category: "invoice",
        dataBase64: pdfBase64,
      });
      const photoRow = await lastRow("photo_uploaded");
      const documentRow = await lastRow("document_uploaded");
      expect(photoRow).toMatchObject({
        outcome: "success",
        targetType: "photo",
        targetLabel: "proof.png on AST-001 · Office laptop",
        assetId: assetDbId,
      });
      expect(documentRow).toMatchObject({
        outcome: "success",
        targetType: "document",
        targetLabel: "invoice.pdf on AST-001 · Office laptop",
      });
      expect(JSON.parse(documentRow!.details!)).toMatchObject({
        category: "invoice",
        sizeBytes: expect.any(Number),
      });
      const stored = JSON.stringify(await rows());
      expect(stored).not.toContain(pdfBase64);
      expect(stored).not.toContain("iVBORw0KGgo");
    });

    it("records user and permission changes with before/after, never the temporary password", async () => {
      const admin = await signIn("ADMIN001");
      const registered = await admin.client.auth.registerEmployee.mutate({
        employeeId: "EMP002",
        name: "Second Employee",
      });
      await admin.client.auth.setAssetPermission.mutate({
        accountId: employeeAccountId,
        assetId: assetDbId,
        allowed: true,
      });
      await admin.client.auth.setActive.mutate({
        accountId: employeeAccountId,
        active: false,
      });
      const reset = await admin.client.auth.resetPassword.mutate({
        accountId: registered.accountId,
      });

      expect(await lastRow("employee_registered")).toMatchObject({
        actor: "ADMIN001",
        targetLabel: "EMP002 · Second Employee",
      });
      expect(changesOf(await lastRow("asset_permission_changed"))).toEqual([
        {
          field: "Access to asset AST-001",
          before: "Not granted",
          after: "Granted",
        },
      ]);
      expect(changesOf(await lastRow("account_status_changed"))).toEqual([
        { field: "Active", before: "Yes", after: "No" },
      ]);
      expect(await lastRow("password_reset")).toMatchObject({
        targetLabel: "EMP002 · Second Employee",
      });
      const stored = JSON.stringify(await rows());
      expect(stored).not.toContain(registered.temporaryPassword);
      expect(stored).not.toContain(reset.temporaryPassword);
      expect(stored).not.toContain("$argon2");
    });

    it("records report exports and failed or denied actions", async () => {
      const admin = await signIn("ADMIN001");
      await admin.client.asset.exportCsv.query({ status: "available" });
      await admin.client.securityAudit.recordExport.mutate({
        report: "warranty_report_xlsx",
        rowCount: 3,
      });
      await admin.client.securityAudit.exportRows.query({ outcome: "success" });
      const exports = (await rows())
        .filter(row => row.action === "report_exported")
        .map(row => JSON.parse(row.details!));
      expect(exports).toEqual([
        expect.objectContaining({
          report: "Asset export (CSV)",
          rowCount: 1,
          filters: { status: "available" },
        }),
        expect.objectContaining({
          report: "Warranty report (Excel)",
          rowCount: 3,
        }),
        expect.objectContaining({
          report: "Security audit report (Excel)",
          filters: { outcome: "success" },
        }),
      ]);

      await expect(
        admin.client.asset.update.mutate({
          id: 999999,
          changes: { name: "Ghost" },
        })
      ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });
      expect(await lastRow("asset_updated")).toMatchObject({
        outcome: "failed",
        actor: "ADMIN001",
      });
      expect(
        JSON.parse((await lastRow("asset_updated"))!.details!)
      ).toMatchObject({ error: "Asset record not found." });

      const employee = await signIn("EMP001");
      await expect(
        employee.client.asset.update.mutate({
          id: assetDbId,
          changes: { name: "Hijacked" },
        })
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      expect(await lastRow("asset_updated")).toMatchObject({
        outcome: "denied",
        actor: "EMP001",
      });
      await expect(
        employee.client.securityAudit.list.query({})
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      expect(await lastRow("access_denied")).toMatchObject({
        outcome: "denied",
        actor: "EMP001",
      });
      expect(JSON.parse((await lastRow("access_denied"))!.details!)).toEqual({
        procedure: "securityAudit.list",
        error: expect.any(String),
      });
      // The denied edit changed nothing.
      expect(
        (await db.select().from(assets).where(eq(assets.id, assetDbId)))[0].name
      ).toBe("Office laptop");
    });

    it("is admin-only on the server and filters by user, date range, action and outcome", async () => {
      const anonymous = browser();
      await expect(
        anonymous.client.securityAudit.list.query({})
      ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
      await expect(
        anonymous.client.securityAudit.exportRows.query({})
      ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
      const employee = await signIn("EMP001");
      await expect(
        employee.client.securityAudit.exportRows.query({})
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      await expect(
        employee.client.securityAudit.filterOptions.query()
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
      await expect(
        employee.client.securityAudit.recordExport.mutate({
          report: "asset_register_csv",
          rowCount: 1,
        })
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });

      const admin = await signIn("ADMIN001");
      await admin.client.asset.update.mutate({
        id: assetDbId,
        changes: { notes: "x" },
      });
      // An old entry, to check the date range.
      await db
        .insert(securityAuditLogs)
        .values({
          actor: "ADMIN001",
          action: "asset_updated",
          outcome: "success",
          occurredAt: new Date("2025-01-15T10:00:00Z"),
        });

      const byUser = await admin.client.securityAudit.list.query({
        user: "emp001",
      });
      expect(byUser.rows.length).toBeGreaterThan(0);
      expect(byUser.rows.every(row => row.userId === "EMP001")).toBe(true);
      const byAction = await admin.client.securityAudit.list.query({
        action: "asset_updated",
      });
      expect(byAction.total).toBe(2);
      expect(byAction.rows[0]).toMatchObject({
        userId: "ADMIN001",
        userName: "Admin One",
        targetLabel: "AST-001 · Office laptop",
        changes: [{ field: "Notes", before: null, after: "x" }],
      });
      const byDate = await admin.client.securityAudit.list.query({
        action: "asset_updated",
        from: new Date("2025-01-01T00:00:00Z"),
        to: new Date("2025-01-31T23:59:59Z"),
      });
      expect(byDate.rows.map(row => row.occurredAt.toISOString())).toEqual([
        "2025-01-15T10:00:00.000Z",
      ]);
      const denied = await admin.client.securityAudit.list.query({
        outcome: "denied",
      });
      expect(denied.rows.length).toBeGreaterThan(0);
      expect(denied.rows.every(row => row.outcome === "denied")).toBe(true);
      const paged = await admin.client.securityAudit.list.query({
        pageSize: 25,
        page: 1,
      });
      expect(paged.total).toBe((await rows()).length);
      const options = await admin.client.securityAudit.filterOptions.query();
      expect(options.users.map(user => user.loginId)).toEqual(
        expect.arrayContaining(["ADMIN001", "EMP001"])
      );
      expect(options.actions).toEqual(
        expect.arrayContaining(["login", "asset_updated", "access_denied"])
      );
    });

    it("keeps audit entries read-only in the app", async () => {
      const procedures = Object.keys(
        (
          appRouter as unknown as {
            _def: { procedures: Record<string, unknown> };
          }
        )._def.procedures
      ).filter(path => path.startsWith("securityAudit."));
      expect(procedures.sort()).toEqual([
        "securityAudit.exportRows",
        "securityAudit.filterOptions",
        "securityAudit.list",
        "securityAudit.recordExport",
      ]);
      const admin = await signIn("ADMIN001");
      const before = await rows();
      await admin.client.securityAudit.recordExport.mutate({
        report: "asset_register_csv",
        rowCount: 2,
      });
      const after = await rows();
      // Existing entries are untouched; recording an export only appends one.
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after).toHaveLength(before.length + 1);
    });
  }
);
