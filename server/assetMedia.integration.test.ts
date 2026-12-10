import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { appRouter } from "./routers";
import { requireDb } from "./_core/localAuth";
import type { TrpcContext } from "./_core/context";
import { appSettings, assetDocuments, assetEvents, assets, auditLogs, authAccounts, employeeAssetPermissions, notificationEvents, qrCodes, securityAuditLogs } from "../drizzle/schema";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const photo = (name: string) => ({ name, dataUrl: png });
// A 150 KB PDF needs several stored parts, which proves the reassembly.
const pdfBytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(Array.from({ length: 150_000 }, (_, index) => (index * 31 + 7) % 256))]);

function context(id: number, role: "admin" | "employee"): TrpcContext {
  return { user: { id, employeeId: `LOGIN-${id}`, name: role === "admin" ? "Review Admin" : "Field Employee", employeeRecordId: null, mustChangePassword: false, role, email: null }, req: { headers: {} } as TrpcContext["req"], res: {} as TrpcContext["res"] };
}

describe.skipIf(!process.env.MEDIA_TEST_DATABASE_URL)("Photos & Documents with disposable MySQL", () => {
  let db: Awaited<ReturnType<typeof requireDb>>;
  let adminId: number;
  let employeeId: number;
  let admin: ReturnType<typeof appRouter.createCaller>;
  let employee: ReturnType<typeof appRouter.createCaller>;

  beforeAll(async () => {
    const url = new URL(process.env.MEDIA_TEST_DATABASE_URL!);
    if (!/^\/asset_tracker_media_test_\d+$/.test(url.pathname) || process.env.DATABASE_URL !== url.toString()) throw new Error("Use the disposable media integration runner.");
    db = await requireDb();
  });

  beforeEach(async () => {
    for (const table of [employeeAssetPermissions, securityAuditLogs, assetEvents, auditLogs, assetDocuments, notificationEvents, qrCodes, appSettings, assets, authAccounts]) await db.delete(table);
    adminId = Number((await db.insert(authAccounts).values({ loginId: "ADMIN-M", name: "Review Admin", role: "admin", passwordHash: "x", mustChangePassword: 0 }))[0].insertId);
    employeeId = Number((await db.insert(authAccounts).values({ loginId: "EMP-M", name: "Field Employee", role: "employee", passwordHash: "x", mustChangePassword: 0 }))[0].insertId);
    admin = appRouter.createCaller(context(adminId, "admin"));
    employee = appRouter.createCaller(context(employeeId, "employee"));
  });

  async function verify(token: string) {
    return admin.asset.verification.submit({ token, employeeName: "Verifier", employeeCode: "V-1", date: "2026-12-04", time: "10:00", location: "Store", condition: "good", photos: [photo("verify-1.jpg"), photo("verify-2.jpg")] });
  }

  it("registers with and without a photo; only a provided photo becomes the reference", async () => {
    const plain = await admin.asset.create({ assetId: "MEDIA-NO-PHOTO", name: "No photo asset", purchaseCost: "500", locationName: "HQ" });
    expect(plain.photoSaved).toBeNull();
    expect(await admin.asset.media.list({ assetId: plain.id })).toMatchObject({ reference: null, photos: [], documents: [] });

    const withPhoto = await admin.asset.create({ assetId: "MEDIA-PHOTO", name: "Photo asset", referencePhoto: photo("front.jpg"), purchaseCost: "500", locationName: "HQ" });
    expect(withPhoto.photoSaved).toBe(true);
    const media = await admin.asset.media.list({ assetId: withPhoto.id });
    expect(media.reference).toMatchObject({ name: "front.jpg", dataUrl: png, source: "registration", setBy: "Review Admin" });
    expect(media.photos.map(item => item.id)).toEqual([media.reference!.documentId]);

    await expect(admin.asset.create({ assetId: "MEDIA-BAD", name: "Bad photo", purchaseCost: "500", locationName: "HQ", referencePhoto: { name: "x.jpg", dataUrl: "data:image/jpeg;base64,AAAA" } })).rejects.toThrow("Invalid photo content");
    expect(await db.select().from(assets).where(eq(assets.assetId, "MEDIA-BAD"))).toHaveLength(0);
  });

  it("adds photos and documents to an asset registered before this change, keeping its old attachments", async () => {
    const legacyId = Number((await db.insert(assets).values({ assetId: "LEGACY-1", name: "Legacy asset", status: "available", condition: "good" }))[0].insertId);
    await db.insert(assetDocuments).values({ assetId: legacyId, fileName: "Old manual", fileUrl: "https://files.example/manual.pdf" });
    const before = (await admin.asset.byId({ id: legacyId }))!.documents;

    const { id: photoId } = await admin.asset.media.addPhoto({ assetId: legacyId, photo: photo("side.jpg") });
    const { id: documentId } = await admin.asset.media.uploadDocument({ assetId: legacyId, fileName: "invoice-2026.pdf", category: "invoice", dataBase64: pdfBytes.toString("base64") });
    const media = await admin.asset.media.list({ assetId: legacyId });
    expect(media.reference).toBeNull();
    expect(media.photos).toMatchObject([{ id: photoId, name: "side.jpg" }]);
    expect(media.documents).toMatchObject([{ id: documentId, fileName: "invoice-2026.pdf", category: "invoice", mimeType: "application/pdf", sizeBytes: pdfBytes.length, uploadedBy: "Review Admin" }]);
    const file = await admin.asset.media.document({ assetId: legacyId, documentId });
    expect(Buffer.from(file.dataBase64, "base64").equals(pdfBytes)).toBe(true);
    expect((await db.select().from(assetDocuments).where(eq(assetDocuments.assetId, legacyId))).length).toBeGreaterThan(4);
    // The legacy link list is unchanged: new photo/document parts are not mixed into it.
    expect((await admin.asset.byId({ id: legacyId }))!.documents).toEqual(before);

    // Choosing a reference only works when there is none, and only from this asset's photos.
    await expect(admin.asset.media.setReference({ assetId: legacyId, documentId })).rejects.toThrow("Choose one of this asset's photos");
    await admin.asset.media.setReference({ assetId: legacyId, documentId: photoId });
    expect((await admin.asset.media.list({ assetId: legacyId })).reference).toMatchObject({ documentId: photoId, source: "asset_photo" });
    await expect(admin.asset.media.setReference({ assetId: legacyId, documentId: photoId })).rejects.toThrow("already has a reference photo");
  });

  it("rejects files whose type or content is wrong", async () => {
    const { id } = await admin.asset.create({ assetId: "MEDIA-FILES", name: "File checks", purchaseCost: "500", locationName: "HQ" });
    await expect(admin.asset.media.uploadDocument({ assetId: id, fileName: "fake.pdf", category: "other", dataBase64: Buffer.from("not a pdf").toString("base64") })).rejects.toThrow("does not match its type");
    await expect(admin.asset.media.uploadDocument({ assetId: id, fileName: "tool.exe", category: "other", dataBase64: Buffer.from("MZ....").toString("base64") })).rejects.toThrow("Upload a PDF");
    expect((await admin.asset.media.list({ assetId: id })).documents).toEqual([]);
  });

  it("limits viewing to granted employees and changes to admins", async () => {
    const { id } = await admin.asset.create({ assetId: "MEDIA-PERM", name: "Permission asset", referencePhoto: photo("p.jpg"), purchaseCost: "500", locationName: "HQ" });
    const { id: documentId } = await admin.asset.media.uploadDocument({ assetId: id, fileName: "warranty.pdf", category: "warranty", dataBase64: pdfBytes.subarray(0, 2000).toString("base64") });
    await expect(employee.asset.media.list({ assetId: id })).rejects.toThrow();
    await expect(employee.asset.media.document({ assetId: id, documentId })).rejects.toThrow();
    await db.insert(employeeAssetPermissions).values({ accountId: employeeId, assetId: id, grantedBy: adminId });
    const seen = await employee.asset.media.list({ assetId: id });
    expect(seen.canManage).toBe(false);
    expect(seen.reference?.name).toBe("p.jpg");
    expect((await employee.asset.media.document({ assetId: id, documentId })).fileName).toBe("warranty.pdf");
    await expect(employee.asset.media.addPhoto({ assetId: id, photo: photo("e.jpg") })).rejects.toThrow();
    await expect(employee.asset.media.uploadDocument({ assetId: id, fileName: "e.pdf", category: "other", dataBase64: pdfBytes.subarray(0, 100).toString("base64") })).rejects.toThrow();
    await expect(employee.asset.media.comparison({ verificationId: 1 })).rejects.toThrow();
  });

  it("compares verification photos with the reference without touching the verification status", async () => {
    const { id, qr } = await admin.asset.create({ assetId: "MEDIA-VERIFY", name: "Verified asset", serialNumber: "SER-77", locationName: "Store", referencePhoto: photo("ref.jpg"), purchaseCost: "500" });
    const reference = (await admin.asset.media.list({ assetId: id })).reference!;
    const { id: verificationId, status } = await verify(qr.token);
    expect(status).toBe("Verified");
    const reportBefore = (await admin.asset.verification.report()).rows.find(row => row.id === verificationId)!;

    const comparison = await admin.asset.media.comparison({ verificationId });
    expect(comparison.asset).toMatchObject({ assetId: "MEDIA-VERIFY", serialNumber: "SER-77" });
    expect(comparison.currentReference?.documentId).toBe(reference.documentId);
    expect(comparison.verificationPhotos).toHaveLength(2);
    expect(comparison.review).toBeNull();
    // Capturing verification photos never replaces the reference.
    expect((await admin.asset.media.list({ assetId: id })).reference?.documentId).toBe(reference.documentId);

    const chosen = comparison.verificationPhotos[1].id;
    await admin.asset.media.recordPhotoReview({ verificationId, verificationPhotoId: chosen, referencePhotoId: reference.documentId, decision: "mismatch", comment: "Different casing colour" });
    const reopened = await admin.asset.media.comparison({ verificationId });
    expect(reopened.review).toMatchObject({ decision: "mismatch", decisionLabel: "Mismatch", comment: "Different casing colour", reviewedBy: "Review Admin", referencePhoto: { id: reference.documentId }, verificationPhoto: { id: chosen } });

    const reportAfter = (await admin.asset.verification.report()).rows.find(row => row.id === verificationId)!;
    expect(reportAfter.status).toBe(reportBefore.status);
    expect(reportAfter.review).toBe(reportBefore.review);
    expect(reportAfter.photoReview).toBe("Mismatch");

    // A stale reference is refused, and a photo from another record is rejected.
    await expect(admin.asset.media.recordPhotoReview({ verificationId, verificationPhotoId: chosen, referencePhotoId: null, decision: "match" })).rejects.toThrow("reference photo changed");
    await expect(admin.asset.media.recordPhotoReview({ verificationId, verificationPhotoId: reference.documentId, referencePhotoId: reference.documentId, decision: "match" })).rejects.toThrow("Choose a photo from this verification");
    // There is already a reference, so the verification photo cannot replace it.
    await expect(admin.asset.media.useVerificationPhotoAsReference({ verificationId, verificationPhotoId: chosen, assetConfirmed: true })).rejects.toThrow("already has a reference photo");
  });

  it("continues without a reference, then keeps the original comparison after an explicit reference is set", async () => {
    const { id, qr } = await admin.asset.create({ assetId: "MEDIA-NOREF", name: "No reference asset", serialNumber: "SER-9", locationName: "Elsewhere", purchaseCost: "500" });
    const { id: verificationId, status } = await verify(qr.token);
    expect(status).toBe("Flagged");
    const comparison = await admin.asset.media.comparison({ verificationId });
    expect(comparison.currentReference).toBeNull();
    const verificationPhoto = comparison.verificationPhotos[0].id;
    await admin.asset.media.recordPhotoReview({ verificationId, verificationPhotoId: verificationPhoto, referencePhotoId: null, decision: "retake_required" });

    // The existing location review / approval still works and is separate.
    await admin.asset.verification.review({ id: verificationId, notes: "Moved to Elsewhere, approved" });
    const row = (await admin.asset.verification.report()).rows.find(item => item.id === verificationId)!;
    expect(row).toMatchObject({ status: "Flagged", review: "Moved to Elsewhere, approved", photoReview: "Retake required" });

    await expect(admin.asset.media.useVerificationPhotoAsReference({ verificationId, verificationPhotoId: verificationPhoto, assetConfirmed: false as never })).rejects.toThrow();
    await admin.asset.media.useVerificationPhotoAsReference({ verificationId, verificationPhotoId: verificationPhoto, assetConfirmed: true });
    const media = await admin.asset.media.list({ assetId: id });
    expect(media.reference).toMatchObject({ documentId: verificationPhoto, source: "verification" });

    const reopened = await admin.asset.media.comparison({ verificationId });
    expect(reopened.review).toMatchObject({ decision: "retake_required", referencePhoto: null, verificationPhoto: { id: verificationPhoto } });
    expect(reopened.referenceFromThisVerification).toBe(true);

    // A later verification still does not change the reference.
    await verify(qr.token);
    expect((await admin.asset.media.list({ assetId: id })).reference?.documentId).toBe(verificationPhoto);
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.assetId, id));
    expect(audit.map(item => item.action)).toEqual(expect.arrayContaining(["verification_photo_review", "reference_photo_set", "verification_review", "physical_verification"]));
  });

  it("keeps bulk import and editing working", async () => {
    const result = await admin.asset.bulkCreate({ fileName: "assets.csv", rows: [{ rowNumber: 2, row: { assetId: "BULK-M-1", name: "Bulk asset", purchaseCost: "500", locationName: "HQ" } }] });
    expect(result).toMatchObject({ successfulRows: 1, failedRows: 0 });
    const [row] = await db.select().from(assets).where(eq(assets.assetId, "BULK-M-1"));
    expect((await admin.asset.media.list({ assetId: row.id })).reference).toBeNull();
    await admin.asset.update({ id: row.id, changes: { name: "Bulk asset renamed", notes: "edited" } });
    const [after] = await db.select().from(assets).where(eq(assets.id, row.id));
    expect(after).toMatchObject({ name: "Bulk asset renamed", notes: "edited" });
  });
});
