/**
 * Asset ID / Sub Asset ID rules for bulk uploads (Excel and CSV).
 *
 * - Asset ID is required; Sub Asset ID is optional.
 * - Each Asset ID + Sub Asset ID combination is unique, within the file and against the
 *   database. A blank Sub Asset ID is a combination too, so an Asset ID can appear at most
 *   once with a blank Sub Asset ID.
 * - Rows that share an Asset ID with different Sub Asset IDs (e.g. 13000340 + 01 and
 *   13000340 + 02) are separate assets; no row with a blank Sub Asset ID is required.
 *
 * Comparisons ignore surrounding spaces and letter case, matching the database collation and
 * the existing Asset ID duplicate checks.
 */
export type HierarchyRow = { assetId?: string | null; subAssetId?: string | null };
export type ExistingAssetKey = { assetId: string; subAssetId: string | null };

const norm = (value?: string | null) => (value ?? "").trim().toLowerCase();

export const assetPairKey = (assetId?: string | null, subAssetId?: string | null) => `${norm(assetId)}\u0000${norm(subAssetId)}`;

export const hierarchyMessages = {
  blankInDatabase: (assetId: string) => `Asset ID "${assetId}" with a blank Sub Asset ID already exists in the database.`,
  blankInFile: (assetId: string, rowNumber: number) => `Asset ID "${assetId}" with a blank Sub Asset ID is already in row ${rowNumber}.`,
  pairInDatabase: (assetId: string, subAssetId: string) => `Asset ID "${assetId}" with Sub Asset ID "${subAssetId}" already exists in the database.`,
  pairInFile: (assetId: string, subAssetId: string, rowNumber: number) => `Asset ID "${assetId}" with Sub Asset ID "${subAssetId}" is already in row ${rowNumber}.`,
};

/** Message for a combination that already exists in the database. */
export const duplicateInDatabaseMessage = (assetId: string, subAssetId?: string | null) =>
  subAssetId?.trim() ? hierarchyMessages.pairInDatabase(assetId, subAssetId.trim()) : hierarchyMessages.blankInDatabase(assetId);

/**
 * Flags rows whose Asset ID + Sub Asset ID combination is already in the database or in an
 * earlier row of `rows`. Errors are keyed by the row's index in `rows`.
 */
export function checkAssetHierarchy(rows: HierarchyRow[], options: {
  existing?: Iterable<ExistingAssetKey>;
  /** Spreadsheet row number of rows[0] (header is row 1). */
  firstRowNumber?: number;
} = {}): Map<number, string[]> {
  const { firstRowNumber = 2 } = options;
  const existingKeys = new Set<string>();
  for (const asset of Array.from(options.existing ?? [])) existingKeys.add(assetPairKey(asset.assetId, asset.subAssetId));

  const firstRow = new Map<string, number>();
  const errors = new Map<number, string[]>();
  rows.forEach((row, index) => {
    const assetId = row.assetId?.trim();
    if (!assetId) return;
    const subAssetId = row.subAssetId?.trim();
    const key = assetPairKey(assetId, subAssetId);
    const earlier = firstRow.get(key);
    if (existingKeys.has(key)) errors.set(index, [duplicateInDatabaseMessage(assetId, subAssetId)]);
    else if (earlier !== undefined) errors.set(index, [subAssetId ? hierarchyMessages.pairInFile(assetId, subAssetId, earlier) : hierarchyMessages.blankInFile(assetId, earlier)]);
    if (earlier === undefined) firstRow.set(key, firstRowNumber + index);
  });
  return errors;
}
