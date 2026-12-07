import { useMemo, useState } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { ArrowLeft, Download, ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  PaginationBar,
  readPageSize,
  savePageSize,
} from "@/components/PaginationBar";
import { trpc } from "@/lib/trpc";
import {
  downloadSecurityAuditXlsx,
  detailsText,
} from "@/lib/securityAuditXlsx";
import {
  actionLabel,
  AUDIT_OUTCOMES,
  OUTCOME_LABELS,
  type AuditOutcome,
} from "@shared/securityAudit";

type Filters = {
  user: string;
  from: string;
  to: string;
  action: string;
  outcome: "" | AuditOutcome;
};
const EMPTY: Filters = { user: "", from: "", to: "", action: "", outcome: "" };
const control =
  "h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 focus:border-[#c5161d] focus:outline-none";
const outcomeStyle: Record<AuditOutcome, string> = {
  success: "bg-emerald-50 text-emerald-700",
  denied: "bg-amber-50 text-amber-800",
  failed: "bg-red-50 text-red-700",
};

/** Date inputs are the viewer's calendar days: from the start of "from" to the end of "to". */
export function toQuery(filters: Filters) {
  return {
    user: filters.user || undefined,
    action: filters.action || undefined,
    outcome: filters.outcome || undefined,
    from: filters.from ? new Date(`${filters.from}T00:00:00`) : undefined,
    to: filters.to ? new Date(`${filters.to}T23:59:59.999`) : undefined,
  };
}

export function filterSummary(filters: Filters) {
  return [
    filters.user && `User ${filters.user}`,
    filters.from && `From ${filters.from}`,
    filters.to && `To ${filters.to}`,
    filters.action && `Action ${actionLabel(filters.action)}`,
    filters.outcome && `Outcome ${OUTCOME_LABELS[filters.outcome]}`,
  ]
    .filter(Boolean)
    .join(", ");
}

const when = (value: Date | string) =>
  new Date(value).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

export function SecurityAuditPage() {
  const utils = trpc.useUtils();
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() =>
    readPageSize("security-audit-page-size", 25)
  );
  const [downloading, setDownloading] = useState(false);
  const query = useMemo(() => toQuery(filters), [filters]);
  const invalidRange = Boolean(
    filters.from && filters.to && filters.from > filters.to
  );
  const options = trpc.securityAudit.filterOptions.useQuery();
  const list = trpc.securityAudit.list.useQuery(
    { ...query, page, pageSize: pageSize as 10 | 25 | 50 | 100 },
    { placeholderData: keepPreviousData, enabled: !invalidRange }
  );
  const rows = list.data?.rows ?? [];
  const set = (key: keyof Filters, value: string) => {
    setFilters(current => ({ ...current, [key]: value }));
    setPage(1);
  };

  const download = async () => {
    setDownloading(true);
    try {
      const result = await utils.securityAudit.exportRows.fetch(query, {
        staleTime: 0,
      });
      if (!result.rows.length) {
        toast.error(
          "No audit entries match these filters. No file was downloaded."
        );
        return;
      }
      downloadSecurityAuditXlsx(result.rows, filterSummary(filters));
      toast.success(
        result.truncated
          ? `Downloaded the newest ${result.rows.length.toLocaleString("en-IN")} of ${result.total.toLocaleString("en-IN")} entries. Narrow the filters to export the rest.`
          : `${result.rows.length.toLocaleString("en-IN")} audit ${result.rows.length === 1 ? "entry" : "entries"} exported`
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not export the audit report."
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="mx-auto max-w-[1400px] space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Link
            href="/reports"
            className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-[#c5161d]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Reports
          </Link>
          <p className="mt-2 text-[11px] font-black uppercase tracking-[0.16em] text-[#c5161d]">
            Admin only
          </p>
          <h1 className="mt-1 text-3xl font-black tracking-[-0.06em] text-slate-900">
            Security audit report
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-500">
            Who did what, and when: sign-ins, asset changes, assignments,
            verifications, uploads, exports and access changes. Entries are
            read-only.
          </p>
        </div>
        <Button
          onClick={() => void download()}
          disabled={downloading || invalidRange}
          className="rounded-xl bg-[#151a20] text-white hover:bg-[#7f0d12]"
        >
          <Download className="mr-2 h-4 w-4" />{" "}
          {downloading ? "Preparing…" : "Download Excel (.xlsx)"}
        </Button>
      </div>

      <Card className="rounded-[22px] border-slate-200/80">
        <CardContent className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-6">
          <label className="text-xs font-bold text-slate-500 lg:col-span-2">
            User
            <select
              aria-label="Filter by user"
              value={filters.user}
              onChange={event => set("user", event.target.value)}
              className={`${control} mt-1`}
            >
              <option value="">All users</option>
              {(options.data?.users ?? []).map(user => (
                <option key={user.loginId} value={user.loginId}>
                  {user.name ? `${user.loginId} · ${user.name}` : user.loginId}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold text-slate-500">
            From
            <input
              aria-label="From date"
              type="date"
              value={filters.from}
              onChange={event => set("from", event.target.value)}
              className={`${control} mt-1`}
            />
          </label>
          <label className="text-xs font-bold text-slate-500">
            To
            <input
              aria-label="To date"
              type="date"
              value={filters.to}
              onChange={event => set("to", event.target.value)}
              className={`${control} mt-1`}
            />
          </label>
          <label className="text-xs font-bold text-slate-500">
            Action
            <select
              aria-label="Filter by action"
              value={filters.action}
              onChange={event => set("action", event.target.value)}
              className={`${control} mt-1`}
            >
              <option value="">All actions</option>
              {(options.data?.actions ?? []).map(action => (
                <option key={action} value={action}>
                  {actionLabel(action)}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-bold text-slate-500">
            Outcome
            <select
              aria-label="Filter by outcome"
              value={filters.outcome}
              onChange={event => set("outcome", event.target.value)}
              className={`${control} mt-1`}
            >
              <option value="">All outcomes</option>
              {AUDIT_OUTCOMES.map(outcome => (
                <option key={outcome} value={outcome}>
                  {OUTCOME_LABELS[outcome]}
                </option>
              ))}
            </select>
          </label>
          {invalidRange && (
            <p
              role="alert"
              className="text-xs font-semibold text-red-600 sm:col-span-2 lg:col-span-6"
            >
              The From date is after the To date.
            </p>
          )}
          {filterSummary(filters) && (
            <div className="flex items-center gap-3 sm:col-span-2 lg:col-span-6">
              <p className="text-xs text-slate-500">
                Filtered by {filterSummary(filters)}
              </p>
              <button
                type="button"
                onClick={() => {
                  setFilters(EMPTY);
                  setPage(1);
                }}
                className="text-xs font-bold text-[#c5161d] hover:underline"
              >
                Clear filters
              </button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="rounded-[22px] border-slate-200/80">
        <CardHeader className="flex flex-row items-center justify-between px-6 pb-3 pt-6">
          <CardTitle className="text-base font-black">Audit entries</CardTitle>
          <ShieldCheck className="h-4 w-4 text-[#c5161d]" />
        </CardHeader>
        <CardContent className="px-0 pb-4">
          {list.isError ? (
            <p
              role="alert"
              className="px-6 py-10 text-center text-sm text-red-600"
            >
              {list.error.message}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-left text-sm">
                <thead className="border-y border-slate-100 bg-slate-50 text-[11px] font-black uppercase tracking-[0.08em] text-slate-500">
                  <tr>
                    <th className="px-6 py-3">When</th>
                    <th className="px-3 py-3">User</th>
                    <th className="px-3 py-3">Action</th>
                    <th className="px-3 py-3">Outcome</th>
                    <th className="px-3 py-3">Affected record</th>
                    <th className="px-3 py-3">Changes / details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map(row => (
                    <tr key={row.id} className="align-top">
                      <td className="whitespace-nowrap px-6 py-3 text-xs text-slate-600">
                        {when(row.occurredAt)}
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-bold text-slate-800">
                          {row.userId ?? "—"}
                        </p>
                        {row.userName && (
                          <p className="text-xs text-slate-400">
                            {row.userName}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3 font-semibold text-slate-700">
                        {actionLabel(row.action)}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${outcomeStyle[row.outcome]}`}
                        >
                          {OUTCOME_LABELS[row.outcome]}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-600">
                        {row.targetLabel ?? "—"}
                        {row.targetType && (
                          <span className="block text-[11px] uppercase tracking-wide text-slate-400">
                            {row.targetType}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-600">
                        {row.changes.length > 0 && (
                          <ul className="space-y-0.5">
                            {row.changes.map((change, index) => (
                              <li key={index}>
                                <span className="font-semibold text-slate-700">
                                  {change.field}:
                                </span>{" "}
                                {change.before ?? "—"} → {change.after ?? "—"}
                              </li>
                            ))}
                          </ul>
                        )}
                        {row.details && (
                          <p className="mt-1 break-words text-[11px] text-slate-400">
                            {detailsText(row.details)}
                          </p>
                        )}
                        {row.ipAddress && (
                          <p className="text-[11px] text-slate-400">
                            IP {row.ipAddress}
                          </p>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!rows.length && !list.isLoading && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-6 py-12 text-center text-sm text-slate-400"
                      >
                        No audit entries match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          <PaginationBar
            label="Audit entries pages"
            itemLabel="entries"
            page={page}
            pageSize={pageSize}
            total={list.data?.total ?? 0}
            busy={list.isFetching}
            onPageChange={setPage}
            onPageSizeChange={size => {
              setPageSize(size);
              savePageSize("security-audit-page-size", size);
              setPage(1);
            }}
            className="px-6 pt-4"
          />
        </CardContent>
      </Card>
    </div>
  );
}
