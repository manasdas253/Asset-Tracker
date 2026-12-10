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
 * Purchase Cost rule for bulk uploads (Excel, CSV and the CSV import page) and for
 * Registration → Register an asset: required and greater than ₹0 after rounding to the 2
 * decimal places stored in the database. Editing an existing asset does not use this rule.
 * Returns the error message, or undefined when the cost is acceptable.
 */
export function purchaseCostError(value: unknown): string | undefined {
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

/** The same rule under the name the bulk upload code uses. */
export const bulkCostError = purchaseCostError;
