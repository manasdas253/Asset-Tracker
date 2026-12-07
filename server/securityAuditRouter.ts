import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  lte,
  or,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";
import { authAccounts, securityAuditLogs } from "../drizzle/schema";
import {
  AUDIT_OUTCOMES,
  EXPORTABLE_REPORTS,
  type AuditChange,
  type ExportableReport,
} from "../shared/securityAudit";
import { adminProcedure, router } from "./_core/trpc";
import { requireDb } from "./_core/localAuth";

/**
 * Security Audit Report. Admin-only on the server (adminProcedure) and read-only: this router has no
 * way to change or delete audit entries. recordExport only adds a "report exported" entry.
 */

export const SECURITY_AUDIT_EXPORT_LIMIT = 20_000;

const filtersInput = z.object({
  user: z.string().trim().max(80).optional(),
  from: z.date().optional(),
  to: z.date().optional(),
  action: z.string().trim().max(80).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
});
type Filters = z.infer<typeof filtersInput>;

async function whereFor(
  db: Awaited<ReturnType<typeof requireDb>>,
  filters: Filters
) {
  const conditions: SQL[] = [];
  if (filters.user) {
    const accounts = await db
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .where(eq(authAccounts.loginId, filters.user.toUpperCase()));
    const byActor = eq(securityAuditLogs.actor, filters.user.toUpperCase());
    conditions.push(
      accounts.length
        ? or(
            byActor,
            inArray(
              securityAuditLogs.accountId,
              accounts.map(account => account.id)
            )
          )!
        : byActor
    );
  }
  if (filters.from)
    conditions.push(gte(securityAuditLogs.occurredAt, filters.from));
  if (filters.to)
    conditions.push(lte(securityAuditLogs.occurredAt, filters.to));
  if (filters.action)
    conditions.push(eq(securityAuditLogs.action, filters.action));
  if (filters.outcome)
    conditions.push(eq(securityAuditLogs.outcome, filters.outcome));
  return conditions.length ? and(...conditions) : undefined;
}

const parseJson = <T>(text: string | null): T | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

function toEntry(
  row: typeof securityAuditLogs.$inferSelect & { userName: string | null }
) {
  return {
    id: row.id,
    occurredAt: row.occurredAt,
    userId: row.actor,
    userName: row.userName,
    action: row.action,
    outcome: row.outcome,
    targetType: row.targetType,
    targetId: row.targetId,
    targetLabel:
      row.targetLabel ?? (row.assetId ? `Asset #${row.assetId}` : null),
    changes: parseJson<AuditChange[]>(row.changes) ?? [],
    details: parseJson<Record<string, unknown>>(row.details),
    ipAddress: row.ipAddress,
  };
}
export type SecurityAuditEntry = ReturnType<typeof toEntry>;

async function selectEntries(filters: Filters, limit: number, offset: number) {
  const db = await requireDb();
  const where = await whereFor(db, filters);
  const rows = await db
    .select({ log: securityAuditLogs, userName: authAccounts.name })
    .from(securityAuditLogs)
    .leftJoin(authAccounts, eq(authAccounts.id, securityAuditLogs.accountId))
    .where(where)
    .orderBy(desc(securityAuditLogs.occurredAt), desc(securityAuditLogs.id))
    .limit(limit)
    .offset(offset);
  const [{ total }] = await db
    .select({ total: count() })
    .from(securityAuditLogs)
    .where(where);
  return {
    entries: rows.map(row => toEntry({ ...row.log, userName: row.userName })),
    total: Number(total),
  };
}

export const securityAuditRouter = router({
  list: adminProcedure
    .input(
      filtersInput.extend({
        page: z.number().int().min(1).max(100_000).default(1),
        pageSize: z
          .union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)])
          .default(25),
      })
    )
    .query(async ({ input }) => {
      const { page, pageSize, ...filters } = input;
      const { entries, total } = await selectEntries(
        filters,
        pageSize,
        (page - 1) * pageSize
      );
      return {
        rows: entries,
        total,
        page,
        pageSize,
        pages: Math.max(1, Math.ceil(total / pageSize)),
      };
    }),
  /** Users and actions that appear in the log, for the filter menus. */
  filterOptions: adminProcedure.query(async () => {
    const db = await requireDb();
    const [actions, actors, accounts] = await Promise.all([
      db
        .selectDistinct({ action: securityAuditLogs.action })
        .from(securityAuditLogs)
        .orderBy(asc(securityAuditLogs.action)),
      db
        .selectDistinct({ actor: securityAuditLogs.actor })
        .from(securityAuditLogs)
        .orderBy(asc(securityAuditLogs.actor)),
      db
        .select({ loginId: authAccounts.loginId, name: authAccounts.name })
        .from(authAccounts)
        .orderBy(asc(authAccounts.loginId)),
    ]);
    const names = new Map(
      accounts.map(account => [account.loginId, account.name])
    );
    const users = Array.from(
      new Set([
        ...accounts.map(account => account.loginId),
        ...actors.flatMap(row => (row.actor ? [row.actor] : [])),
      ])
    )
      .sort()
      .map(loginId => ({ loginId, name: names.get(loginId) ?? null }));
    return { actions: actions.map(row => row.action), users };
  }),
  /** Every entry matching the filters, for the Excel download (capped). */
  exportRows: adminProcedure.input(filtersInput).query(async ({ input }) => {
    const { entries, total } = await selectEntries(
      input,
      SECURITY_AUDIT_EXPORT_LIMIT,
      0
    );
    return { rows: entries, total, truncated: total > entries.length };
  }),
  /** Records a download built in the browser (the audit middleware writes the entry). */
  recordExport: adminProcedure
    .input(
      z.object({
        report: z.enum(
          Object.keys(EXPORTABLE_REPORTS) as [
            ExportableReport,
            ...ExportableReport[],
          ]
        ),
        rowCount: z.number().int().nonnegative().max(10_000_000),
        filters: z.record(z.string(), z.string().max(200)).optional(),
      })
    )
    .mutation(() => ({ recorded: true })),
});
