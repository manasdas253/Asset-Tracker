import React, { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { PHOTO_DECISIONS, type PhotoDecision } from "@shared/assetMedia";

type Photo = { id: number; name: string; dataUrl: string } | null;

function PhotoPane({ label, photo, empty }: { label: string; photo: Photo; empty: string }) {
  return <figure className="min-w-0 space-y-2">
    <figcaption className="text-[10px] font-black uppercase tracking-[0.1em] text-slate-500">{label}</figcaption>
    <div className="flex h-56 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 sm:h-72">
      {photo ? <a href={photo.dataUrl} download={photo.name} title={`Download ${photo.name}`} className="h-full w-full"><img src={photo.dataUrl} alt={label} className="h-full w-full object-contain" /></a> : <p className="p-4 text-center text-sm font-semibold text-slate-500">{empty}</p>}
    </div>
  </figure>;
}

const decisionTone: Record<string, string> = { match: "bg-emerald-50 text-emerald-800 border-emerald-200", mismatch: "bg-red-50 text-red-800 border-red-200", retake_required: "bg-amber-50 text-amber-800 border-amber-200" };

/**
 * Manual photo comparison for one verification record. The decision is kept
 * apart from the verification status and the existing location review.
 */
export function PhotoComparisonReview({ verificationId, onSaved }: { verificationId: number; onSaved?: () => void }) {
  const utils = trpc.useUtils();
  const comparison = trpc.asset.media.comparison.useQuery({ verificationId }, { retry: false });
  const refresh = () => { void utils.asset.media.comparison.invalidate({ verificationId }); onSaved?.(); };
  const record = trpc.asset.media.recordPhotoReview.useMutation({ onSuccess: () => { setEditing(false); setComment(""); setDecision(null); refresh(); } });
  const useAsReference = trpc.asset.media.useVerificationPhotoAsReference.useMutation({ onSuccess: () => { setConfirmed(false); refresh(); } });
  const [selected, setSelected] = useState<number | null>(null);
  const [decision, setDecision] = useState<PhotoDecision | null>(null);
  const [comment, setComment] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  if (comparison.isLoading) return <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500" role="status">Loading photo comparison…</div>;
  if (comparison.isError || !comparison.data) return <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">Photo comparison is unavailable.</div>;
  const data = comparison.data;
  const photos = data.verificationPhotos;
  const current = photos.find(photo => photo.id === selected) ?? photos[0] ?? null;
  const review = data.review;
  const showForm = Boolean(current) && (!review || editing);
  // A recorded review always shows the photos that were compared at the time.
  const leftPhoto = review && !editing ? review.referencePhoto : data.currentReference ? { id: data.currentReference.documentId, name: data.currentReference.name, dataUrl: data.currentReference.dataUrl } : null;
  const rightPhoto = review && !editing ? review.verificationPhoto : current;
  const error = record.error?.message ?? useAsReference.error?.message;

  return <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4" aria-label={`Photo comparison for ${data.asset.assetId}`}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-sm font-black text-slate-800">Photo comparison</h3>
      <p className="text-xs text-slate-500"><span className="font-bold text-slate-700">Asset ID:</span> {data.asset.assetId} · <span className="font-bold text-slate-700">Serial number:</span> {data.asset.serialNumber || "Not recorded"}</p>
    </div>
    <div className="mt-3 grid gap-4 sm:grid-cols-2">
      <PhotoPane label="Reference photo" photo={leftPhoto} empty="No reference photo available" />
      <PhotoPane label="Verification photo" photo={rightPhoto} empty="No verification photo submitted" />
    </div>
    {showForm && photos.length > 1 && <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Choose verification photo">
      {photos.map((photo, index) => <button key={photo.id} type="button" onClick={() => setSelected(photo.id)} aria-pressed={current?.id === photo.id} className={`h-14 w-14 overflow-hidden rounded-lg border-2 ${current?.id === photo.id ? "border-[#c5161d]" : "border-slate-200"}`} title={`Photo ${index + 1}`}><img src={photo.dataUrl} alt={`Verification photo ${index + 1}`} className="h-full w-full object-cover" /></button>)}
    </div>}

    {!data.currentReference && photos.length > 0 && <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
      <p>This asset has no reference photo. Continue verification using the asset tag or serial number. Once you have confirmed the asset, you can keep this verification photo as the reference for future checks.</p>
      <label className="mt-2 flex items-start gap-2 text-xs font-semibold"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} className="mt-0.5" />I confirmed this is the correct asset ({data.asset.assetId}{data.asset.serialNumber ? `, serial ${data.asset.serialNumber}` : ""}).</label>
      <Button type="button" size="sm" className="mt-2" disabled={!confirmed || !current || useAsReference.isPending} onClick={() => current && useAsReference.mutate({ verificationId, verificationPhotoId: current.id, assetConfirmed: true })}>{useAsReference.isPending ? "Saving…" : "Use this verification photo as reference"}</Button>
    </div>}
    {data.referenceFromThisVerification && <p className="mt-3 text-xs font-semibold text-emerald-700">The reference photo was set from this verification.</p>}

    {review && !editing && <div className={`mt-4 rounded-xl border p-3 text-sm ${decisionTone[review.decision] ?? ""}`}>
      <p className="font-black">Admin decision: {review.decisionLabel}</p>
      <p className="mt-1">{review.comment || "No comment."}</p>
      <p className="mt-1 text-xs opacity-80">Recorded by {review.reviewedBy ?? "an admin"} on {new Date(review.reviewedAt).toLocaleString()}{data.reviewCount > 1 ? ` · ${data.reviewCount} decisions recorded` : ""}</p>
      {current && <Button type="button" size="sm" variant="outline" className="mt-2 bg-white" onClick={() => setEditing(true)}>Record a new decision</Button>}
    </div>}

    {showForm && <form className="mt-4 space-y-3" onSubmit={event => { event.preventDefault(); if (!decision || !current) return; record.mutate({ verificationId, verificationPhotoId: current.id, referencePhotoId: data.currentReference?.documentId ?? null, decision, comment: comment.trim() || undefined }); }}>
      <fieldset className="flex flex-wrap gap-2"><legend className="mb-2 text-xs font-bold text-slate-600">Admin decision</legend>
        {PHOTO_DECISIONS.map(([value, label]) => <label key={value} className={`cursor-pointer rounded-xl border px-3 py-2 text-sm font-bold ${decision === value ? decisionTone[value] : "border-slate-200 bg-white text-slate-600"}`}><input type="radio" name={`photo-decision-${verificationId}`} value={value} checked={decision === value} onChange={() => setDecision(value)} className="sr-only" />{label}</label>)}
      </fieldset>
      <label className="block text-xs font-bold text-slate-600" htmlFor={`photo-comment-${verificationId}`}>Comment (optional)</label>
      <textarea id={`photo-comment-${verificationId}`} value={comment} maxLength={2000} onChange={event => setComment(event.target.value)} className="min-h-16 w-full rounded-xl border border-slate-200 p-2 text-sm" placeholder="What did you compare?" />
      <p className="text-[11px] text-slate-500">This records the photo comparison only. It does not change the verification status.</p>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!decision || record.isPending}>{record.isPending ? "Saving…" : "Save decision"}</Button>{editing && <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>}</div>
    </form>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </section>;
}
