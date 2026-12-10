import * as XLSX from "xlsx";
import { checkAssetHierarchy } from "@shared/assetHierarchy";

/** Spreadsheet column label → asset field. Same fields as Register Asset. */
export const BULK_FIELDS = [
  ["Asset name", "name"], ["Asset ID", "assetId"], ["Sub Asset ID", "subAssetId"], ["Category", "categoryName"], ["Subcategory", "subcategory"], ["Asset type", "assetType"], ["Serial number", "serialNumber"], ["Brand", "brand"], ["Model", "model"], ["Purchase date", "purchaseDate"], ["Purchase cost (INR ₹)", "purchaseCost"], ["Vendor / supplier", "vendor"], ["Invoice number", "invoiceNumber"], ["Purchase order number", "purchaseOrderNumber"], ["Warranty expiry", "warrantyExpiryDate"], ["Department", "departmentName"], ["Location", "locationName"], ["Condition", "condition"], ["Lifecycle status", "status"], ["Notes", "notes"],
] as const;

/** The server accepts at most this many rows per validate/create request. */
export const BULK_BATCH_SIZE = 500;

export type BulkRow = Record<string, string>;
export type BulkCheck = { rowNumber: number; valid: boolean; errors: string[] };
/** Lets the server name the right spreadsheet row when a file is sent in batches. */
export type BulkBatchContext = { firstRowNumber: number };

const DATE_FIELDS = new Set<string>(["purchaseDate", "warrantyExpiryDate"]);
const pad = (value: number) => String(value).padStart(2, "0");

function isoDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? `${year}-${pad(month)}-${pad(day)}` : undefined;
}

/**
 * Excel stores dates as day counts. Converted with UTC arithmetic so the
 * browser timezone can never move the day. (XLSX.SSF is not exported by the
 * xlsx ES module build the browser uses, so it is not relied on here.)
 */
export function excelSerialToIso(serial: number, date1904 = false): string | undefined {
  const days = Math.floor(serial);
  if (days < 1 || days > 2958465) return undefined;
  // 1900 system: day 1 = 1900-01-01, and Excel counts a non-existent 1900-02-29 (day 60).
  const offset = date1904 ? days + 1462 : days < 60 ? days + 1 : days;
  const date = new Date(Date.UTC(1899, 11, 30) + offset * 86_400_000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * Turns a spreadsheet date cell into YYYY-MM-DD without going through a
 * timezone. Excel date cells arrive as serial numbers; typed dates are read as
 * YYYY-MM-DD or day-first DD/MM/YYYY (also DD-MM-YYYY and DD.MM.YYYY).
 * Anything else is returned unchanged so the server rejects the row with a
 * clear date error instead of saving a guessed date.
 */
export function normalizeSheetDate(value: unknown, date1904 = false): string {
  if (typeof value === "number" && Number.isFinite(value)) return excelSerialToIso(value, date1904) ?? String(value);
  const text = String(value ?? "").trim();
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  if (match) return isoDate(Number(match[1]), Number(match[2]), Number(match[3])) ?? text;
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (match) return isoDate(Number(match[3]), Number(match[2]), Number(match[1])) ?? text;
  return text;
}

/**
 * Reads the first sheet of an .xlsx, .xls or .csv file into asset rows.
 * - CSV cells are kept exactly as typed, so IDs and serials keep leading zeros.
 * - Excel text fields use the displayed value (so a "000123" custom format is kept).
 * - Dates never pass through the browser timezone.
 * - Blank cells stay blank: no category or asset type is invented.
 */
function readBook(data: ArrayBuffer, fileName: string) {
  const isCsv = /\.csv$/i.test(fileName);
  // CSV: decode as UTF-8 ourselves (headers like "Purchase cost (INR ₹)" must survive
  // files saved without a byte-order mark) and keep every cell as typed text.
  return isCsv
    ? XLSX.read(new TextDecoder("utf-8").decode(data).replace(/^\uFEFF/, ""), { type: "string", raw: true, cellDates: false })
    : XLSX.read(data, { type: "array", cellDates: false });
}

/** Columns that every bulk upload file must have. Purchase Cost and Location are required for every row. */
export const BULK_REQUIRED_COLUMNS = ["Purchase cost (INR ₹)", "Location"] as const;

/** Required column labels missing from the header row of the file's first sheet. */
export function missingBulkColumns(data: ArrayBuffer, fileName: string): string[] {
  const book = readBook(data, fileName);
  const sheet = book.Sheets[book.SheetNames[0]];
  const header = sheet ? (XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" })[0] ?? []) : [];
  const present = new Set(header.map(cell => String(cell ?? "").trim().toLowerCase()));
  return BULK_REQUIRED_COLUMNS.filter(label => !present.has(label.toLowerCase()));
}

export function readBulkSheet(data: ArrayBuffer, fileName: string): BulkRow[] {
  const book = readBook(data, fileName);
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet) return [];
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  const values = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: true });
  const shown = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { defval: "", raw: false });
  return values.map((record, index) => {
    const row: BulkRow = {};
    for (const [label, key] of BULK_FIELDS) {
      const header = Object.keys(record).find(candidate => candidate.trim().toLowerCase() === label.toLowerCase());
      if (!header) continue;
      const value = record[header];
      if (value === "" || value == null) continue;
      let text: string;
      if (DATE_FIELDS.has(key)) text = normalizeSheetDate(value, date1904);
      else if (typeof value === "number") {
        const display = String(shown[index]?.[header] ?? "").trim();
        // Use what the user sees, except Excel's shortened scientific notation for long numbers.
        text = display && !/e[+-]?\d+$/i.test(display) ? display : String(value);
      } else text = String(value).trim();
      if (text) row[key] = text;
    }
    return row;
  });
}

export function chunkRows<T>(items: T[], size = BULK_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

/**
 * Flags, anywhere in the file, a repeated Asset ID + Sub Asset ID combination (a blank Sub
 * Asset ID counts as one) and repeated serial numbers. Index = row index in `rows`.
 */
export function findFileDuplicates(rows: BulkRow[]): Map<number, string[]> {
  const seenSerials = new Set<string>();
  const problems = new Map<number, string[]>(checkAssetHierarchy(rows));
  rows.forEach((row, index) => {
    const serial = row.serialNumber?.trim().toLowerCase();
    if (serial && seenSerials.has(serial)) problems.set(index, [...(problems.get(index) ?? []), "Serial number is duplicated."]);
    if (serial) seenSerials.add(serial);
  });
  return problems;
}


/**
 * Validates every row in batches the server accepts, then adds duplicates that
 * span batches. Row numbers match the spreadsheet (header is row 1).
 */
export async function validateInBatches(rows: BulkRow[], validateBatch: (batch: BulkRow[], context: BulkBatchContext) => Promise<BulkCheck[]>): Promise<BulkCheck[]> {
  const checks: BulkCheck[] = [];
  for (const batch of chunkRows(rows)) {
    const offset = checks.length;
    const result = await validateBatch(batch, { firstRowNumber: offset + 2 });
    batch.forEach((_, index) => {
      const check = result[index] ?? { valid: false, errors: ["Row was not validated."] };
      checks.push({ rowNumber: offset + index + 2, valid: check.valid, errors: [...check.errors] });
    });
  }
  findFileDuplicates(rows).forEach((errors, index) => {
    const check = checks[index];
    const merged = Array.from(new Set([...check.errors, ...errors]));
    checks[index] = { ...check, valid: false, errors: merged };
  });
  return checks;
}

export type BulkImportResult = { successfulRows: number; failures: { rowNumber: number; message: string }[]; stoppedEarly: boolean };

/**
 * Imports rows in batches the server accepts. If a batch request fails, the
 * remaining rows are reported as not imported so the user can re-validate and
 * retry: rows already saved will then show as duplicates instead of being saved twice.
 */
export async function importInBatches<T extends { rowNumber: number }>(
  rows: T[],
  createBatch: (batch: T[]) => Promise<{ successfulRows: number; failures: { rowNumber: number; message: string }[] }>,
): Promise<BulkImportResult> {
  let successfulRows = 0;
  const failures: { rowNumber: number; message: string }[] = [];
  const batches = chunkRows(rows);
  for (let index = 0; index < batches.length; index += 1) {
    try {
      const result = await createBatch(batches[index]);
      successfulRows += result.successfulRows;
      failures.push(...result.failures);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Upload stopped.";
      for (const batch of batches.slice(index)) for (const row of batch) failures.push({ rowNumber: row.rowNumber, message: `Not imported: ${reason} Validate again and retry.` });
      return { successfulRows, failures, stoppedEarly: true };
    }
  }
  return { successfulRows, failures, stoppedEarly: false };
}
