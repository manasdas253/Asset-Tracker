import React, { useRef, useState } from "react";
import { Camera, Download, Eye, FileText, ImagePlus, Star, Upload } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { preparePhoto, type UploadedPhoto } from "@/components/VerificationPhotos";
import { base64ToBlob, documentProblem, downloadUrl, formatBytes, readFileBase64 } from "@/lib/assetMedia";
import { DOCUMENT_ACCEPT, DOCUMENT_CATEGORIES, canPreview, type DocumentCategory } from "@shared/assetMedia";

const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";
const formatWhen = (value: string) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Take a photo with the device camera (where supported) or upload one.
 * Photos go through the same compression as physical verification photos.
 */
export function PhotoPicker({ onPhoto, disabled, idPrefix }: { onPhoto: (photo: UploadedPhoto) => void; disabled?: boolean; idPrefix: string }) {
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      onPhoto(await preparePhoto(file));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read this photo.");
    } finally {
      setBusy(false);
    }
  };
  return <div className="flex flex-wrap gap-2">
    <input ref={camera} id={`${idPrefix}-camera`} aria-label="Take photo" type="file" accept={PHOTO_ACCEPT} capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={pick} />
    <input ref={upload} id={`${idPrefix}-upload`} aria-label="Upload photo" type="file" accept={PHOTO_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={pick} />
    <Button type="button" variant="outline" disabled={disabled || busy} onClick={() => camera.current?.click()} className="rounded-xl border-slate-200 bg-white"><Camera className="mr-2 h-4 w-4" />Take photo</Button>
    <Button type="button" variant="outline" disabled={disabled || busy} onClick={() => upload.current?.click()} className="rounded-xl border-slate-200 bg-white"><ImagePlus className="mr-2 h-4 w-4" />{busy ? "Preparing…" : "Upload photo"}</Button>
  </div>;
}

export function AssetPhotosDocuments({ assetId, readOnly = false }: { assetId: number; readOnly?: boolean }) {
  const utils = trpc.useUtils();
  const media = trpc.asset.media.list.useQuery({ assetId }, { retry: false });
  const refresh = () => { void utils.asset.media.list.invalidate({ assetId }); void utils.asset.byId.invalidate({ id: assetId }); };
  const addPhoto = trpc.asset.media.addPhoto.useMutation({ onSuccess: () => { toast.success("Photo added"); refresh(); }, onError: error => toast.error(error.message) });
  const uploadDocument = trpc.asset.media.uploadDocument.useMutation({ onSuccess: () => { toast.success("Document uploaded"); setCategory("invoice"); refresh(); }, onError: error => toast.error(error.message) });
  const setReference = trpc.asset.media.setReference.useMutation({ onSuccess: () => { toast.success("Reference photo set"); refresh(); }, onError: error => toast.error(error.message) });
  const [category, setCategory] = useState<DocumentCategory>("invoice");
  const [reading, setReading] = useState(false);
  const [opening, setOpening] = useState<number | null>(null);
  const documentInput = useRef<HTMLInputElement>(null);

  if (media.isLoading) return <Card className="rounded-[22px] border-slate-200/80"><CardContent className="p-6 text-sm text-slate-500" role="status">Loading photos and documents…</CardContent></Card>;
  if (media.isError || !media.data) return <Card className="rounded-[22px] border-slate-200/80"><CardContent className="p-6 text-sm text-slate-500">Photos and documents are not available for your account.</CardContent></Card>;
  const { reference, photos, documents } = media.data;
  const canManage = media.data.canManage && !readOnly;

  const chooseDocument = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const problem = documentProblem(file);
    if (problem) return void toast.error(problem);
    setReading(true);
    try {
      uploadDocument.mutate({ assetId, fileName: file.name, category, dataBase64: await readFileBase64(file) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read this file.");
    } finally {
      setReading(false);
    }
  };

  const openDocument = async (documentId: number, preview: boolean) => {
    // Open the tab before the request so the browser does not treat it as a pop-up.
    const tab = preview ? window.open("", "_blank") : null;
    setOpening(documentId);
    try {
      const file = await utils.asset.media.document.fetch({ assetId, documentId });
      const url = URL.createObjectURL(base64ToBlob(file.dataBase64, file.mimeType));
      if (tab) tab.location.href = url;
      else downloadUrl(url, file.fileName);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      tab?.close();
      toast.error(error instanceof Error ? error.message : "Could not open this document.");
    } finally {
      setOpening(null);
    }
  };

  return <Card className="rounded-[22px] border-slate-200/80" aria-labelledby="photos-documents-title">
    <CardHeader className="px-6 pb-2 pt-5"><CardTitle id="photos-documents-title" className="text-base font-black">Photos &amp; Documents</CardTitle><p className="mt-1 text-xs text-slate-400">Reference photo, asset photos, and files such as invoices, warranties and service reports.</p></CardHeader>
    <CardContent className="space-y-6 px-6 pb-6">
      <section aria-label="Reference photo" className="grid gap-4 sm:grid-cols-[200px_1fr]">
        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
          {reference ? <img src={reference.dataUrl} alt="Reference photo" className="h-full w-full object-contain" /> : <p className="p-4 text-center text-xs font-semibold text-slate-400">No reference photo</p>}
        </div>
        <div className="text-sm">
          <p className="text-[10px] font-black uppercase tracking-[0.1em] text-slate-400">Reference photo</p>
          {reference
            ? <p className="mt-1 text-slate-600">Set {reference.source === "registration" ? "at registration" : reference.source === "verification" ? "from a verification photo" : "from the asset's photos"}{reference.setBy ? ` by ${reference.setBy}` : ""} on {formatWhen(reference.setAt)}. Used to compare future physical verification photos.</p>
            : <p className="mt-1 text-slate-600">No reference photo yet. {canManage ? (photos.length ? "Choose one of the photos below with “Use as reference”." : "Add a photo below, then choose it as the reference.") : ""}</p>}
        </div>
      </section>

      <section aria-label="Photos" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-sm font-black text-slate-800">Photos <span className="font-semibold text-slate-400">({photos.length})</span></h3>{canManage && <PhotoPicker idPrefix={`asset-${assetId}-photo`} disabled={addPhoto.isPending} onPhoto={photo => addPhoto.mutate({ assetId, photo })} />}</div>
        {photos.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{photos.map(photo => <figure key={photo.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <a href={photo.dataUrl} download={photo.name} title={`Download ${photo.name}`}><img src={photo.dataUrl} alt={photo.name} className="aspect-square w-full bg-slate-50 object-cover" /></a>
          <figcaption className="space-y-1 p-2 text-[11px] text-slate-500"><p className="truncate font-bold text-slate-700">{photo.name}</p><p>{formatWhen(photo.uploadedAt)}</p>
            {reference?.documentId === photo.id && <p className="inline-flex items-center gap-1 font-bold text-emerald-700"><Star className="h-3 w-3" />Reference</p>}
            {canManage && !reference && <Button type="button" size="sm" variant="outline" disabled={setReference.isPending} onClick={() => setReference.mutate({ assetId, documentId: photo.id })} className="h-7 w-full rounded-lg text-[11px]">Use as reference</Button>}
          </figcaption>
        </figure>)}</div> : <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No photos added yet.</p>}
      </section>

      <section aria-label="Documents" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-sm font-black text-slate-800">Documents <span className="font-semibold text-slate-400">({documents.length})</span></h3>
          {canManage && <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Document type" value={category} onChange={event => setCategory(event.target.value as DocumentCategory)} className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-sm">{DOCUMENT_CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
            <input ref={documentInput} aria-label="Upload document" type="file" accept={DOCUMENT_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={chooseDocument} />
            <Button type="button" variant="outline" disabled={reading || uploadDocument.isPending} onClick={() => documentInput.current?.click()} className="rounded-xl border-slate-200 bg-white"><Upload className="mr-2 h-4 w-4" />{reading || uploadDocument.isPending ? "Uploading…" : "Upload document"}</Button>
          </div>}
        </div>
        {canManage && <p className="text-[11px] text-slate-400">PDF, image, Word, Excel, text or CSV, up to 10 MB.</p>}
        {documents.length ? <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">{documents.map(document => <li key={document.id} className="flex flex-wrap items-center gap-3 p-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#f7e8e9] text-[#c5161d]"><FileText className="h-4 w-4" /></div>
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-slate-700">{document.fileName}</p><p className="text-[11px] text-slate-400">{DOCUMENT_CATEGORIES.find(([value]) => value === document.category)?.[1]} · {formatBytes(document.sizeBytes)} · {formatWhen(document.uploadedAt)}{document.uploadedBy ? ` · ${document.uploadedBy}` : ""}</p></div>
          {canPreview(document.mimeType) && <Button type="button" size="sm" variant="outline" disabled={opening === document.id} onClick={() => void openDocument(document.id, true)} className="rounded-lg" aria-label={`Preview ${document.fileName}`}><Eye className="mr-1 h-3.5 w-3.5" />Preview</Button>}
          <Button type="button" size="sm" variant="outline" disabled={opening === document.id} onClick={() => void openDocument(document.id, false)} className="rounded-lg" aria-label={`Download ${document.fileName}`}><Download className="mr-1 h-3.5 w-3.5" />Download</Button>
        </li>)}</ul> : <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No documents uploaded yet.</p>}
      </section>
    </CardContent>
  </Card>;
}
