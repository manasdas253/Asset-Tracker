// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LabelSheetPreview } from "./LabelSheetPreview";
import { sheetLayout } from "@/lib/qrLabels";

afterEach(cleanup);
const records = Array.from({ length: 7 }, (_, index) => ({ asset: { assetId: `IIMS-${index + 1}`, name: `Asset ${index + 1}` }, qr: { qrDataUrl: "data:image/png;base64,AAAA" } }));

describe("label sheet preview", () => {
  it("shows one page with its labels and page number", () => {
    render(<LabelSheetPreview records={records} size="standard" layout={sheetLayout("standard", 18)} pageNumber={2} totalPages={3} totalLabels={43} />);
    expect(screen.getByLabelText("Label page 2 of 3")).toBeTruthy();
    expect(screen.getAllByRole("article")).toHaveLength(7);
    expect(screen.getByText("Page 2 of 3 · 43 labels")).toBeTruthy();
    const page = screen.getByLabelText("Label page 2 of 3") as HTMLElement;
    expect(page.style.width).toBe("210mm");
    expect(page.style.height).toBe("297mm");
  });

  it("uses a label-sized page with no page footer in label-printer mode", () => {
    render(<LabelSheetPreview records={records.slice(0, 1)} size="compact" layout={sheetLayout("compact", 1)} pageNumber={1} totalPages={7} totalLabels={7} />);
    const page = screen.getByLabelText("Label page 1 of 7") as HTMLElement;
    expect(page.style.width).toBe("35mm");
    expect(screen.queryByText(/Page 1 of 7 ·/)).toBeNull();
  });
});
