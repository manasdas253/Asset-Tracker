import * as XLSX from "xlsx";

/** The fields the Maintenance & warranty attention queue shows for each asset. */
export type WarrantyRow = {
  assetId: string;
  name: string;
  locationName: string | null;
  status: string;
  warrantyExpiryDate: Date | string | null;
};

/** Same rule as the Maintenance & warranty page's attention queue. */
export const needsWarrantyAttention = (row: {
  status: string;
  warrantyExpiryDate?: Date | string | null;
}) => row.status === "under_maintenance" || Boolean(row.warrantyExpiryDate);

const columns: Array<[string, number]> = [
  ["Asset ID", 18],
  ["Asset Name", 30],
  ["Location", 24],
  ["Type", 14],
  ["Warranty Expiry", 16],
];

/** Excel serial for the calendar date the app shows (the viewer's local date), so no time-zone shift. */
function excelDate(value: Date | string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
      Date.UTC(1899, 11, 30)) /
    86_400_000
  );
}

/** Creates an Excel workbook with one row per asset in the warranty attention queue. */
export function buildWarrantyReportXlsx(rows: WarrantyRow[]) {
  const sheetRows = [
    ["Warranty Report — Coverage Windows & Attention Queue"],
    columns.map(([label]) => label),
    ...rows.map(row => [
      row.assetId,
      row.name,
      row.locationName ?? "Location pending",
      row.status === "under_maintenance" ? "In service" : "Warranty",
      "",
    ]),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
  rows.forEach((row, index) => {
    const serial = excelDate(row.warrantyExpiryDate);
    const address = XLSX.utils.encode_cell({ r: index + 2, c: 4 });
    sheet[address] =
      serial == null
        ? { t: "s", v: "" }
        : { t: "n", v: serial, z: "dd-mmm-yyyy" };
  });
  sheet["!merges"] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: columns.length - 1 } },
  ];
  sheet["!cols"] = columns.map(([_, width]) => ({ wch: width }));
  sheet["!autofilter"] = {
    ref: `A2:${XLSX.utils.encode_col(columns.length - 1)}${Math.max(2, rows.length + 2)}`,
  };

  for (let column = 0; column < columns.length; column += 1) {
    const title = sheet[XLSX.utils.encode_cell({ r: 0, c: column })];
    const header = sheet[XLSX.utils.encode_cell({ r: 1, c: column })];
    if (title)
      title.s = {
        font: { bold: true, sz: 16, color: { rgb: "FFFFFF" } },
        fill: { fgColor: { rgb: "7F0D12" } },
        alignment: { vertical: "center" },
      };
    if (header)
      header.s = {
        font: { bold: true, color: { rgb: "FFFFFF" } },
        fill: { fgColor: { rgb: "7F0D12" } },
        alignment: { vertical: "center", wrapText: true },
      };
  }
  sheet["!rows"] = [{ hpt: 28 }, { hpt: 24 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Warranty Report");
  return XLSX.write(workbook, {
    bookType: "xlsx",
    type: "array",
    compression: true,
  }) as ArrayBuffer;
}

export function downloadWarrantyReportXlsx(rows: WarrantyRow[]) {
  const file = new Blob([buildWarrantyReportXlsx(rows)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "assettrack-warranty-report.xlsx";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
