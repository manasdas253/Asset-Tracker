import { describe, expect, it } from "vitest";
import { a4Capacity, buildQrLabelDocument, clampPage, describePerPage, idSizeClass, normalizePerPage, pageCount, paginate, perPageOptions, qrLabelStyles, sheetLayout } from "./qrLabels";

const records = [{ asset: { assetId: "IIMS-IT-0012", name: '<script>alert("test")</script>', serialNumber: "SN-001", categoryName: "IT Equipment", locationName: "HQ", purchaseDate: "2026-03-15" }, qr: { qrDataUrl: "data:image/png;base64,test" } }];
describe("physical QR labels", () => {
  it("uses physical dimensions and embeds the persisted QR in both formats", () => {
    expect(qrLabelStyles).toContain("width:60mm;height:40mm");
    expect(qrLabelStyles).toContain("width:35mm;height:35mm");
    for (const size of ["compact", "standard"] as const) {
      const html = buildQrLabelDocument(records, size, "https://assets.example.com");
      expect(html).toContain(`asset-label ${size}`);
      expect(html).toContain(records[0].qr.qrDataUrl);
      expect(html).toContain("https://assets.example.com/iims-logo-white.png");
      expect(html).toContain("IIMS-IT-0012");
      expect(html).not.toContain('<script>alert("test")</script>');
    }
  });
  it("includes asset metadata only in the standard label", () => {
    const standard = buildQrLabelDocument(records, "standard", "https://example.com");
    expect(standard).toContain("IT Equipment");
    expect(standard).toContain("SN-001");
    expect(standard).toContain("15 Mar 2026");
    expect(standard).toContain("&lt;script&gt;");
    expect(buildQrLabelDocument(records, "compact", "https://example.com")).not.toContain("SN-001");
  });
});

const many = (count: number) => Array.from({ length: count }, (_, index) => ({ asset: { assetId: `IIMS-${String(index + 1).padStart(4, "0")}`, name: `Asset ${index + 1}` }, qr: { qrDataUrl: "data:image/png;base64,AAAA" } }));

describe("paginated QR label sheets", () => {
  it("fits whole labels on A4 without scaling: 3 x 6 standard, 5 x 7 compact", () => {
    expect(a4Capacity("standard")).toEqual({ columns: 3, rows: 6, max: 18 });
    expect(a4Capacity("compact")).toEqual({ columns: 5, rows: 7, max: 35 });
    expect(perPageOptions("standard")).toEqual([1, 3, 6, 9, 12, 15, 18]);
    expect(perPageOptions("compact")).toEqual([1, 5, 10, 15, 20, 25, 30, 35]);
  });

  it("only allows valid labels-per-page values", () => {
    expect(normalizePerPage("standard", 18)).toBe(18);
    expect(normalizePerPage("standard", "12")).toBe(12);
    expect(normalizePerPage("standard", 100)).toBe(18);
    expect(normalizePerPage("standard", 10)).toBe(9);
    expect(normalizePerPage("compact", 2)).toBe(1);
    for (const bad of [0, -4, "abc", undefined, null, Number.NaN]) expect(normalizePerPage("compact", bad)).toBe(35);
  });

  it("keeps every label at its real size in a fixed grid", () => {
    expect(sheetLayout("standard", 12)).toMatchObject({ mode: "a4", perPage: 12, columns: 3, rows: 4, pageWidth: 210, pageHeight: 297, padding: 10, gap: 3, label: { width: 60, height: 40 } });
    expect(sheetLayout("compact", 1)).toMatchObject({ mode: "roll", columns: 1, rows: 1, pageWidth: 35, pageHeight: 35, padding: 0 });
    // The grid plus margins always fits inside the page.
    for (const size of ["standard", "compact"] as const) for (const perPage of perPageOptions(size)) {
      const layout = sheetLayout(size, perPage);
      expect(layout.padding * 2 + layout.columns * layout.label.width + (layout.columns - 1) * layout.gap).toBeLessThanOrEqual(layout.pageWidth);
      expect(layout.padding * 2 + layout.rows * layout.label.height + (layout.rows - 1) * layout.gap).toBeLessThanOrEqual(layout.pageHeight);
    }
  });

  it("splits labels into pages and keeps page numbers in range", () => {
    expect(paginate([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(paginate([], 18)).toEqual([]);
    expect(pageCount(50, 18)).toBe(3);
    expect(pageCount(0, 18)).toBe(0);
    expect(clampPage(9, 3)).toBe(3);
    expect(clampPage(0, 3)).toBe(1);
    expect(clampPage(2, 0)).toBe(1);
    expect(describePerPage("standard", 18)).toBe("18 per A4 page (3 × 6) · full sheet");
    expect(describePerPage("compact", 1)).toBe("1 per page · label printer (35 × 35 mm)");
  });

  it("builds one exact page per sheet with page numbers", () => {
    const html = buildQrLabelDocument(many(50), "standard", "https://example.com", { perPage: 18 });
    expect(html.match(/class="label-page a4"/g)).toHaveLength(3);
    expect(html.match(/class="asset-label standard/g)).toHaveLength(50);
    expect(html).toContain("@page{size:210mm 297mm;margin:0}");
    expect(html).toContain("Page 3 of 3 · 50 labels");
    expect(html).toContain("break-after:page");
  });

  it("prints a single chosen page with its real page number", () => {
    const html = buildQrLabelDocument(many(18), "standard", "https://example.com", { perPage: 18, firstPage: 2, totalPages: 3, totalLabels: 50 });
    expect(html.match(/class="label-page a4"/g)).toHaveLength(1);
    expect(html).toContain("Page 2 of 3 · 50 labels");
  });

  it("uses the label size as the page for label printers", () => {
    const html = buildQrLabelDocument(many(4), "compact", "https://example.com", { perPage: 1 });
    expect(html).toContain("@page{size:35mm 35mm;margin:0}");
    expect(html.match(/class="label-page roll"/g)).toHaveLength(4);
    expect(html).not.toContain(`class="label-page-number"`);
  });

  it("shrinks long asset IDs so they stay on the label", () => {
    expect(idSizeClass("TST-0001")).toBe("");
    expect(idSizeClass("IIMS-IT-LAPTOP-0001-A")).toBe(" id-long");
    expect(idSizeClass("X".repeat(80))).toBe(" id-xl");
    expect(buildQrLabelDocument([{ ...many(1)[0], asset: { assetId: "X".repeat(80), name: "Long" } }], "compact", "https://example.com")).toContain("asset-label compact id-xl");
  });
});
