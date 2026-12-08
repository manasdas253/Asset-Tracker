import React, { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { rangeText, totalPages } from "@/components/PaginationBar";
import { statusLabel } from "@/lib/assetStatusUi";

const PAGE_SIZE = 25;

/**
 * Read-only list for employees. The server returns only assets granted to them individually or
 * through a granted department or location, so this page never filters access itself.
 */
export default function EmployeeAssetsPage() {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const list = trpc.asset.accessible.useQuery({ search: search.trim() || undefined, page, pageSize: PAGE_SIZE, sortBy: "assetId", sortDir: "asc" });
  const total = list.data?.total ?? 0;
  const pages = totalPages(total, PAGE_SIZE);
  return <div className="mx-auto max-w-5xl space-y-6">
    <div><p className="text-xs font-bold uppercase text-[#c5161d]">Read-only</p><h1 className="text-2xl font-black">My assets</h1><p className="text-sm text-slate-500">Assets you have been given access to, individually or by department or location.</p></div>
    <Card><CardHeader className="space-y-3"><CardTitle className="sr-only">Accessible assets</CardTitle>
      <Input aria-label="Search my assets" placeholder="Search by asset ID, name or serial number" value={search} maxLength={200} onChange={event => { setSearch(event.target.value); setPage(1); }} />
    </CardHeader><CardContent className="space-y-4">
      {list.isError && <p role="alert">Could not load your assets.</p>}
      {list.isLoading && <p role="status">Loading assets...</p>}
      {list.data && !list.data.rows.length && <p className="text-sm text-slate-500">{search.trim() ? "No accessible assets match your search." : "No assets have been shared with you yet. Ask an administrator for access."}</p>}
      {Boolean(list.data?.rows.length) && <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Asset ID</th><th>Name</th><th>Department</th><th>Location</th><th>Status</th></tr></thead><tbody>
        {list.data!.rows.map(asset => <tr key={asset.id} className="border-t"><td className="p-2 font-semibold"><Link href={`/assets/${asset.id}`} className="text-[#0b6f73] underline-offset-2 hover:underline">{asset.assetId}</Link></td><td>{asset.name}</td><td>{asset.departmentName ?? "—"}</td><td>{asset.locationName ?? "—"}</td><td>{statusLabel[asset.status] ?? asset.status}</td></tr>)}
      </tbody></table></div>}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500"><span>{rangeText(page, PAGE_SIZE, total)}</span><div className="flex gap-3"><Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button></div></div>
    </CardContent></Card>
  </div>;
}
