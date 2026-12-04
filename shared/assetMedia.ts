// Photos & Documents for an asset, stored in the existing asset_documents /
// asset_events tables (no schema migration). Shared by server and client.

export const DOCUMENT_CATEGORIES = [
  ["invoice", "Invoice"],
  ["warranty", "Warranty"],
  ["service_report", "Service report"],
  ["other", "Other"],
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number][0];

export const PHOTO_DECISIONS = [
  ["match", "Match"],
  ["mismatch", "Mismatch"],
  ["retake_required", "Retake required"],
] as const;
export type PhotoDecision = (typeof PHOTO_DECISIONS)[number][0];
export const photoDecisionLabel = (value: string) =>
  PHOTO_DECISIONS.find(([key]) => key === value)?.[1] ?? value;

/** Marks asset_documents rows owned by Photos & Documents. */
export const MEDIA_PART_MIME = "application/x-asset-media-part";

/** Largest document accepted, before base64 encoding. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Allowed document extensions and the type they are served as. */
export const DOCUMENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
  csv: "text/csv",
};
export const DOCUMENT_ACCEPT = Object.keys(DOCUMENT_TYPES).map(ext => `.${ext}`).join(",");

export function documentExtension(fileName: string) {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  return match ? match[1].toLowerCase() : "";
}

/** Types a browser can show directly; others are downloaded. */
export function canPreview(mimeType: string) {
  return mimeType === "application/pdf" || mimeType.startsWith("image/") || mimeType === "text/plain";
}

export type MediaPhoto = { id: number; name: string; dataUrl: string; uploadedBy: string | null; uploadedAt: string };
export type MediaDocument = { id: number; fileName: string; category: DocumentCategory; mimeType: string; sizeBytes: number; uploadedBy: string | null; uploadedAt: string };
export type ReferencePhoto = { documentId: number; name: string; dataUrl: string; source: "registration" | "asset_photo" | "verification"; setBy: string | null; setAt: string };
