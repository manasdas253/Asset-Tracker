import * as XLSX from "xlsx";

export type SecurityAuditRow = {
  id: number;
  accountId: number | null;
  actor: string | null;
  action: string;
  outcome: "success" | "denied" | string;
  assetId: number | null;
  ipAddress: string | null;
  details: string | null;
  occurredAt: Date | string;
};

type Column = { label: string; width: number; value: (row: SecurityAuditRow) => string | number; format?: string };

const toDate = (value: Date | string) => (value instanceof Date ? value : new Date(value));
export const SECURITY_AUDIT_DATE_FORMAT = "yyyy-mm-dd hh:mm:ss";

/**
 * Excel date serial for the viewer's local wall-clock time.
 * Computed here rather than by SheetJS, whose 1899-epoch conversion applies historic local-mean-time
 * offsets (e.g. +5:21:10 for India instead of +5:30) and shifts every timestamp by seconds or minutes.
 */
export function excelDateSerial(value: Date) {
  const localMillis = value.getTime() - value.getTimezoneOffset() * 60_000;
  return localMillis / 86_400_000 + 25_569;
}

// Every field stored in security_audit_logs, in a readable order.
export const SECURITY_AUDIT_COLUMNS: Column[] = [
  { label: "Audit ID", width: 10, value: row => row.id },
  { label: "Occurred At", width: 21, value: row => excelDateSerial(toDate(row.occurredAt)), format: SECURITY_AUDIT_DATE_FORMAT },
  { label: "Occurred At (UTC)", width: 26, value: row => toDate(row.occurredAt).toISOString() },
  { label: "Actor", width: 18, value: row => row.actor ?? "" },
  { label: "Account ID", width: 12, value: row => row.accountId ?? "" },
  { label: "Action", width: 26, value: row => row.action },
  { label: "Outcome", width: 11, value: row => row.outcome },
  { label: "Asset ID", width: 10, value: row => row.assetId ?? "" },
  { label: "IP Address", width: 18, value: row => row.ipAddress ?? "" },
  { label: "Details", width: 60, value: row => row.details ?? "" },
];

/** Newest first by time, then by ID so rows written in the same second keep their insert order. */
export function sortSecurityAuditNewestFirst(rows: SecurityAuditRow[]) {
  return [...rows].sort((a, b) => toDate(b.occurredAt).getTime() - toDate(a.occurredAt).getTime() || b.id - a.id);
}

/** Builds an .xlsx workbook containing every supplied security audit record. */
export function buildSecurityAuditXlsx(rows: SecurityAuditRow[]) {
  const columns = SECURITY_AUDIT_COLUMNS;
  const sorted = sortSecurityAuditNewestFirst(rows);
  const sheetRows = [
    ["Security Audit Log"],
    columns.map(column => column.label),
    ...sorted.map(row => columns.map(column => column.value(row))),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
  columns.forEach((column, index) => {
    if (!column.format) return;
    for (let row = 2; row < sorted.length + 2; row += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: row, c: index })];
      if (cell) { cell.z = column.format; delete cell.w; }
    }
  });
  const lastColumn = XLSX.utils.encode_col(columns.length - 1);
  sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: columns.length - 1 } }];
  sheet["!cols"] = columns.map(column => ({ wch: column.width }));
  sheet["!autofilter"] = { ref: `A2:${lastColumn}${Math.max(2, sorted.length + 2)}` };
  sheet["!freeze"] = { xSplit: 0, ySplit: 2, topLeftCell: "A3", activePane: "bottomLeft", state: "frozen" };
  for (let column = 0; column < columns.length; column += 1) {
    const title = sheet[XLSX.utils.encode_cell({ r: 0, c: column })];
    const header = sheet[XLSX.utils.encode_cell({ r: 1, c: column })];
    if (title) title.s = { font: { bold: true, sz: 16, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "7F0D12" } }, alignment: { vertical: "center" } };
    if (header) header.s = { font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "7F0D12" } }, alignment: { vertical: "center", wrapText: true } };
  }
  sheet["!rows"] = [{ hpt: 28 }, { hpt: 24 }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Security Audit");
  return XLSX.write(workbook, { bookType: "xlsx", type: "array", compression: true }) as ArrayBuffer;
}

export function securityAuditFileName(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `assettrack-security-audit-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.xlsx`;
}

export function downloadSecurityAuditXlsx(rows: SecurityAuditRow[]) {
  const file = new Blob([buildSecurityAuditXlsx(rows)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = securityAuditFileName();
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
