import type { ExportableReport } from "@shared/securityAudit";

type Utils = {
  client?: {
    securityAudit?: {
      recordExport?: {
        mutate: (input: {
          report: ExportableReport;
          rowCount: number;
          filters?: Record<string, string>;
        }) => Promise<unknown>;
      };
    };
  };
};

/**
 * Adds a "report exported" entry to the Security Audit Report for a download built in the browser.
 * Fire-and-forget: a failure to record never blocks the admin's download.
 */
export function recordExport(
  utils: unknown,
  report: ExportableReport,
  rowCount: number,
  filters?: Record<string, string>
) {
  const mutate = (utils as Utils)?.client?.securityAudit?.recordExport?.mutate;
  if (!mutate) return;
  const cleanFilters = filters
    ? Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value && value !== "all")
      )
    : undefined;
  void mutate({
    report,
    rowCount,
    ...(cleanFilters && Object.keys(cleanFilters).length
      ? { filters: cleanFilters }
      : {}),
  }).catch(() => undefined);
}
