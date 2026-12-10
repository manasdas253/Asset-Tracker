import { TRPCError } from "@trpc/server";

/**
 * Purchase cost as typed by a user. Accepts plain numbers and Indian or
 * international grouping ("120000", "1,20,000", "₹ 1,20,000.50", "Rs. 500").
 * Blank means "no cost" (null). Anything else is rejected, never guessed.
 */
export function parseCostInput(value: unknown): number | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : "invalid";
  const text = String(value).trim();
  if (!text) return null;
  const cleaned = text.replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/[\s,]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return "invalid";
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? amount : "invalid";
}

/** A calendar date in YYYY-MM-DD form. Blank means "no date" (null). */
export function parseDateInput(value: unknown): Date | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid" : value;
  const text = String(value).trim();
  if (!text) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return "invalid";
  const date = new Date(`${text}T00:00:00.000Z`);
  const real = !Number.isNaN(date.getTime()) && date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
  return real ? date : "invalid";
}

export const COST_ERROR = "Purchase cost must be a non-negative number, e.g. 120000 or 1,20,000.";
export const dateError = (label: string) => `${label} must be a valid date in YYYY-MM-DD format.`;

export const ASSET_DATE_FIELDS = [["purchaseDate", "Purchase date"], ["warrantyStartDate", "Warranty start date"], ["warrantyExpiryDate", "Warranty expiry"]] as const;

/** Lists problems with cost and date fields that are present in the input. */
export function assetValueErrors(input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (input.purchaseCost !== undefined && parseCostInput(input.purchaseCost) === "invalid") errors.push(COST_ERROR);
  for (const [key, label] of ASSET_DATE_FIELDS) if (input[key] !== undefined && parseDateInput(input[key]) === "invalid") errors.push(dateError(label));
  return errors;
}

/** Throws a clear BAD_REQUEST instead of silently dropping an unreadable cost or date. */
export function assertAssetValues(input: Record<string, unknown>) {
  const errors = assetValueErrors(input);
  if (errors.length) throw new TRPCError({ code: "BAD_REQUEST", message: errors.join(" ") });
}

/** Turns a validated cost into the decimal string stored in MySQL (or null). */
export function costForDb(value: unknown): string | null {
  const parsed = parseCostInput(value);
  return parsed === null || parsed === "invalid" ? null : parsed.toFixed(2);
}

export const BULK_COST_LABEL = "Purchase Cost (INR ₹)";
export const BULK_COST_MESSAGES = {
  missingColumn: `The file must include a ${BULK_COST_LABEL} column.`,
  required: `${BULK_COST_LABEL} is required.`,
  notPositive: `${BULK_COST_LABEL} must be greater than ₹0.`,
  roundsToZero: `${BULK_COST_LABEL} must be at least ₹0.01; this amount would be saved as ₹0.00.`,
  invalid: `${BULK_COST_LABEL} must be a number greater than ₹0, e.g. 500 or 18,000.`,
} as const;

/**
 * Bulk uploads only (Excel, CSV and the CSV import page): Purchase Cost is required and must be
 * greater than ₹0 after rounding to the 2 decimal places stored in the database.
 * Returns the error message, or undefined when the cost is acceptable.
 */
export function bulkCostError(value: unknown): string | undefined {
  const parsed = parseCostInput(value);
  if (parsed === null) return BULK_COST_MESSAGES.required;
  if (parsed === "invalid") {
    const text = typeof value === "number" ? String(value) : String(value).trim();
    // Negative amounts (e.g. -500, ₹-500, (500)) get the "greater than ₹0" message, not a format one.
    return /^\(.*\)$|^(₹|rs\.?|inr)?\s*-/i.test(text) ? BULK_COST_MESSAGES.notPositive : BULK_COST_MESSAGES.invalid;
  }
  if (parsed <= 0) return BULK_COST_MESSAGES.notPositive;
  if (Number(costForDb(parsed)) <= 0) return BULK_COST_MESSAGES.roundsToZero;
  return undefined;
}

export function dateForDb(value: unknown): Date | null {
  const parsed = parseDateInput(value);
  return parsed === null || parsed === "invalid" ? null : parsed;
}

/** Text fields an edit may empty. name, currency, condition and status are required columns. */
export const CLEARABLE_TEXT_FIELDS = new Set(["categoryName", "subcategory", "assetType", "description", "serialNumber", "manufacturer", "brand", "model", "modelNumber", "sku", "barcodeNumber", "vendor", "invoiceNumber", "purchaseOrderNumber", "warrantyProvider", "warrantyTerms", "departmentName", "locationName", "building", "floor", "storageLocation", "notes", "imageUrl"]);
