import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { assetDocuments, assetEvents, assets, auditLogs } from "../drizzle/schema";
import { photoSchema, type VerificationRecord } from "../shared/physicalVerification";
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_TYPES,
  MEDIA_PART_MIME,
  MAX_DOCUMENT_BYTES,
  PHOTO_DECISIONS,
  documentExtension,
  photoDecisionLabel,
  type DocumentCategory,
  type MediaDocument,
  type MediaPhoto,
  type PhotoDecision,
  type ReferencePhoto,
} from "../shared/assetMedia";
import { adminProcedure, protectedProcedure, router } from "./_core/trpc";
import { requireDb } from "./_core/localAuth";
import { authorizeAssetAccess } from "./assetAuthorization";
import { checkPhotos } from "./physicalVerification";

/**
 * Photos & Documents reuse the existing tables, so no migration is needed:
 * - file content lives in asset_documents (photos: one data-URL row; documents:
 *   base64 split across rows that each fit the existing TEXT column),
 * - what a file is, who added it and the reference photo are append-only
 *   asset_events, with matching audit_logs entries.
 * Rows written here carry MEDIA_PART_MIME so the legacy link list skips them.
 */
const PART_CHARS = 60_000;

export const EVENT = {
  photo: "asset_photo_added",
  document: "asset_document_added",
  reference: "reference_photo_set",
  photoReview: "verification_photo_review",
} as const;

type Db = Awaited<ReturnType<typeof requireDb>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Reader = Pick<Db, "select">;

type PhotoMeta = { version: 1; documentId: number; fileName: string };
type DocumentMeta = { version: 1; documentId: number; partIds: number[]; fileName: string; category: DocumentCategory; mimeType: string; sizeBytes: number };
type ReferenceMeta = { version: 1; documentId: number; source: ReferencePhoto["source"]; verificationId?: number };
type PhotoReviewMeta = { version: 1; verificationId: number; decision: PhotoDecision; comment: string; referencePhotoId: number | null; verificationPhotoId: number };

function parse<T>(text: string | null): T | undefined {
  try {
    return text ? (JSON.parse(text) as T) : undefined;
  } catch {
    return undefined;
  }
}
const iso = (value: Date) => new Date(value).toISOString();

async function lockAsset(tx: Tx, assetId: number) {
  const [asset] = await tx.select().from(assets).where(eq(assets.id, assetId)).for("update");
  if (!asset) throw new TRPCError({ code: "NOT_FOUND", message: "Asset record not found." });
  return asset;
}

async function events(db: Reader, assetId: number, eventType: string) {
  return db.select().from(assetEvents).where(and(eq(assetEvents.assetId, assetId), eq(assetEvents.eventType, eventType))).orderBy(desc(assetEvents.id));
}

async function documentsById(db: Reader, assetId: number, ids: number[]) {
  if (!ids.length) return new Map<number, typeof assetDocuments.$inferSelect>();
  const rows = await db.select().from(assetDocuments).where(and(eq(assetDocuments.assetId, assetId), inArray(assetDocuments.id, ids)));
  return new Map(rows.map(row => [row.id, row]));
}

/** The asset's Reference Photo, or null. It is the first one ever set; later captures never replace it. */
export async function getReferencePhoto(db: Reader, assetId: number): Promise<ReferencePhoto | null> {
  const [event] = await events(db, assetId, EVENT.reference);
  const meta = parse<ReferenceMeta>(event?.metadata ?? null);
  if (!event || !meta) return null;
  const doc = (await documentsById(db, assetId, [meta.documentId])).get(meta.documentId);
  if (!doc) return null;
  return { documentId: doc.id, name: doc.fileName, dataUrl: doc.fileUrl, source: meta.source, setBy: event.actorName, setAt: iso(event.occurredAt) };
}

async function audit(tx: Tx, values: { assetId: number; action: string; entityId: number; actorName: string; afterData: unknown }) {
  await tx.insert(auditLogs).values({ assetId: values.assetId, action: values.action, entityType: "asset_event", entityId: values.entityId, actorName: values.actorName, afterData: JSON.stringify(values.afterData) });
}

/** Saves an already validated photo as an asset photo. */
export async function insertAssetPhoto(tx: Tx, assetId: number, photo: z.infer<typeof photoSchema>, actorName: string) {
  const result = await tx.insert(assetDocuments).values({ assetId, fileName: photo.name, fileUrl: photo.dataUrl, mimeType: MEDIA_PART_MIME, sizeBytes: Math.floor((photo.dataUrl.length * 3) / 4) });
  const documentId = Number(result[0].insertId);
  const meta: PhotoMeta = { version: 1, documentId, fileName: photo.name };
  const event = await tx.insert(assetEvents).values({ assetId, eventType: EVENT.photo, title: "Photo added", description: `${photo.name} was added to Photos & Documents.`, actorName, metadata: JSON.stringify(meta) });
  await audit(tx, { assetId, action: EVENT.photo, entityId: Number(event[0].insertId), actorName, afterData: meta });
  return documentId;
}

/** Sets the Reference Photo. Only allowed when the asset has none, so nothing is replaced silently. */
export async function setReferencePhoto(tx: Tx, assetId: number, documentId: number, source: ReferencePhoto["source"], actorName: string, verificationId?: number) {
  if (await getReferencePhoto(tx, assetId)) throw new TRPCError({ code: "CONFLICT", message: "This asset already has a reference photo." });
  const meta: ReferenceMeta = { version: 1, documentId, source, ...(verificationId ? { verificationId } : {}) };
  const sourceText = source === "registration" ? "at registration" : source === "verification" ? "from a physical verification photo" : "from the asset's photos";
  const event = await tx.insert(assetEvents).values({ assetId, eventType: EVENT.reference, title: "Reference photo set", description: `Reference photo set ${sourceText}.`, actorName, metadata: JSON.stringify(meta) });
  await audit(tx, { assetId, action: EVENT.reference, entityId: Number(event[0].insertId), actorName, afterData: meta });
}

function magicMatches(mimeType: string, bytes: Buffer) {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  switch (mimeType) {
    case "application/pdf": return bytes.toString("latin1", 0, 5) === "%PDF-";
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "image/webp": return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "application/msword":
    case "application/vnd.ms-excel": return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": return starts(0x50, 0x4b, 0x03, 0x04);
    case "text/plain":
    case "text/csv": return !bytes.subarray(0, 4096).includes(0);
    default: return false;
  }
}

const documentInput = z.object({
  assetId: z.number().int().positive(),
  fileName: z.string().trim().min(1).max(200),
  category: z.enum(DOCUMENT_CATEGORIES.map(([key]) => key) as [DocumentCategory, ...DocumentCategory[]]),
  dataBase64: z.string().min(4).max(Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, "Invalid file content."),
});

export function validateDocument(input: { fileName: string; dataBase64: string }) {
  const mimeType = DOCUMENT_TYPES[documentExtension(input.fileName)];
  if (!mimeType) throw new TRPCError({ code: "BAD_REQUEST", message: "Upload a PDF, image, Word, Excel, text or CSV file." });
  const bytes = Buffer.from(input.dataBase64, "base64");
  if (!bytes.length) throw new TRPCError({ code: "BAD_REQUEST", message: "This file is empty." });
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new TRPCError({ code: "BAD_REQUEST", message: "Documents can be up to 10 MB." });
  if (!magicMatches(mimeType, bytes)) throw new TRPCError({ code: "BAD_REQUEST", message: "The file content does not match its type." });
  return { mimeType, sizeBytes: bytes.length };
}

const decisionSchema = z.enum(PHOTO_DECISIONS.map(([key]) => key) as [PhotoDecision, ...PhotoDecision[]]);

async function verificationOrThrow(db: Reader, verificationId: number) {
  const [event] = await db.select().from(assetEvents).where(and(eq(assetEvents.id, verificationId), eq(assetEvents.eventType, "physical_verification"))).limit(1);
  const record = parse<VerificationRecord>(event?.metadata ?? null);
  if (!event || !record) throw new TRPCError({ code: "NOT_FOUND", message: "Verification record not found." });
  return { event, record, assetId: event.assetId };
}

const photoOf = (doc: typeof assetDocuments.$inferSelect | undefined) => (doc ? { id: doc.id, name: doc.fileName, dataUrl: doc.fileUrl } : null);

export const assetMediaRouter = router({
  /** Admins, and employees granted this asset, can view; only admins can change. */
  list: protectedProcedure.input(z.object({ assetId: z.number().int().positive() })).query(async ({ input, ctx }) => {
    await authorizeAssetAccess(ctx, input.assetId);
    const db = await requireDb();
    const [photoEvents, documentEvents, reference] = await Promise.all([events(db, input.assetId, EVENT.photo), events(db, input.assetId, EVENT.document), getReferencePhoto(db, input.assetId)]);
    const photoMetas = photoEvents.slice(0, 60).flatMap(event => {
      const meta = parse<PhotoMeta>(event.metadata);
      return meta ? [{ event, meta }] : [];
    });
    const photoDocs = await documentsById(db, input.assetId, photoMetas.map(item => item.meta.documentId));
    const photos: MediaPhoto[] = photoMetas.flatMap(({ event, meta }) => {
      const doc = photoDocs.get(meta.documentId);
      return doc ? [{ id: doc.id, name: doc.fileName, dataUrl: doc.fileUrl, uploadedBy: event.actorName, uploadedAt: iso(event.occurredAt) }] : [];
    });
    const documents: MediaDocument[] = documentEvents.flatMap(event => {
      const meta = parse<DocumentMeta>(event.metadata);
      return meta ? [{ id: meta.documentId, fileName: meta.fileName, category: meta.category, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes, uploadedBy: event.actorName, uploadedAt: iso(event.occurredAt) }] : [];
    });
    return { reference, photos, documents, canManage: ctx.user.role === "admin" };
  }),
  /** File content for preview or download, rebuilt from its stored parts. */
  document: protectedProcedure.input(z.object({ assetId: z.number().int().positive(), documentId: z.number().int().positive() })).query(async ({ input, ctx }) => {
    await authorizeAssetAccess(ctx, input.assetId);
    const db = await requireDb();
    const meta = (await events(db, input.assetId, EVENT.document)).map(event => parse<DocumentMeta>(event.metadata)).find(item => item?.documentId === input.documentId);
    if (!meta) throw new TRPCError({ code: "NOT_FOUND", message: "Document not found." });
    const parts = await documentsById(db, input.assetId, meta.partIds);
    if (parts.size !== meta.partIds.length) throw new TRPCError({ code: "NOT_FOUND", message: "Document content is incomplete." });
    return { fileName: meta.fileName, mimeType: meta.mimeType, dataBase64: meta.partIds.map(id => parts.get(id)!.fileUrl).join("") };
  }),
  addPhoto: adminProcedure.input(z.object({ assetId: z.number().int().positive(), photo: photoSchema })).mutation(async ({ input, ctx }) => {
    checkPhotos([input.photo]);
    const db = await requireDb();
    return db.transaction(async tx => {
      await lockAsset(tx, input.assetId);
      return { id: await insertAssetPhoto(tx, input.assetId, input.photo, ctx.user.name) };
    });
  }),
  uploadDocument: adminProcedure.input(documentInput).mutation(async ({ input, ctx }) => {
    const { mimeType, sizeBytes } = validateDocument(input);
    const db = await requireDb();
    return db.transaction(async tx => {
      await lockAsset(tx, input.assetId);
      const partIds: number[] = [];
      for (let start = 0, part = 1; start < input.dataBase64.length; start += PART_CHARS, part += 1) {
        const result = await tx.insert(assetDocuments).values({ assetId: input.assetId, fileName: part === 1 ? input.fileName : `${input.fileName} (part ${part})`, fileUrl: input.dataBase64.slice(start, start + PART_CHARS), mimeType: MEDIA_PART_MIME, sizeBytes: part === 1 ? sizeBytes : null });
        partIds.push(Number(result[0].insertId));
      }
      const meta: DocumentMeta = { version: 1, documentId: partIds[0], partIds, fileName: input.fileName, category: input.category, mimeType, sizeBytes };
      const label = DOCUMENT_CATEGORIES.find(([key]) => key === input.category)?.[1] ?? "Document";
      const event = await tx.insert(assetEvents).values({ assetId: input.assetId, eventType: EVENT.document, title: `${label} uploaded`, description: `${input.fileName} was added to Photos & Documents.`, actorName: ctx.user.name, metadata: JSON.stringify(meta) });
      await audit(tx, { assetId: input.assetId, action: EVENT.document, entityId: Number(event[0].insertId), actorName: ctx.user.name, afterData: { ...meta, partIds: undefined, parts: partIds.length } });
      return { id: partIds[0] };
    });
  }),
  /** Choose a Reference Photo from the asset's photos when it has none. */
  setReference: adminProcedure.input(z.object({ assetId: z.number().int().positive(), documentId: z.number().int().positive() })).mutation(async ({ input, ctx }) => {
    const db = await requireDb();
    await db.transaction(async tx => {
      await lockAsset(tx, input.assetId);
      const isAssetPhoto = (await events(tx, input.assetId, EVENT.photo)).some(event => parse<PhotoMeta>(event.metadata)?.documentId === input.documentId);
      if (!isAssetPhoto) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose one of this asset's photos." });
      await setReferencePhoto(tx, input.assetId, input.documentId, "asset_photo", ctx.user.name);
    });
  }),
  /** Admin review: reference vs verification photo, as compared at the time of the decision. */
  comparison: adminProcedure.input(z.object({ verificationId: z.number().int().positive() })).query(async ({ input }) => {
    const db = await requireDb();
    const { event, record, assetId } = await verificationOrThrow(db, input.verificationId);
    const [asset] = await db.select({ id: assets.id, assetId: assets.assetId, name: assets.name, serialNumber: assets.serialNumber }).from(assets).where(eq(assets.id, assetId)).limit(1);
    if (!asset) throw new TRPCError({ code: "NOT_FOUND", message: "Asset record not found." });
    const reviews = (await events(db, assetId, EVENT.photoReview)).flatMap(item => {
      const meta = parse<PhotoReviewMeta>(item.metadata);
      return meta?.verificationId === input.verificationId ? [{ item, meta }] : [];
    });
    const latest = reviews[0];
    const reference = await getReferencePhoto(db, assetId);
    const docs = await documentsById(db, assetId, [...record.photoIds, ...(latest ? [latest.meta.verificationPhotoId, ...(latest.meta.referencePhotoId ? [latest.meta.referencePhotoId] : [])] : [])]);
    return {
      verificationId: event.id,
      verifiedAt: `${record.date} ${record.time}`,
      verifiedBy: record.employeeName,
      asset,
      verificationPhotos: record.photoIds.flatMap(id => photoOf(docs.get(id)) ?? []),
      currentReference: reference,
      referenceFromThisVerification: Boolean(reference && record.photoIds.includes(reference.documentId)),
      review: latest
        ? {
            decision: latest.meta.decision,
            decisionLabel: photoDecisionLabel(latest.meta.decision),
            comment: latest.meta.comment,
            reviewedBy: latest.item.actorName,
            reviewedAt: iso(latest.item.occurredAt),
            referencePhoto: latest.meta.referencePhotoId ? photoOf(docs.get(latest.meta.referencePhotoId)) : null,
            verificationPhoto: photoOf(docs.get(latest.meta.verificationPhotoId)),
          }
        : null,
      reviewCount: reviews.length,
    };
  }),
  /** Records Match / Mismatch / Retake required. Does not change the verification status or its review. */
  recordPhotoReview: adminProcedure
    .input(z.object({ verificationId: z.number().int().positive(), verificationPhotoId: z.number().int().positive(), referencePhotoId: z.number().int().positive().nullable(), decision: decisionSchema, comment: z.string().trim().max(2000).optional() }))
    .mutation(async ({ input, ctx }) => {
      const db = await requireDb();
      await db.transaction(async tx => {
        const { record, assetId } = await verificationOrThrow(tx, input.verificationId);
        await lockAsset(tx, assetId);
        if (!record.photoIds.includes(input.verificationPhotoId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a photo from this verification." });
        const reference = await getReferencePhoto(tx, assetId);
        if ((reference?.documentId ?? null) !== input.referencePhotoId) throw new TRPCError({ code: "CONFLICT", message: "The reference photo changed. Reload and review again." });
        const meta: PhotoReviewMeta = { version: 1, verificationId: input.verificationId, decision: input.decision, comment: input.comment ?? "", referencePhotoId: input.referencePhotoId, verificationPhotoId: input.verificationPhotoId };
        const event = await tx.insert(assetEvents).values({ assetId, eventType: EVENT.photoReview, title: `Photo comparison: ${photoDecisionLabel(input.decision)}`, description: input.comment || null, actorName: ctx.user.name, metadata: JSON.stringify(meta) });
        await audit(tx, { assetId, action: EVENT.photoReview, entityId: Number(event[0].insertId), actorName: ctx.user.name, afterData: meta });
      });
    }),
  /** Explicit admin action, only when the asset has no reference photo. */
  useVerificationPhotoAsReference: adminProcedure
    .input(z.object({ verificationId: z.number().int().positive(), verificationPhotoId: z.number().int().positive(), assetConfirmed: z.literal(true) }))
    .mutation(async ({ input, ctx }) => {
      const db = await requireDb();
      await db.transaction(async tx => {
        const { record, assetId } = await verificationOrThrow(tx, input.verificationId);
        await lockAsset(tx, assetId);
        if (!record.photoIds.includes(input.verificationPhotoId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a photo from this verification." });
        await setReferencePhoto(tx, assetId, input.verificationPhotoId, "verification", ctx.user.name, input.verificationId);
      });
    }),
});
