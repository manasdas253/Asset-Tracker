/** Shared vocabulary for the Security Audit Report (server writes it, the client shows it). */

export const AUDIT_OUTCOMES = ["success", "denied", "failed"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];
export const OUTCOME_LABELS: Record<AuditOutcome, string> = {
  success: "Success",
  denied: "Denied",
  failed: "Failed",
};

export type AuditChange = {
  field: string;
  before: string | null;
  after: string | null;
};

/** Human labels for recorded actions. Unknown actions are shown by their stored name. */
export const ACTION_LABELS: Record<string, string> = {
  login: "Sign-in",
  logout: "Sign-out",
  password_change: "Password changed",
  password_reset: "Password reset by admin",
  employee_registered: "Employee account created",
  account_status_changed: "Account activated / deactivated",
  asset_permission_changed: "Asset access changed",
  asset_created: "Asset created",
  assets_bulk_created: "Assets bulk uploaded",
  assets_imported: "Assets imported from CSV",
  asset_updated: "Asset edited",
  assets_bulk_updated: "Assets bulk edited",
  asset_checked_out: "Asset checked out (assigned)",
  asset_checked_in: "Asset checked in (returned)",
  asset_transferred: "Asset transferred / reassigned",
  asset_lifecycle_changed: "Asset lifecycle changed",
  damage_reported: "Damage reported",
  maintenance_scheduled: "Maintenance scheduled",
  physical_verification_submitted: "Physical verification submitted",
  physical_verification_reviewed: "Physical verification reviewed",
  verification_cycle_started: "Verification cycle started",
  photo_uploaded: "Photo uploaded",
  document_uploaded: "Document uploaded",
  document_link_added: "Document link added",
  reference_photo_set: "Reference photo set",
  photo_review_recorded: "Photo comparison recorded",
  catalog_item_added: "Catalog item added",
  setting_changed: "Setting changed",
  demo_data_seeded: "Demo data added",
  report_exported: "Report exported",
  admin_bootstrapped: "Admin account created (server setup)",
  admin_recovered: "Admin account recovered (server setup)",
  qr_scan: "QR code opened",
  asset_access: "Asset record opened",
  access_denied: "Access denied",
};

export const actionLabel = (action: string) =>
  ACTION_LABELS[action] ?? action.replaceAll("_", " ").replaceAll(".", " › ");

/** Reports whose download is recorded as report_exported. */
export const EXPORTABLE_REPORTS = {
  asset_register_csv: "Asset register (CSV)",
  bulk_assets_csv: "Asset export (CSV)",
  movement_report_xlsx: "Movement report (Excel)",
  warranty_report_xlsx: "Warranty report (Excel)",
  physical_verification_xlsx: "Physical verification report (Excel)",
  qr_codes_zip: "QR codes (ZIP)",
  security_audit_xlsx: "Security audit report (Excel)",
} as const;
export type ExportableReport = keyof typeof EXPORTABLE_REPORTS;

export const formatChanges = (changes: AuditChange[] | null | undefined) =>
  (changes ?? [])
    .map(
      change =>
        `${change.field}: ${change.before ?? "—"} → ${change.after ?? "—"}`
    )
    .join("; ");
