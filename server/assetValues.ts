import { TRPCError } from "@trpc/server";
import { parseCostInput } from "../shared/purchaseCost";

// Cost parsing and the Purchase Cost rule live in shared/ so the browser uses the same code.
export { BULK_COST_LABEL, BULK_COST_MESSAGES, bulkCostError, costForDb, parseCostInput, purchaseCostError } from "../shared/purchaseCost";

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

export function dateForDb(value: unknown): Date | null {
  const parsed = parseDateInput(value);
  return parsed === null || parsed === "invalid" ? null : parsed;
}

/** Text fields an edit may empty. name, currency, condition and status are required columns. */
export const CLEARABLE_TEXT_FIELDS = new Set(["categoryName", "subcategory", "assetType", "description", "serialNumber", "manufacturer", "brand", "model", "modelNumber", "sku", "barcodeNumber", "vendor", "invoiceNumber", "purchaseOrderNumber", "warrantyProvider", "warrantyTerms", "departmentName", "locationName", "building", "floor", "storageLocation", "notes", "imageUrl"]);
