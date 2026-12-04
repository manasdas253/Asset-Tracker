import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

export type LabelSize = "compact" | "standard";
export type LabelAsset = {
  assetId: string;
  name: string;
  categoryName?: string | null;
  locationName?: string | null;
  serialNumber?: string | null;
  purchaseDate?: Date | string | null;
};
export type LabelRecord = { asset: LabelAsset; qr: { qrDataUrl?: string | null } | null | undefined };

// Shared by the studio, downloaded sheets and isolated print document.
export const qrLabelStyles = `
.asset-label{box-sizing:border-box;flex-shrink:0;overflow:hidden;border:.25mm solid #d5d9dc;border-radius:2mm;background:#fff;color:#14181b;font-family:Arial,sans-serif;display:flex;flex-direction:column;break-inside:avoid;print-color-adjust:exact;-webkit-print-color-adjust:exact}
.asset-label *{box-sizing:border-box}
.asset-label.standard{width:60mm;height:40mm}
.asset-label.compact{width:35mm;height:35mm}
.asset-label-header{height:9mm;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;background:#14181b;color:#fff}
.asset-label-brand{min-width:0;flex:1;padding:1mm 2mm}.asset-label-brand img{display:block;width:39mm;height:4.5mm;object-fit:cover;object-position:center;transform:scale(1.32)}
.asset-label-brand small{display:block;font-size:3.8pt;white-space:nowrap;margin-top:.5mm;color:#c9cdd0}
.asset-label-tag{align-self:stretch;width:14mm;display:flex;align-items:center;justify-content:center;text-align:center;background:#e20d1a;font-size:8pt;font-weight:800;line-height:1.1}
.asset-label-body{flex:1;min-height:0;display:flex;align-items:center;gap:1mm;padding:1.5mm}
.asset-label-qr{width:24mm;height:24mm;flex-shrink:0;object-fit:contain;background:white}
.asset-label-details{flex:1;min-width:0;align-self:stretch;padding-top:.4mm;overflow:hidden}
.asset-label-id{background:#e20d1a;color:#fff;border-radius:1mm;padding:1mm;font-family:monospace;font-weight:800;overflow-wrap:anywhere;font-size:7pt;line-height:1.05}
.asset-label-id small{display:block;font:700 4pt Arial,sans-serif;margin-bottom:.5mm}
.asset-label-name{font-size:6pt;font-weight:800;line-height:1.15;margin:.8mm 0;border-bottom:.2mm solid #d5d9dc;padding-bottom:.6mm;overflow:hidden;max-height:4.8mm}
.asset-label-fields{display:grid;grid-template-columns:9mm 1fr;gap:.5mm;font-size:4.7pt;line-height:1.15;margin:0}
.asset-label-fields dt{color:#626a70}.asset-label-fields dd{margin:0;font-weight:700;overflow-wrap:anywhere;max-height:3.8mm;overflow:hidden}
.asset-label-footer{height:4mm;flex-shrink:0;background:#14181b;color:white;display:flex;align-items:center;justify-content:space-between;font-size:5pt;font-weight:bold;padding:0 2mm}
.asset-label-footer span:last-child{color:white}
.compact .asset-label-header{height:7mm}.compact .asset-label-brand{padding:1mm}.compact .asset-label-brand img{width:23mm;height:4mm}.compact .asset-label-tag{width:9mm;font-size:6pt}
.compact .asset-label-body{flex-direction:column;justify-content:center;gap:.2mm;padding:.4mm 1mm}.compact .asset-label-qr{width:20.5mm;height:20.5mm}.compact .asset-label-id{padding:.5mm 1mm;font-size:6pt;text-align:center;max-width:100%;max-height:4mm;overflow:hidden}.compact .asset-label-footer{height:3mm;justify-content:center;font-size:4.8pt;padding:0 .5mm}
.asset-label-name{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;text-overflow:ellipsis}
.asset-label-fields dd{display:block;max-height:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;overflow-wrap:normal}
.asset-label.id-long .asset-label-id{font-size:5.6pt}
.asset-label.id-xl .asset-label-id{font-size:3.6pt;line-height:1.08;padding:.7mm 1mm}
.asset-label.id-xl .asset-label-id small{margin-bottom:.3mm}
.asset-label.id-xl .asset-label-name{-webkit-line-clamp:1;margin:.6mm 0}
.compact.id-long .asset-label-id{font-size:5pt}
.compact.id-xl .asset-label-qr{width:17mm;height:17mm}
.compact.id-xl .asset-label-id{font-size:3.4pt;line-height:1.1;padding:.4mm .6mm;max-height:6mm}
`;

/** Long asset IDs get a smaller font so they stay inside the label. */
export function idSizeClass(assetId: string) {
  return assetId.length > 24 ? " id-xl" : assetId.length > 16 ? " id-long" : "";
}

export function AssetQrLabel({ asset, qr, size, logoUrl = "/iims-logo-white.png" }: LabelRecord & { size: LabelSize; logoUrl?: string }) {
  const purchaseDate = asset.purchaseDate ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date(asset.purchaseDate)) : "—";
  return <article className={`asset-label ${size}${idSizeClass(asset.assetId)}`} aria-label={`${size} label for ${asset.assetId}`}>
    <header className="asset-label-header"><div className="asset-label-brand"><img src={logoUrl} alt="CKA Birla Group | IIMS" />{size === "standard" && <small>Innovative Infra &amp; Mining Solutions Limited</small>}</div><div className="asset-label-tag">ASSET<br />TAG</div></header>
    <div className="asset-label-body">
      {qr?.qrDataUrl ? <img className="asset-label-qr" src={qr.qrDataUrl} alt={`QR code for ${asset.assetId}`} /> : <div className="asset-label-qr">QR unavailable</div>}
      {size === "compact" ? <div className="asset-label-id">{asset.assetId}</div> : <div className="asset-label-details"><div className="asset-label-id"><small>ASSET TAG NO.</small>{asset.assetId}</div><p className="asset-label-name">{asset.name}</p><dl className="asset-label-fields"><dt>Category</dt><dd>{asset.categoryName || "—"}</dd><dt>Location</dt><dd>{asset.locationName || "—"}</dd><dt>Serial no.</dt><dd>{asset.serialNumber || "—"}</dd><dt>Purchased</dt><dd>{purchaseDate}</dd></dl></div>}
    </div>
    <footer className="asset-label-footer">{size === "compact" ? <span>Scan QR · Property of IIMS</span> : <><span>PROPERTY OF IIMS</span><span>Scan QR for asset details</span></>}</footer>
  </article>;
}

/* ---------- Paginated label sheets ---------- */

/** Physical label sizes in millimetres. */
export const LABEL_DIMENSIONS: Record<LabelSize, { width: number; height: number }> = {
  standard: { width: 60, height: 40 },
  compact: { width: 35, height: 35 },
};

/** A4 sheet with a 10 mm printer-safe margin and 3 mm cutting gap between labels. */
export const A4_SHEET = { width: 210, height: 297, margin: 10, gap: 3 } as const;

/** The most labels of a size that fit on one A4 sheet without scaling. */
export function a4Capacity(size: LabelSize) {
  const { width, height } = LABEL_DIMENSIONS[size];
  const usableWidth = A4_SHEET.width - 2 * A4_SHEET.margin;
  const usableHeight = A4_SHEET.height - 2 * A4_SHEET.margin;
  const columns = Math.floor((usableWidth + A4_SHEET.gap) / (width + A4_SHEET.gap));
  const rows = Math.floor((usableHeight + A4_SHEET.gap) / (height + A4_SHEET.gap));
  return { columns, rows, max: columns * rows };
}

/** Labels-per-page choices: 1 (label printer, one label per page) or whole rows of an A4 sheet. */
export function perPageOptions(size: LabelSize): number[] {
  const { columns, rows } = a4Capacity(size);
  return [1, ...Array.from({ length: rows }, (_, index) => (index + 1) * columns)];
}

/** Any requested value becomes a valid choice: the largest option not above it (default: full A4 sheet). */
export function normalizePerPage(size: LabelSize, value: unknown): number {
  const options = perPageOptions(size);
  const requested = Math.floor(Number(value));
  if (!Number.isFinite(requested) || requested < 1) return options[options.length - 1];
  return options.filter(option => option <= requested).pop() ?? options[0];
}

export function describePerPage(size: LabelSize, perPage: number) {
  const { width, height } = LABEL_DIMENSIONS[size];
  if (perPage === 1) return `1 per page · label printer (${width} × ${height} mm)`;
  const { columns } = a4Capacity(size);
  const rows = Math.ceil(perPage / columns);
  return `${perPage} per A4 page (${columns} × ${rows})${perPage === a4Capacity(size).max ? " · full sheet" : ""}`;
}

export type SheetLayout = {
  mode: "a4" | "roll";
  perPage: number;
  columns: number;
  rows: number;
  pageWidth: number;
  pageHeight: number;
  padding: number;
  gap: number;
  label: { width: number; height: number };
};

/** Fixed grid in millimetres: every label keeps its real size, and each label slot is in the same place on every page. */
export function sheetLayout(size: LabelSize, perPageValue: unknown): SheetLayout {
  const perPage = normalizePerPage(size, perPageValue);
  const label = LABEL_DIMENSIONS[size];
  if (perPage === 1) return { mode: "roll", perPage, columns: 1, rows: 1, pageWidth: label.width, pageHeight: label.height, padding: 0, gap: 0, label };
  const { columns } = a4Capacity(size);
  return { mode: "a4", perPage, columns, rows: Math.ceil(perPage / columns), pageWidth: A4_SHEET.width, pageHeight: A4_SHEET.height, padding: A4_SHEET.margin, gap: A4_SHEET.gap, label };
}

export function paginate<T>(items: T[], perPage: number): T[][] {
  const size = Math.max(1, Math.floor(perPage));
  const pages: T[][] = [];
  for (let start = 0; start < items.length; start += size) pages.push(items.slice(start, start + size));
  return pages;
}

export function pageCount(total: number, perPage: number) {
  return total > 0 ? Math.ceil(total / Math.max(1, Math.floor(perPage))) : 0;
}

/** Keeps a page number inside 1…pages (or 1 when there are no pages). */
export function clampPage(page: number, pages: number) {
  if (!Number.isFinite(page) || pages < 1) return 1;
  return Math.min(Math.max(1, Math.floor(page)), pages);
}

export const qrLabelSheetStyles = `
.label-page{box-sizing:border-box;position:relative;overflow:hidden;background:#fff;break-after:page;page-break-after:always}
.label-page:last-child{break-after:auto;page-break-after:auto}
.label-grid{display:grid;justify-content:center;align-content:start}
.label-page.roll .label-grid{justify-content:start}
.label-page.roll .asset-label{border-radius:0;border:0}
.label-page-number{position:absolute;bottom:3.5mm;display:flex;justify-content:space-between;font:7pt Arial,sans-serif;color:#8a9298}
`;

/** One printable page. Inline sizes in mm so the preview, the print and the downloaded file are identical. */
export function LabelSheetPage({ records, size, layout, pageNumber, totalPages, totalLabels, logoUrl }: { records: LabelRecord[]; size: LabelSize; layout: SheetLayout; pageNumber: number; totalPages: number; totalLabels: number; logoUrl?: string }) {
  const mm = (value: number) => `${value}mm`;
  return <section className={`label-page ${layout.mode}`} data-page={pageNumber} aria-label={`Label page ${pageNumber} of ${totalPages}`} style={{ width: mm(layout.pageWidth), height: mm(layout.pageHeight), padding: mm(layout.padding) }}>
    <div className="label-grid" style={{ gridTemplateColumns: `repeat(${layout.columns}, ${mm(layout.label.width)})`, gridAutoRows: mm(layout.label.height), gap: mm(layout.gap) }}>
      {records.map((record, index) => <AssetQrLabel key={`${record.asset.assetId}-${index}`} {...record} size={size} logoUrl={logoUrl} />)}
    </div>
    {layout.mode === "a4" && <footer className="label-page-number" style={{ left: mm(layout.padding), right: mm(layout.padding) }}><span>IIMS asset labels · {size === "standard" ? "60 × 40 mm" : "35 × 35 mm"}</span><span>Page {pageNumber} of {totalPages} · {totalLabels} labels</span></footer>}
  </section>;
}

export type LabelDocumentOptions = { perPage?: number; firstPage?: number; totalPages?: number; totalLabels?: number };

/**
 * Print-ready HTML: one exact page per sheet (A4, or the label size for label printers).
 * Without options it prints every record on full A4 sheets.
 */
export function buildQrLabelDocument(records: LabelRecord[], size: LabelSize, origin: string, options: LabelDocumentOptions = {}) {
  const layout = sheetLayout(size, options.perPage);
  const logoUrl = new URL("/iims-logo-white.png", origin).href;
  const pages = paginate(records, layout.perPage);
  const firstPage = options.firstPage ?? 1;
  const totalPages = options.totalPages ?? pages.length;
  const totalLabels = options.totalLabels ?? records.length;
  const body = pages.map((page, index) => renderToStaticMarkup(<LabelSheetPage records={page} size={size} layout={layout} pageNumber={firstPage + index} totalPages={totalPages} totalLabels={totalLabels} logoUrl={logoUrl} />)).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>IIMS asset labels</title><style>${qrLabelStyles}${qrLabelSheetStyles}
@page{size:${layout.pageWidth}mm ${layout.pageHeight}mm;margin:0}
html,body{margin:0;padding:0;background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{body{background:#e9edf0;padding:8mm 0}.label-page{margin:0 auto 8mm;box-shadow:0 2px 10px rgba(0,0,0,.18)}}
</style></head><body>${body}</body></html>`;
}

export async function printQrLabelDocument(html: string) {
  const frame = document.createElement("iframe");
  frame.title = "Print asset labels";
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;";
  // Keep the frame until printing finishes; removing it early can cancel printing.
  const remove = () => frame.remove();
  frame.onload = async () => {
    const target = frame.contentWindow;
    if (!target) { remove(); return; }
    await Promise.all(Array.from(target.document.images).map(img => img.decode().catch(() => undefined)));
    target.addEventListener("afterprint", remove, { once: true });
    target.focus();
    target.print();
  };
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
