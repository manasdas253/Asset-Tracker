import { and, asc, count, desc, eq, inArray, isNull, like, ne, or, sql, type SQL } from "drizzle-orm";
import { MEDIA_PART_MIME } from "../shared/assetMedia";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import { mergeFilterValues, type AssetSortField, type RegisterFilterOptions, type SortDirection } from "../shared/assetRegister";
import { countStatusGroups, parseStatusFilter } from "../shared/assetStatusGroups";
import { getDb } from "./db";
import {
  appSettings,
  assetCategories,
  importErrors,
  importJobs,
  assetAssignments,
  assetDocuments,
  assetEvents,
  assetTransactions,
  assets,
  auditLogs,
  departments,
  employees,
  locations,
  maintenanceRecords,
  notificationEvents,
  qrCodes,
} from "../drizzle/schema";

export const STATUS_LABELS = {
  available: "Available",
  assigned: "Assigned",
  checked_out: "Checked Out",
  under_maintenance: "Under Maintenance",
  lost: "Lost",
  damaged: "Damaged",
  retired: "Retired",
  disposed: "Disposed",
} as const;

export const CONDITION_LABELS = {
  new: "New",
  good: "Good",
  fair: "Fair",
  damaged: "Damaged",
  critical: "Critical",
} as const;

function toDate(value: unknown) {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export async function getDashboardData() {
  const db = await getDb();
  if (!db) return { kpis: emptyKpis(), status: [], categories: [], departments: [], locations: [], conditions: [], warranty: [], activity: [] };

  const [rows, events, maintenance, notices] = await Promise.all([
    db.select().from(assets).orderBy(desc(assets.lastActivityAt)),
    db.select().from(assetEvents).orderBy(desc(assetEvents.occurredAt)).limit(12),
    db.select().from(maintenanceRecords).orderBy(asc(maintenanceRecords.dueDate)).limit(20),
    db.select().from(notificationEvents).orderBy(desc(notificationEvents.createdAt)).limit(8),
  ]);

  const now = Date.now();
  const soon = now + 1000 * 60 * 60 * 24 * 45;
  const totalCost = rows.reduce((sum, row) => sum + Number(row.purchaseCost ?? 0), 0);
  const dueWarranty = rows.filter(row => {
    const expiry = row.warrantyExpiryDate?.getTime();
    return expiry && expiry >= now && expiry <= soon;
  }).length;
  // Status groups: each asset is counted once, so the groups add up to the total.
  const groups = countStatusGroups(rows);
  const underMaintenance = groups.byStatus.under_maintenance;
  const checkedOut = groups.byStatus.checked_out;
  const assigned = groups.byStatus.assigned;
  const utilization = rows.length ? Math.round((groups.in_use / rows.length) * 100) : 0;

  return {
    kpis: {
      total: rows.length,
      available: groups.available,
      inUse: groups.in_use,
      needsAttention: groups.needs_attention,
      assigned,
      checkedOut,
      underMaintenance,
      // Status only. Condition is reported separately as conditionReview.
      damaged: groups.byStatus.damaged,
      lost: groups.byStatus.lost,
      retired: groups.retired,
      conditionReview: groups.conditionReview,
      totalCost,
      utilization,
      dueWarranty,
      maintenanceDue: maintenance.filter(row => row.dueDate && row.dueDate.getTime() <= soon).length,
    },
    status: groupBy(rows, row => row.status, STATUS_LABELS),
    categories: groupBy(rows, row => row.categoryName || "Uncategorized"),
    departments: groupBy(rows, row => row.departmentName || "Unassigned"),
    locations: groupBy(rows, row => row.locationName || "Unassigned"),
    conditions: groupBy(rows, row => row.condition, CONDITION_LABELS),
    warranty: rows.filter(row => row.warrantyExpiryDate).slice(0, 8).map(row => ({ assetId: row.assetId, name: row.name, expiry: row.warrantyExpiryDate })),
    activity: events.map(event => ({ ...event, asset: rows.find(row => row.id === event.assetId) })),
    notices,
  };
}

/**
 * SQL for a status filter: a single status, a dashboard group ("group:in_use"),
 * or the condition review list. Shared by the asset list, CSV export, QR export
 * and movement report so a dashboard tile, its list and its exports agree.
 */
export function statusFilterSql(value: string | undefined): SQL | undefined {
  const filter = parseStatusFilter(value);
  if (filter.kind === "all") return undefined;
  if (!filter.statuses.length) return sql`1 = 0`;
  const statusIn = inArray(assets.status, filter.statuses);
  if (filter.kind === "conditionReview") return and(statusIn, inArray(assets.condition, filter.conditions as typeof assets.condition.enumValues[number][]));
  return statusIn;
}

function emptyKpis() {
  return { total: 0, available: 0, inUse: 0, needsAttention: 0, assigned: 0, checkedOut: 0, underMaintenance: 0, damaged: 0, lost: 0, retired: 0, conditionReview: 0, totalCost: 0, utilization: 0, dueWarranty: 0, maintenanceDue: 0 };
}

function groupBy<T>(rows: T[], getKey: (row: T) => string, labels?: Record<string, string>) {
  const counts = new Map<string, number>();
  rows.forEach(row => {
    const key = getKey(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return Array.from(counts.entries()).map(([key, value]) => ({ name: labels?.[key] ?? key, value, key }));
}

const SORT_COLUMNS = {
  assetId: assets.assetId,
  name: assets.name,
  category: assets.categoryName,
  serialNumber: assets.serialNumber,
  department: assets.departmentName,
  location: assets.locationName,
  owner: assets.assignedEmployeeName,
  status: assets.status,
  condition: assets.condition,
  updatedAt: assets.lastActivityAt,
} satisfies Record<AssetSortField, AnyMySqlColumn>;

export type ListAssetsInput = { search?: string; status?: string; category?: string; department?: string; location?: string; page: number; pageSize: number; sortBy?: AssetSortField; sortDir?: SortDirection; visibleTo?: SQL };

/**
 * One page of the asset register. Sorting, paging and counting run in MySQL,
 * so a page costs the same whether the register holds 5,000 or 500,000 rows.
 * Empty values sort last in both directions, and the row id breaks ties so a
 * row never appears on two pages.
 */
export async function listAssets(input: ListAssetsInput) {
  const db = await getDb();
  if (!db) return { rows: [], total: 0, page: input.page, pageSize: input.pageSize };
  const filters = [];
  if (input.search) {
    const term = `%${input.search}%`;
    filters.push(or(like(assets.assetId, term), like(assets.subAssetId, term), like(assets.name, term), like(assets.serialNumber, term), like(assets.brand, term), like(assets.model, term), like(assets.assignedEmployeeName, term)));
  }
  const statusCondition = statusFilterSql(input.status);
  if (statusCondition) filters.push(statusCondition);
  if (input.category && input.category !== "all") filters.push(eq(assets.categoryName, input.category));
  if (input.department && input.department !== "all") filters.push(eq(assets.departmentName, input.department));
  if (input.location && input.location !== "all") filters.push(eq(assets.locationName, input.location));
  // Access restriction for employee lists; applied in SQL so paging and totals only count visible assets.
  if (input.visibleTo) filters.push(input.visibleTo);
  const where = filters.length ? and(...filters) : undefined;
  const column = SORT_COLUMNS[input.sortBy ?? "updatedAt"] ?? assets.lastActivityAt;
  const direction = input.sortDir === "asc" ? asc : desc;
  const [rows, countRows] = await Promise.all([
    db.select().from(assets).where(where)
      .orderBy(sql`${column} IS NULL`, direction(column), desc(assets.id))
      .limit(input.pageSize)
      .offset((input.page - 1) * input.pageSize),
    db.select({ total: count() }).from(assets).where(where),
  ]);
  return { rows, total: Number(countRows[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
}

export async function exportAssets(input: { search?: string; status?: string; category?: string; department?: string; location?: string }) {
  const result = await listAssets({ ...input, page: 1, pageSize: 100_000 });
  return result.rows;
}

/**
 * A read-only snapshot for the Movement Report.  The asset row is the source
 * of truth for the current state; transactions are used only to identify the
 * latest recorded movement, never to replay or substitute the current state.
 */
export async function getCurrentMovementReport(input: { status?: string; category?: string }) {
  const db = await getDb();
  if (!db) return [];

  const filters = [];
  const statusCondition = statusFilterSql(input.status);
  if (statusCondition) filters.push(statusCondition);
  if (input.category && input.category !== "all") filters.push(eq(assets.categoryName, input.category));
  const where = filters.length ? and(...filters) : undefined;

  const [currentAssets, transactions] = await Promise.all([
    db.select().from(assets).where(where).orderBy(asc(assets.assetId)),
    db.select().from(assetTransactions).orderBy(desc(assetTransactions.occurredAt), desc(assetTransactions.id)),
  ]);
  const latestTransactionByAsset = new Map<number, typeof transactions[number]>();
  for (const transaction of transactions) {
    if (!latestTransactionByAsset.has(transaction.assetId)) latestTransactionByAsset.set(transaction.assetId, transaction);
  }

  return currentAssets.map(asset => {
    const latestMovement = latestTransactionByAsset.get(asset.id);
    const isCheckedOut = asset.status === "checked_out";
    return {
      assetId: asset.assetId,
      assetName: asset.name,
      category: asset.categoryName,
      subcategory: asset.subcategory,
      assetType: asset.assetType,
      currentStatus: asset.status,
      currentLocation: asset.locationName,
      building: asset.building,
      floor: asset.floor,
      storageLocation: asset.storageLocation,
      currentAssignee: asset.assignedEmployeeName,
      assigneeCode: asset.assignedEmployeeCode,
      department: asset.departmentName,
      availability: asset.status === "available" ? "Available" : "Unavailable",
      checkoutStatus: isCheckedOut ? "Checked out" : "Not checked out",
      serialNumber: asset.serialNumber,
      manufacturer: asset.manufacturer,
      brand: asset.brand,
      model: asset.model,
      modelNumber: asset.modelNumber,
      sku: asset.sku,
      barcodeNumber: asset.barcodeNumber,
      condition: asset.condition,
      lastMovementDate: latestMovement?.occurredAt ?? asset.assignedAt ?? asset.lastCheckoutAt ?? asset.lastCheckinAt ?? null,
      lastMovementType: latestMovement?.type,
      lastUpdatedDate: asset.updatedAt,
    };
  });
}

export async function getAssetById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const [asset] = await db.select().from(assets).where(eq(assets.id, id)).limit(1);
  if (!asset) return undefined;
  const [qr] = await db.select().from(qrCodes).where(eq(qrCodes.assetId, id)).limit(1);
  const events = await db.select().from(assetEvents).where(eq(assetEvents.assetId, id)).orderBy(desc(assetEvents.occurredAt)).limit(30);
  const transactions = await db.select().from(assetTransactions).where(eq(assetTransactions.assetId, id)).orderBy(desc(assetTransactions.occurredAt)).limit(30);
  const assignments = await db.select().from(assetAssignments).where(eq(assetAssignments.assetId, id)).orderBy(desc(assetAssignments.createdAt)).limit(30);
  const maintenance = await db.select().from(maintenanceRecords).where(eq(maintenanceRecords.assetId, id)).orderBy(desc(maintenanceRecords.createdAt)).limit(20);
  const audits = await db.select().from(auditLogs).where(eq(auditLogs.assetId, id)).orderBy(desc(auditLogs.occurredAt)).limit(30);
  // Photos & Documents rows are listed by asset.media.list, not in this legacy list.
  const documents = await db.select().from(assetDocuments).where(and(eq(assetDocuments.assetId, id), or(isNull(assetDocuments.mimeType), ne(assetDocuments.mimeType, MEDIA_PART_MIME)))).orderBy(desc(assetDocuments.createdAt)).limit(30);
  return { asset, qr, events, transactions, assignments, maintenance, audits, documents };
}

export async function getAssetByToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const [qr] = await db.select().from(qrCodes).where(and(eq(qrCodes.token, token), eq(qrCodes.isActive, 1))).limit(1);
  if (!qr) return undefined;
  const [asset] = await db.select().from(assets).where(eq(assets.id, qr.assetId)).limit(1);
  return asset ? { asset, qr } : undefined;
}

export async function getCatalog() {
  const db = await getDb();
  if (!db) return { categories: [], departments: [], locations: [], employees: [], settings: [] };
  const [categories, departmentsRows, locationsRows, employeesRows, settings] = await Promise.all([
    db.select().from(assetCategories).where(eq(assetCategories.isActive, 1)).orderBy(asc(assetCategories.name)),
    db.select().from(departments).where(eq(departments.isActive, 1)).orderBy(asc(departments.name)),
    db.select().from(locations).where(eq(locations.isActive, 1)).orderBy(asc(locations.name)),
    db.select().from(employees).where(eq(employees.status, "active")).orderBy(asc(employees.name)),
    db.select().from(appSettings).orderBy(asc(appSettings.key)),
  ]);
  return { categories: categories, departments: departmentsRows, locations: locationsRows, employees: employeesRows, settings };
}

/** Choices for the Asset Register's Category, Department and Location filters. */
export async function getRegisterFilterOptions(): Promise<RegisterFilterOptions> {
  const db = await getDb();
  if (!db) return { categories: [], departments: [], locations: [] };
  const [used, catalog] = await Promise.all([
    Promise.all([
      db.selectDistinct({ value: assets.categoryName }).from(assets),
      db.selectDistinct({ value: assets.departmentName }).from(assets),
      db.selectDistinct({ value: assets.locationName }).from(assets),
    ]),
    getCatalog(),
  ]);
  const values = (rows: { value: string | null }[]) => rows.map(row => row.value);
  return {
    categories: mergeFilterValues(values(used[0]), catalog.categories.map(item => item.name)),
    departments: mergeFilterValues(values(used[1]), catalog.departments.map(item => item.name)),
    locations: mergeFilterValues(values(used[2]), catalog.locations.map(item => item.name)),
  };
}

export const ACTIVITY_PAGE_SIZES = [10, 25, 50, 100] as const;

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, character => `\\${character}`);
}

/**
 * One page of the audit activity trail, searched across every event (not just the latest few).
 * Search matches the event title, description, type or Asset ID; "GLOBAL" finds events with no asset.
 */
export async function listActivityPage(input: { search?: string; page: number; pageSize: number }) {
  const db = await getDb();
  if (!db) return { rows: [], total: 0, page: 1, pageSize: input.pageSize, pages: 0 };
  const search = input.search?.trim() ?? "";
  let where: SQL | undefined;
  if (search) {
    const pattern = `%${escapeLike(search)}%`;
    const matches: (SQL | undefined)[] = [like(assetEvents.title, pattern), like(assetEvents.description, pattern), like(assetEvents.eventType, pattern), like(assets.assetId, pattern)];
    if ("global".includes(search.toLowerCase())) matches.push(sql`${assetEvents.assetId} IS NULL`);
    where = or(...matches);
  }
  const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(assetEvents).leftJoin(assets, eq(assetEvents.assetId, assets.id)).where(where);
  const count = Number(total);
  const pages = Math.ceil(count / input.pageSize);
  const page = Math.min(Math.max(1, input.page), Math.max(1, pages));
  const rows = count
    ? await db.select({ event: assetEvents, asset: assets }).from(assetEvents).leftJoin(assets, eq(assetEvents.assetId, assets.id)).where(where).orderBy(desc(assetEvents.occurredAt), desc(assetEvents.id)).limit(input.pageSize).offset((page - 1) * input.pageSize)
    : [];
  return { rows, total: count, page, pageSize: input.pageSize, pages };
}

export async function getRecentActivity() {
  const db = await getDb();
  if (!db) return [];
  return db.select({ event: assetEvents, asset: assets }).from(assetEvents).leftJoin(assets, eq(assetEvents.assetId, assets.id)).orderBy(desc(assetEvents.occurredAt)).limit(20);
}

export async function getImportHistory() {
  const db = await getDb();
  if (!db) return { jobs: [], errors: [] };
  const jobs = await db.select().from(importJobs).orderBy(desc(importJobs.createdAt)).limit(20);
  const errors = jobs.length ? await db.select().from(importErrors).where(eq(importErrors.importJobId, jobs[0].id)).orderBy(asc(importErrors.rowNumber)).limit(100) : [];
  return { jobs, errors };
}

export async function getApprovalQueue() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(notificationEvents).where(eq(notificationEvents.type, "approval")).orderBy(desc(notificationEvents.createdAt)).limit(30);
}

export async function getNotificationSummary() {
  const db = await getDb();
  if (!db) return { unread: 0, rows: [] };
  const rows = await db.select().from(notificationEvents).orderBy(desc(notificationEvents.createdAt)).limit(20);
  return { unread: rows.filter(row => row.isRead === 0).length, rows };
}

export async function createAuditLog(input: { assetId?: number; action: string; entityType: string; entityId?: number; actorName?: string; beforeData?: unknown; afterData?: unknown; reason?: string }) {
  const db = await getDb();
  if (!db) return;
  await db.insert(auditLogs).values({
    assetId: input.assetId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    actorName: input.actorName ?? "Workspace operator",
    beforeData: input.beforeData ? JSON.stringify(input.beforeData) : undefined,
    afterData: input.afterData ? JSON.stringify(input.afterData) : undefined,
    reason: input.reason,
  });
}

export function parseAssetDates(input: Record<string, unknown>) {
  return {
    purchaseDate: toDate(input.purchaseDate),
    warrantyStartDate: toDate(input.warrantyStartDate),
    warrantyExpiryDate: toDate(input.warrantyExpiryDate),
    expectedReturnDate: toDate(input.expectedReturnDate),
  };
}

export function safeNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export const sqlNow = sql`CURRENT_TIMESTAMP`;
