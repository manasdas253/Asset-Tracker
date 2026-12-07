import * as XLSX from "xlsx";
import {
  actionLabel,
  formatChanges,
  OUTCOME_LABELS,
  type AuditChange,
  type AuditOutcome,
} from "@shared/securityAudit";

export type SecurityAuditXlsxRow = {
  occurredAt: Date | string;
  userId: string | null;
  userName: string | null;
  action: string;
  outcome: AuditOutcome;
  targetType: string | null;
  targetLabel: string | null;
  changes: AuditChange[];
  details: Record<string, unknown> | null;
  ipAddress: string | null;
};

const columns: Array<[string, number]> = [
  ["Date & Time", 20],
  ["User ID", 14],
  ["User Name", 22],
  ["Action", 30],
  ["Outcome", 10],
  ["Record Type", 14],
  ["Affected Record", 36],
  ["Changes (before → after)", 60],
  ["Details", 50],
  ["IP Address", 16],
];

/** Excel serial in the viewer's local time, so the sheet shows the same time as the page. */
function excelDateTime(value: Date | string) {
  const date = new Date(value);
  const localMs = Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds()
  );
  return (localMs - Date.UTC(1899, 11, 30)) / 86_400_000;
}

export function detailsText(details: Record<string, unknown> | null) {
  if (!details) return "";
  return Object.entries(details)
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === "object" && value !== null ? JSON.stringify(value) : String(value)}`
    )
    .join("; ");
}

/** Workbook with one row per audit entry, plus the filters that produced it. */
export function buildSecurityAuditXlsx(
  rows: SecurityAuditXlsxRow[],
  filterSummary: string
) {
  const sheetRows: unknown[][] = [
    ["Security Audit Report"],
    [
      `Filters: ${filterSummary || "none"} · Generated ${new Date().toLocaleString("en-IN")}`,
    ],
    columns.map(([label]) => label),
    ...rows.map(row => [
      "",
      row.userId ?? "",
      row.userName ?? "",
      actionLabel(row.action),
      OUTCOME_LABELS[row.outcome] ?? row.outcome,
      row.targetType ?? "",
      row.targetLabel ?? "",
      formatChanges(row.changes),
      detailsText(row.details),
      row.ipAddress ?? "",
    ]),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
  rows.forEach((row, index) => {
    sheet[XLSX.utils.encode_cell({ r: index + 3, c: 0 })] = {
      t: "n",
      v: excelDateTime(row.occurredAt),
      z: "dd-mmm-yyyy hh:mm:ss",
    };
  });
  const lastColumn = XLSX.utils.encode_col(columns.length - 1);
  sheet["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: columns.length - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: columns.length - 1 } },
  ];
  sheet["!cols"] = columns.map(([, width]) => ({ wch: width }));
  sheet["!autofilter"] = {
    ref: `A3:${lastColumn}${Math.max(3, rows.length + 3)}`,
  };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Security Audit");
  return XLSX.write(workbook, {
    bookType: "xlsx",
    type: "array",
    compression: true,
  }) as ArrayBuffer;
}

export function downloadSecurityAuditXlsx(
  rows: SecurityAuditXlsxRow[],
  filterSummary: string
) {
  const file = new Blob([buildSecurityAuditXlsx(rows, filterSummary)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `security-audit-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
