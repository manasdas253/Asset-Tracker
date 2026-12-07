import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import {
  appSettings,
  assetEvents,
  assets,
  authAccounts,
  qrCodes,
  securityAuditLogs,
} from "../drizzle/schema";
import type { AuditChange, AuditOutcome } from "../shared/securityAudit";
import { EXPORTABLE_REPORTS } from "../shared/securityAudit";
import { auditStorage, markAuditWritten } from "./_core/auditContext";
import type { SessionUser } from "./_core/localAuth";
import { getDb } from "./db";

/**
 * Security Audit Report recorder.
 *
 * A tRPC middleware (see _core/trpc.ts) calls {@link auditCall} around every procedure. It writes one
 * security_audit_logs row per mutation (success, denied or failed), per report export, and per
 * attempt to reach an admin-only procedure without permission. For changes to assets, accounts and
 * settings it snapshots the record before and after and stores only the fields that changed.
 *
 * Never stored: passwords and password hashes, session/QR/API tokens, file or photo contents,
 * CSV bodies. Text values are truncated.
 */

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type Target = {
  type: string;
  id?: string | number | null;
  label?: string | null;
  assetId?: number | null;
};
type Snapshot = {
  kind: "asset" | "account" | "setting";
  ids: (number | string)[];
};
type CallInfo = { input: Record<string, any>; result?: any; db: Db };
type Policy = {
  action: string | ((input: Record<string, any>) => string);
  /** Report download: logged even though it is a query. */
  report?: string | ((input: Record<string, any>) => string);
  /** Only log the first page of a paged export. */
  firstPageOnly?: (input: Record<string, any>) => boolean;
  /** The handler writes its own audit rows; the middleware only fills gaps (e.g. validation failures). */
  selfAudited?: boolean;
  /** Not security relevant; never logged. */
  skip?: boolean;
  snapshot?: (info: CallInfo) => Promise<Snapshot | null> | Snapshot | null;
  target?: (info: CallInfo) => Promise<Target | null> | Target | null;
  details?: (info: CallInfo) => Record<string, unknown>;
};

// ---------------------------------------------------------------- redaction & diffs

const SENSITIVE_KEY =
  /pass(word)?|pwd|secret|token|hash|cookie|session|otp|credential|apikey|api_key|base64|dataurl|signature|private/i;
const MAX_TEXT = 200;
const IGNORED_FIELDS = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "lastActivityAt",
  "passwordVersion",
  "lastSignedIn",
]);

export function isSensitiveKey(key: string) {
  return SENSITIVE_KEY.test(key);
}

const truncate = (text: string) =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

/** Copy of a value that is safe to keep in the audit log. */
export function redact(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === "number" || typeof value === "boolean")
    return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string")
    return value.startsWith("data:")
      ? "[file content omitted]"
      : truncate(value);
  if (depth > 3) return "[…]";
  if (Array.isArray(value)) {
    const items = value.slice(0, 20).map(item => redact(item, depth + 1));
    return value.length > 20
      ? [...items, `[+${value.length - 20} more]`]
      : items;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>
    )) {
      if (item === undefined) continue;
      if (key === "csv" && typeof item === "string")
        out[key] =
          `[CSV content omitted, ${item.split(/\r?\n/).filter(Boolean).length} lines]`;
      else if (key === "photos" && Array.isArray(item))
        out[key] = `[${item.length} photo(s), content omitted]`;
      else if (key === "photo" || key === "referencePhoto")
        out[key] =
          item && typeof item === "object"
            ? `[photo ${String((item as { name?: unknown }).name ?? "")}, content omitted]`
            : item;
      else if (key === "fileUrl" && typeof item === "string")
        out[key] = item.startsWith("data:")
          ? "[file content omitted]"
          : truncate(item);
      else if (isSensitiveKey(key)) out[key] = "[redacted]";
      else out[key] = redact(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

export const fieldLabel = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, letter => letter.toUpperCase())
    .replace(/\bId\b/g, "ID");

function display(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.toISOString().replace(".000Z", "Z");
  if (typeof value === "object") return truncate(JSON.stringify(value));
  return truncate(String(value));
}

/** Fields that differ between two versions of a record. Sensitive fields show only that they changed. */
export function diffRecords(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  prefix = ""
): AuditChange[] {
  if (!before && !after) return [];
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  const changes: AuditChange[] = [];
  for (const key of Array.from(keys)) {
    if (IGNORED_FIELDS.has(key)) continue;
    const previous = display(before?.[key]);
    const next = display(after?.[key]);
    if (previous === next) continue;
    const field = `${prefix}${fieldLabel(key === "passwordHash" ? "password" : key)}`;
    if (isSensitiveKey(key))
      changes.push({
        field,
        before: previous == null ? null : "[hidden]",
        after: next == null ? null : "[changed]",
      });
    else changes.push({ field, before: previous, after: next });
  }
  return changes;
}

// ---------------------------------------------------------------- record lookups

async function assetIdByToken(db: Db, token: unknown) {
  if (typeof token !== "string") return null;
  const [row] = await db
    .select({ assetId: qrCodes.assetId })
    .from(qrCodes)
    .where(eq(qrCodes.token, token))
    .limit(1);
  return row?.assetId ?? null;
}
async function assetIdByEvent(db: Db, eventId: unknown) {
  if (typeof eventId !== "number") return null;
  const [row] = await db
    .select({ assetId: assetEvents.assetId })
    .from(assetEvents)
    .where(eq(assetEvents.id, eventId))
    .limit(1);
  return row?.assetId ?? null;
}
async function loadRecords(db: Db, snapshot: Snapshot) {
  const map = new Map<string, Record<string, unknown>>();
  if (!snapshot.ids.length) return map;
  if (snapshot.kind === "asset")
    for (const row of await db
      .select()
      .from(assets)
      .where(inArray(assets.id, snapshot.ids.map(Number))))
      map.set(String(row.id), row);
  if (snapshot.kind === "account")
    for (const row of await db
      .select()
      .from(authAccounts)
      .where(inArray(authAccounts.id, snapshot.ids.map(Number))))
      map.set(String(row.id), row);
  if (snapshot.kind === "setting")
    for (const row of await db
      .select()
      .from(appSettings)
      .where(inArray(appSettings.key, snapshot.ids.map(String)))) {
      // A setting whose name looks secret is shown only as changed.
      map.set(
        row.key,
        isSensitiveKey(row.key)
          ? { secretValue: row.value, description: row.description }
          : { value: row.value, description: row.description }
      );
    }
  return map;
}
async function assetTarget(
  db: Db,
  assetId: number | null | undefined
): Promise<Target | null> {
  if (!assetId) return null;
  const [row] = await db
    .select({ assetId: assets.assetId, name: assets.name })
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1);
  return {
    type: "asset",
    id: assetId,
    label: row ? `${row.assetId} · ${row.name}` : `Asset #${assetId}`,
    assetId,
  };
}

const assetSnapshot = (id: unknown): Snapshot | null =>
  typeof id === "number" ? { kind: "asset", ids: [id] } : null;
const byInputId: Pick<Policy, "snapshot" | "target"> = {
  snapshot: ({ input }) => assetSnapshot(input.id),
  target: ({ db, input }) => assetTarget(db, input.id),
};
const byInputAssetId: Pick<Policy, "snapshot" | "target"> = {
  snapshot: ({ input }) => assetSnapshot(input.assetId),
  target: ({ db, input }) => assetTarget(db, input.assetId),
};
const byToken: Pick<Policy, "snapshot" | "target"> = {
  snapshot: async ({ db, input }) =>
    assetSnapshot(await assetIdByToken(db, input.token)),
  target: async ({ db, input }) =>
    assetTarget(db, await assetIdByToken(db, input.token)),
};
const byVerificationEvent = (
  key: string
): Pick<Policy, "snapshot" | "target"> => ({
  snapshot: async ({ db, input }) =>
    assetSnapshot(await assetIdByEvent(db, input[key])),
  target: async ({ db, input }) => {
    const target = await assetTarget(db, await assetIdByEvent(db, input[key]));
    return target
      ? { ...target, label: `${target.label} (verification #${input[key]})` }
      : { type: "verification", id: input[key] };
  },
});
async function fileTarget(
  { db, input, result }: CallInfo,
  type: string,
  name: string
): Promise<Target> {
  const asset = await assetTarget(db, input.assetId);
  return {
    type,
    id: result?.id ?? null,
    label: `${name} on ${asset?.label ?? `asset #${input.assetId}`}`,
    assetId: asset?.assetId ?? null,
  };
}
const countsOf = ({ result }: CallInfo) =>
  result && typeof result === "object"
    ? {
        totalRows: result.totalRows,
        successfulRows: result.successfulRows,
        failedRows: result.failedRows,
      }
    : {};

// ---------------------------------------------------------------- what is recorded, per procedure

export const AUDIT_POLICIES: Record<string, Policy> = {
  // Sign-in, sign-out, passwords, accounts and permissions log themselves (inside their transactions).
  "auth.login": { action: "login", selfAudited: true },
  "auth.logout": { action: "logout", selfAudited: true },
  "auth.changePassword": { action: "password_change", selfAudited: true },
  "auth.registerEmployee": { action: "employee_registered", selfAudited: true },
  "auth.resetPassword": { action: "password_reset", selfAudited: true },
  "auth.setActive": { action: "account_status_changed", selfAudited: true },
  "auth.setAssetPermission": {
    action: "asset_permission_changed",
    selfAudited: true,
  },

  "asset.create": {
    action: "asset_created",
    target: ({ db, result }) => assetTarget(db, result?.id),
    snapshot: ({ result }) => assetSnapshot(result?.id),
  },
  "asset.bulkCreate": {
    action: "assets_bulk_created",
    target: ({ input }) => ({ type: "file", label: input.fileName }),
    details: countsOf,
  },
  "asset.importCsv": {
    action: "assets_imported",
    target: ({ input }) => ({ type: "file", label: input.fileName }),
    details: info => ({ ...countsOf(info), importJobId: info.result?.jobId }),
  },
  "asset.update": { action: "asset_updated", ...byInputId },
  "asset.bulkUpdate": {
    action: "assets_bulk_updated",
    snapshot: ({ input }) =>
      Array.isArray(input.ids) ? { kind: "asset", ids: input.ids } : null,
    target: ({ input }) => ({
      type: "asset",
      id:
        Array.isArray(input.ids) && input.ids.length === 1
          ? input.ids[0]
          : "multiple",
      label: `${Array.isArray(input.ids) ? input.ids.length : 0} asset(s)`,
    }),
  },
  "asset.checkout": { action: "asset_checked_out", ...byInputId },
  "asset.publicCheckout": { action: "asset_checked_out", ...byToken },
  "asset.checkin": { action: "asset_checked_in", ...byInputId },
  "asset.transfer": { action: "asset_transferred", ...byInputId },
  "asset.setLifecycle": { action: "asset_lifecycle_changed", ...byInputId },
  "asset.reportDamage": { action: "damage_reported", ...byInputId },
  "asset.publicReportDamage": { action: "damage_reported", ...byToken },
  "asset.createMaintenance": {
    action: "maintenance_scheduled",
    ...byInputAssetId,
  },
  "asset.addDocument": { action: "document_link_added", ...byInputAssetId },
  "asset.saveCatalogItem": {
    action: "catalog_item_added",
    target: ({ input }) => ({ type: input.kind, label: input.name }),
  },
  "asset.saveSetting": {
    action: "setting_changed",
    snapshot: ({ input }) =>
      typeof input.key === "string"
        ? { kind: "setting", ids: [input.key] }
        : null,
    target: ({ input }) => ({
      type: "setting",
      id: input.key,
      label: input.key,
    }),
  },
  "asset.seedDemo": {
    action: "demo_data_seeded",
    details: ({ result }) => ({ created: result?.created }),
  },
  "asset.markNotificationRead": { action: "notification_read", skip: true },
  "asset.bulkValidate": { action: "bulk_validate", skip: true },

  "asset.verification.submit": {
    action: "physical_verification_submitted",
    ...byToken,
  },
  "asset.verification.review": {
    action: "physical_verification_reviewed",
    ...byVerificationEvent("id"),
  },
  "asset.verification.startCycle": {
    action: "verification_cycle_started",
    target: ({ input, result }) => ({
      type: "verification_cycle",
      id: result?.id,
      label: input.name,
    }),
  },
  "asset.verification.action": {
    action: input =>
      input.action === "damage" ? "damage_reported" : "asset_checked_out",
    ...byToken,
  },

  "asset.media.addPhoto": {
    action: "photo_uploaded",
    target: info =>
      fileTarget(info, "photo", info.input.photo?.name ?? "Photo"),
  },
  "asset.media.uploadDocument": {
    action: "document_uploaded",
    target: info => fileTarget(info, "document", info.input.fileName),
    details: ({ input }) => ({
      category: input.category,
      sizeBytes:
        typeof input.dataBase64 === "string"
          ? Math.floor((input.dataBase64.length * 3) / 4)
          : undefined,
    }),
  },
  "asset.media.setReference": {
    action: "reference_photo_set",
    ...byInputAssetId,
  },
  "asset.media.useVerificationPhotoAsReference": {
    action: "reference_photo_set",
    ...byVerificationEvent("verificationId"),
  },
  "asset.media.recordPhotoReview": {
    action: "photo_review_recorded",
    ...byVerificationEvent("verificationId"),
  },

  // Report downloads.
  "asset.exportCsv": {
    action: "report_exported",
    report: "bulk_assets_csv",
    details: ({ result }) => ({ rowCount: result?.count }),
  },
  "asset.movementReport": {
    action: "report_exported",
    report: "movement_report_xlsx",
    details: ({ result }) => ({
      rowCount: Array.isArray(result) ? result.length : undefined,
    }),
  },
  "asset.qrExport": {
    action: "report_exported",
    report: "qr_codes_zip",
    firstPageOnly: input => !input.afterId,
    details: ({ result }) => ({ rowCount: result?.total ?? undefined }),
  },
  "securityAudit.exportRows": {
    action: "report_exported",
    report: "security_audit_xlsx",
    details: ({ result }) => ({
      rowCount: result?.rows?.length,
      truncated: result?.truncated,
    }),
  },
  // Downloads built in the browser from data already on screen are recorded when the admin downloads.
  "securityAudit.recordExport": {
    action: "report_exported",
    report: input => String(input.report),
    details: ({ input }) => ({ rowCount: input.rowCount }),
  },
};

// ---------------------------------------------------------------- writing

export type AuditRow = {
  user?: Pick<SessionUser, "id" | "employeeId"> | null;
  actor?: string | null;
  action: string;
  outcome: AuditOutcome;
  target?: Target | null;
  changes?: AuditChange[];
  details?: Record<string, unknown>;
  ip?: string | null;
};

export async function writeAuditRow(db: Pick<Db, "insert">, row: AuditRow) {
  const details =
    row.details && Object.keys(row.details).length
      ? JSON.stringify(redact(row.details)).slice(0, 60_000)
      : undefined;
  const changes = row.changes?.length
    ? JSON.stringify(row.changes.slice(0, 150))
    : undefined;
  await db.insert(securityAuditLogs).values({
    accountId: row.user?.id ?? null,
    actor: (row.user?.employeeId ?? row.actor ?? null)?.slice(0, 80) ?? null,
    action: row.action.slice(0, 80),
    outcome: row.outcome,
    assetId: row.target?.assetId ?? null,
    targetType: row.target?.type?.slice(0, 40) ?? null,
    targetId:
      row.target?.id == null ? null : String(row.target.id).slice(0, 80),
    targetLabel: row.target?.label?.slice(0, 255) ?? null,
    changes,
    details,
    ipAddress: row.ip?.slice(0, 64) ?? null,
  });
  markAuditWritten();
}

const DENIED_CODES = new Set([
  "UNAUTHORIZED",
  "FORBIDDEN",
  "TOO_MANY_REQUESTS",
]);
const outcomeOf = (error: unknown): AuditOutcome =>
  error instanceof TRPCError && DENIED_CODES.has(error.code)
    ? "denied"
    : "failed";
const errorMessage = (error: unknown) =>
  error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR"
    ? error.message
    : "The request could not be completed.";

type CallResult = { ok: true; data: unknown } | { ok: false; error: unknown };
type AuditCall = {
  path: string;
  type: "query" | "mutation" | "subscription";
  user: SessionUser | null;
  ip?: string | null;
  getRawInput: () => Promise<unknown>;
  next: () => Promise<CallResult>;
};

/** Runs one tRPC call and records it when it is security relevant. Never changes the call's result. */
export async function auditCall<T extends CallResult>(
  call: Omit<AuditCall, "next"> & { next: () => Promise<T> }
): Promise<T> {
  // A call made from inside another audited call (createCaller) is covered by the outer one.
  if (auditStorage.getStore()) return call.next();
  const policy = AUDIT_POLICIES[call.path];
  const store = { written: false };
  return auditStorage.run(store, async () => {
    const isMutation = call.type === "mutation";
    let input: Record<string, any> = {};
    try {
      const raw = await call.getRawInput();
      if (raw && typeof raw === "object") input = raw as Record<string, any>;
    } catch {
      /* invalid input is reported by the procedure itself */
    }
    const watched =
      !policy?.skip &&
      (isMutation || Boolean(policy?.report)) &&
      (!policy?.firstPageOnly || policy.firstPageOnly(input));
    const db = watched ? await getDb().catch(() => null) : null;

    let snapshot: Snapshot | null = null;
    let before = new Map<string, Record<string, unknown>>();
    if (watched && db && policy?.snapshot && !policy.selfAudited) {
      try {
        snapshot = await policy.snapshot({ input, db });
        if (snapshot) before = await loadRecords(db, snapshot);
      } catch (error) {
        console.error("[audit] snapshot failed", error);
      }
    }

    const result = await call.next();
    // An admin-only query reached without permission is recorded; other reads are not.
    const deniedRead =
      !result.ok &&
      !isMutation &&
      !watched &&
      !store.written &&
      call.user &&
      result.error instanceof TRPCError &&
      result.error.code === "FORBIDDEN";
    if (!watched && !deniedRead) return result;
    if (policy?.selfAudited && (result.ok || store.written)) return result;

    try {
      const auditDb = db ?? (await getDb());
      if (!auditDb) return result;
      const info: CallInfo = {
        input,
        db: auditDb,
        result: result.ok ? result.data : undefined,
      };
      const action = deniedRead
        ? "access_denied"
        : policy
          ? typeof policy.action === "function"
            ? policy.action(input)
            : policy.action
          : call.path;
      const details: Record<string, unknown> = {};
      if (deniedRead || !policy) details.procedure = call.path;
      if (policy?.report) {
        const report =
          typeof policy.report === "function"
            ? policy.report(input)
            : policy.report;
        details.report =
          EXPORTABLE_REPORTS[report as keyof typeof EXPORTABLE_REPORTS] ??
          report;
        const filters = redact(
          Object.fromEntries(
            Object.entries(input).filter(
              ([key]) =>
                ![
                  "report",
                  "rowCount",
                  "afterId",
                  "limit",
                  "page",
                  "pageSize",
                ].includes(key)
            )
          )
        );
        if (filters && Object.keys(filters as object).length)
          details.filters = filters;
      }
      if (policy?.details && result.ok)
        Object.assign(details, policy.details(info));
      if (!result.ok) details.error = errorMessage(result.error);

      let target: Target | null = null;
      if (!deniedRead && policy?.target) {
        try {
          target = await policy.target(info);
        } catch {
          target = null;
        }
      }
      let changes: AuditChange[] = [];
      if (!deniedRead && result.ok && policy?.snapshot) {
        snapshot ??= await policy.snapshot(info); // records created by this call (no "before")
        if (snapshot) {
          const after = await loadRecords(auditDb, snapshot);
          const many = snapshot.ids.length > 1;
          for (const id of snapshot.ids) {
            const key = String(id);
            const prefix = many
              ? `${String(after.get(key)?.assetId ?? before.get(key)?.assetId ?? `#${key}`)} · `
              : "";
            changes.push(
              ...diffRecords(before.get(key), after.get(key), prefix)
            );
          }
        }
      }
      // The request itself is kept only when the field changes do not already tell the story.
      if (
        !deniedRead &&
        !policy?.report &&
        (!result.ok || !changes.length) &&
        Object.keys(input).length
      )
        details.input = redact(input);
      await writeAuditRow(auditDb, {
        user: call.user,
        action,
        outcome: result.ok ? "success" : outcomeOf(result.error),
        target,
        changes,
        details,
        ip: call.ip,
      });
    } catch (error) {
      // Recording must never break the action itself.
      console.error("[audit] could not record", call.path, error);
    }
    return result;
  });
}
