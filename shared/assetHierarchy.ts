/**
 * Main asset / sub-asset rules for bulk uploads (Excel and CSV).
 *
 * - Asset ID is required; Sub Asset ID is optional.
 * - A blank Sub Asset ID makes the row a main asset. Each Asset ID has at most one main record.
 * - A filled Sub Asset ID makes the row a sub-asset. Its main asset must already exist in the
 *   database or appear anywhere in the same upload (even below the sub-asset row).
 * - Each Asset ID + Sub Asset ID pair is unique.
 *
 * Comparisons ignore surrounding spaces and letter case, matching the database collation and
 * the existing Asset ID duplicate checks.
 */
export type HierarchyRow = { assetId?: string | null; subAssetId?: string | null };
export type ExistingAssetKey = { assetId: string; subAssetId: string | null };

const norm = (value?: string | null) => (value ?? "").trim().toLowerCase();

export const assetPairKey = (assetId?: string | null, subAssetId?: string | null) => `${norm(assetId)}\u0000${norm(subAssetId)}`;
export const isSubAssetRow = (row: HierarchyRow) => Boolean(row.subAssetId?.trim());

export const hierarchyMessages = {
  mainInDatabase: (assetId: string) => `Asset ID "${assetId}" already has a main asset record in the database.`,
  mainInFile: (assetId: string, rowNumber: number) => `Asset ID "${assetId}" already has a main asset record in row ${rowNumber}.`,
  subInDatabase: (assetId: string, subAssetId: string) => `Sub Asset ID "${subAssetId}" already exists under Asset ID "${assetId}" in the database.`,
  subInFile: (assetId: string, subAssetId: string, rowNumber: number) => `Sub Asset ID "${subAssetId}" under Asset ID "${assetId}" is already in row ${rowNumber}.`,
  missingMain: (assetId: string) => `Main asset "${assetId}" was not found. Add a row with Asset ID "${assetId}" and a blank Sub Asset ID, or create that main asset first.`,
  mainRowInvalid: (assetId: string, rowNumber: number) => `Main asset "${assetId}" (row ${rowNumber}) has errors, so this sub-asset cannot be imported.`,
};

export type HierarchyCheck = {
  /** Errors keyed by the row's index in `rows`. */
  errors: Map<number, string[]>;
  /** Sub-asset rows (by index) whose main asset is not in the database and must come from this upload. */
  needsMainFromUpload: Set<number>;
};

export function checkAssetHierarchy(rows: HierarchyRow[], options: {
  existing?: Iterable<ExistingAssetKey>;
  /** Main Asset IDs found anywhere in the whole upload, when `rows` is only one batch of it. */
  uploadMainAssetIds?: Iterable<string>;
  /** Spreadsheet row number of rows[0] (header is row 1). */
  firstRowNumber?: number;
  checkParents?: boolean;
} = {}): HierarchyCheck {
  const { firstRowNumber = 2, checkParents = true } = options;
  const existingKeys = new Set<string>();
  const existingMains = new Set<string>();
  for (const asset of Array.from(options.existing ?? [])) {
    existingKeys.add(assetPairKey(asset.assetId, asset.subAssetId));
    if (!asset.subAssetId?.trim()) existingMains.add(norm(asset.assetId));
  }
  const uploadMains = new Set<string>(Array.from(options.uploadMainAssetIds ?? [], norm));
  rows.forEach(row => { if (row.assetId?.trim() && !isSubAssetRow(row)) uploadMains.add(norm(row.assetId)); });

  const firstRow = new Map<string, number>();
  const errors = new Map<number, string[]>();
  const needsMainFromUpload = new Set<number>();
  rows.forEach((row, index) => {
    const assetId = row.assetId?.trim();
    if (!assetId) return;
    const subAssetId = row.subAssetId?.trim();
    const key = assetPairKey(assetId, subAssetId);
    const rowErrors: string[] = [];
    const earlier = firstRow.get(key);
    if (!subAssetId) {
      if (existingMains.has(norm(assetId))) rowErrors.push(hierarchyMessages.mainInDatabase(assetId));
      else if (earlier !== undefined) rowErrors.push(hierarchyMessages.mainInFile(assetId, earlier));
    } else {
      if (existingKeys.has(key)) rowErrors.push(hierarchyMessages.subInDatabase(assetId, subAssetId));
      else if (earlier !== undefined) rowErrors.push(hierarchyMessages.subInFile(assetId, subAssetId, earlier));
      if (checkParents && !existingMains.has(norm(assetId))) {
        if (uploadMains.has(norm(assetId))) needsMainFromUpload.add(index);
        else rowErrors.push(hierarchyMessages.missingMain(assetId));
      }
    }
    if (earlier === undefined) firstRow.set(key, firstRowNumber + index);
    if (rowErrors.length) errors.set(index, rowErrors);
  });
  return { errors, needsMainFromUpload };
}

/** Saves main assets before sub-assets so a parent listed below its sub-assets exists in time. Stable otherwise. */
export function mainAssetsFirst<T>(items: T[], getRow: (item: T) => HierarchyRow): T[] {
  return [...items.filter(item => !isSubAssetRow(getRow(item))), ...items.filter(item => isSubAssetRow(getRow(item)))];
}
