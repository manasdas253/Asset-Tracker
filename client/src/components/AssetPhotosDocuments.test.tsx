// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentProblem, formatBytes } from "@/lib/assetMedia";

const png = "data:image/png;base64,iVBORw0KGgo=";
let listData: any;
let comparisonData: any;
const { setReference, recordReview, useAsReference, mutation } = vi.hoisted(() => ({
  setReference: vi.fn(),
  recordReview: vi.fn(),
  useAsReference: vi.fn(),
  mutation: (mutate: any) => ({ useMutation: () => ({ mutate, isPending: false, error: null }) }),
}));

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ asset: { media: { list: { invalidate: vi.fn() }, comparison: { invalidate: vi.fn() }, document: { fetch: vi.fn() } }, byId: { invalidate: vi.fn() } } }),
    asset: {
      media: {
        list: { useQuery: () => ({ isLoading: false, isError: false, data: listData }) },
        comparison: { useQuery: () => ({ isLoading: false, isError: false, data: comparisonData }) },
        addPhoto: mutation(vi.fn()),
        uploadDocument: mutation(vi.fn()),
        setReference: mutation(setReference),
        recordPhotoReview: mutation(recordReview),
        useVerificationPhotoAsReference: mutation(useAsReference),
      },
    },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { AssetPhotosDocuments } from "./AssetPhotosDocuments";
import { PhotoComparisonReview } from "./PhotoComparisonReview";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const photo = { id: 11, name: "front.jpg", dataUrl: png, uploadedBy: "Admin", uploadedAt: "2026-12-01T10:00:00.000Z" };
const document = { id: 21, fileName: "invoice.pdf", category: "invoice", mimeType: "application/pdf", sizeBytes: 2048, uploadedBy: "Admin", uploadedAt: "2026-12-01T10:00:00.000Z" };

describe("Photos & Documents section", () => {
  it("lets an admin choose a reference from the asset's photos when none exists", () => {
    listData = { reference: null, photos: [photo], documents: [document], canManage: true };
    render(<AssetPhotosDocuments assetId={5} />);
    expect(screen.getByText("No reference photo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upload document" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take photo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Preview invoice.pdf" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use as reference" }));
    expect(setReference).toHaveBeenCalledWith({ assetId: 5, documentId: 11 });
  });

  it("shows view and download only, and no reference picker once a reference exists", () => {
    listData = { reference: { documentId: 11, name: "front.jpg", dataUrl: png, source: "registration", setBy: "Admin", setAt: "2026-12-01T10:00:00.000Z" }, photos: [photo], documents: [document], canManage: false };
    render(<AssetPhotosDocuments assetId={5} />);
    expect(screen.getByAltText("Reference photo")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upload document" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use as reference" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download invoice.pdf" })).toBeTruthy();
  });
});

describe("Photo comparison review", () => {
  const base = { verificationId: 7, verifiedAt: "2026-12-04 10:00", verifiedBy: "Verifier", asset: { id: 5, assetId: "AST-5", name: "Laptop", serialNumber: "SN-5" }, verificationPhotos: [{ id: 31, name: "v1.jpg", dataUrl: png }, { id: 32, name: "v2.jpg", dataUrl: png }], referenceFromThisVerification: false, reviewCount: 0 };

  it("shows no-reference guidance and needs explicit confirmation before using a verification photo", () => {
    comparisonData = { ...base, currentReference: null, review: null };
    render(<PhotoComparisonReview verificationId={7} />);
    expect(screen.getByText("No reference photo available")).toBeTruthy();
    expect(screen.getAllByText(/AST-5/).length).toBeGreaterThan(0);
    expect(screen.getByText(/SN-5$/)).toBeTruthy();
    const button = screen.getByRole("button", { name: "Use this verification photo as reference" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button);
    expect(useAsReference).toHaveBeenCalledWith({ verificationId: 7, verificationPhotoId: 31, assetConfirmed: true });
  });

  it("records a decision against the chosen photo and the current reference", () => {
    comparisonData = { ...base, currentReference: { documentId: 9, name: "ref.jpg", dataUrl: png, source: "registration", setBy: "Admin", setAt: "2026-12-01T10:00:00.000Z" }, review: null };
    render(<PhotoComparisonReview verificationId={7} />);
    fireEvent.click(screen.getByAltText("Verification photo 2"));
    fireEvent.click(screen.getByLabelText("Retake required"));
    fireEvent.change(screen.getByLabelText("Comment (optional)"), { target: { value: "Blurry" } });
    fireEvent.click(screen.getByRole("button", { name: "Save decision" }));
    expect(recordReview).toHaveBeenCalledWith({ verificationId: 7, verificationPhotoId: 32, referencePhotoId: 9, decision: "retake_required", comment: "Blurry" });
  });

  it("shows the originally compared photos and decision for a past review", () => {
    comparisonData = { ...base, currentReference: { documentId: 9, name: "ref.jpg", dataUrl: png, source: "verification", setBy: "Admin", setAt: "2026-12-05T10:00:00.000Z" }, review: { decision: "match", decisionLabel: "Match", comment: "Same unit", reviewedBy: "Admin", reviewedAt: "2026-12-04T11:00:00.000Z", referencePhoto: null, verificationPhoto: { id: 32, name: "v2.jpg", dataUrl: png } }, reviewCount: 1 };
    render(<PhotoComparisonReview verificationId={7} />);
    expect(screen.getByText("Admin decision: Match")).toBeTruthy();
    expect(screen.getByText("Same unit")).toBeTruthy();
    // The reference added later is not shown in place of what was compared.
    expect(screen.getByText("No reference photo available")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save decision" })).toBeNull();
  });
});

describe("document checks", () => {
  it("accepts supported files up to 10 MB", () => {
    expect(documentProblem({ name: "invoice.PDF", size: 1000 })).toBe("");
    expect(documentProblem({ name: "setup.exe", size: 1000 })).toMatch(/Choose a PDF/);
    expect(documentProblem({ name: "big.pdf", size: 11 * 1024 * 1024 })).toMatch(/10 MB/);
    expect(documentProblem({ name: "empty.pdf", size: 0 })).toMatch(/empty/);
    expect(formatBytes(2048)).toBe("2 KB");
  });
});
