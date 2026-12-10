/**
 * Location rule for bulk uploads (Excel, CSV and the CSV import page) and for
 * Registration → Register an asset. Editing an existing asset does not use this rule.
 */
export const LOCATION_MESSAGES = {
  missingColumn: "The file must include a Location column.",
  required: "Location is required",
} as const;

/** Returns the error message for a blank or whitespace-only Location, or undefined when it is filled. */
export function locationError(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? undefined : LOCATION_MESSAGES.required;
}
