/**
 * What a change says about imported files, for whatever follows one: the
 * Problems checks, the audio notes, a model's bricks and stamp.
 */

/** The changes that import files: one asset's, a folder's new ones, many assets' again. */
export const IMPORT_CHANGES = ['publishAsset', 'importAssets', 'updateAssets'] as const;

/** An asset record as the followers read it. */
export interface ImportedRecord {
  assetId?: unknown;
  kind?: unknown;
  currentVersion?: unknown;
  versions?: readonly { version?: unknown; sourceDigest?: unknown; metrics?: unknown }[];
}

/** The asset records a change imported (an undo's or redo's: the ones it put back). */
export function importedRecords(change: unknown): ImportedRecord[] {
  if (typeof change !== 'object' || change === null) return [];
  const c = change as { type?: unknown; next?: unknown; added?: unknown; updated?: unknown };
  const lists = c.type === 'publishAsset' ? [[c.next]] : c.type === 'importAssets' ? [c.added] : c.type === 'updateAssets' ? [c.updated, c.added] : [];
  return lists.flatMap((l): unknown[] => (Array.isArray(l) ? l : [])).filter((r): r is ImportedRecord => typeof r === 'object' && r !== null);
}
