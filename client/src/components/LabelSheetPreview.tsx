import React, { useEffect, useRef, useState } from "react";
import { LabelSheetPage, qrLabelSheetStyles, type LabelRecord, type LabelSize, type SheetLayout } from "@/lib/qrLabels";

const PX_PER_MM = 96 / 25.4;

/**
 * Shows one printable page exactly as it will print, scaled to fit the screen width.
 * The page itself is laid out in millimetres; only the on-screen zoom changes.
 */
export function LabelSheetPreview({ records, size, layout, pageNumber, totalPages, totalLabels }: { records: LabelRecord[]; size: LabelSize; layout: SheetLayout; pageNumber: number; totalPages: number; totalLabels: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const measure = () => setAvailable(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const pageWidth = layout.pageWidth * PX_PER_MM;
  const pageHeight = layout.pageHeight * PX_PER_MM;
  // Fit the width; label-printer pages (one small label) may be enlarged up to 3x for readability.
  const scale = available > 0 ? Math.min(available / pageWidth, layout.mode === "roll" ? 3 : 1) : 1;
  return (
    <div ref={holder} className="w-full" data-testid="label-sheet-preview">
      <style>{qrLabelSheetStyles}</style>
      <div className="mx-auto overflow-hidden rounded-md shadow-[0_6px_24px_rgba(20,24,27,0.16)] ring-1 ring-slate-200" style={{ width: pageWidth * scale, height: pageHeight * scale }}>
        <div style={{ width: pageWidth, height: pageHeight, transform: `scale(${scale})`, transformOrigin: "top left" }}>
          <LabelSheetPage records={records} size={size} layout={layout} pageNumber={pageNumber} totalPages={totalPages} totalLabels={totalLabels} />
        </div>
      </div>
    </div>
  );
}
