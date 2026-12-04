# Photos & Documents

## What it does

- **Registration**: optional Asset Photo (take with the device camera or upload). If given, it becomes the asset's **Reference Photo**. Registration without a photo is unchanged.
- **Asset detail → Documents & photos tab**: the *Photos & Documents* section shows the Reference Photo, asset photos and documents (invoice, warranty, service report, other). Admins add photos and upload documents (PDF, image, Word, Excel, text, CSV; up to 10 MB). If there is no Reference Photo, an admin can pick one of the asset's photos. The existing link list stays below.
- **Asset view for employees** (`/assets/:id`, QR page): the same section, read-only. Employees only see assets they have been granted.
- **Audit & verification → View/Review details**: *Photo comparison* shows the Reference Photo on the left and the verification photo on the right, with Asset ID and serial number. The admin records **Match**, **Mismatch** or **Retake required** with an optional comment.

## Rules

- The Reference Photo is set only once: at registration, by choosing an asset photo, or by an admin explicitly using a verification photo after confirming the asset. Capturing photos (verification, asset photos) never replaces it.
- A photo decision is stored separately from the verification status and from the existing location review. It never changes either.
- Each decision stores the exact reference and verification photo IDs compared, so past reviews keep showing the original photos.
- Verifiers capture photos once, in the existing verification form.

## Permissions

| Action | Admin | Employee with asset grant | Others |
| --- | --- | --- | --- |
| View photos, preview/download documents | Yes | Yes | No |
| Add photos, upload documents, set reference | Yes | No | No |
| Photo comparison review | Yes | No | No |

## Storage (no migration)

Like physical verification, this reuses existing tables, so deploying needs **no database migration**:

- `asset_documents`: photo content (one compressed data-URL row) and document content (base64 split into rows that fit the existing `TEXT` column). These rows use the type `application/x-asset-media-part` so the legacy link list skips them.
- `asset_events`: `asset_photo_added`, `asset_document_added`, `reference_photo_set`, `verification_photo_review` (append-only, versioned JSON metadata).
- `audit_logs`: one entry per change.

## Tests

`pnpm test` (unit), `pnpm test:media:integration` (creates, migrates and drops a disposable local MySQL database; refuses remote MySQL).
