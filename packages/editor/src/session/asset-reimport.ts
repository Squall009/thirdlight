/**
 * Assets' files imported again, many at once (`updateAssets`): what the
 * project window offers for what is chosen, the command's args, and what it
 * did in words. Pure.
 */
import { isAssetKind, type ProjectSelection } from './project-items';

/** What a batch re-import did, as the backend reports it beside the command's result. */
export interface AssetUpdateView {
  moved: { assetId: string; from: string | null; to: string }[];
  reimported: { assetId: string; file: string; version: number }[];
  /** Conversions the import cache had lost, made again (nothing of the project changed). */
  rebuilt: { assetId: string; file: string }[];
  /** The assets that stay as they were, and why. */
  failed: { assetId: string; file: string | null; code: string; message: string }[];
  /** The assets looked at that needed nothing. */
  unchanged: number;
}

/** The import settings the chosen assets get (a key left out: each keeps its own). */
export interface ReimportSettings {
  ktx2?: 'none' | 'color' | 'normal' | 'data';
  extractTextures?: boolean;
  generateLods?: boolean;
}

/** Which settings suit what is chosen (a folder may hold pictures and models); `any`: there is something to import again. */
export function reimportChoices(sel: ProjectSelection): { any: boolean; textures: boolean; models: boolean } {
  const has = (kind: string): boolean => sel.folders.length > 0 || sel.items.some((i) => i.kind === kind);
  return { any: sel.folders.length > 0 || sel.items.some((i) => isAssetKind(i.kind)), textures: has('texture'), models: has('model') };
}

/** The `updateAssets` args for what is chosen: its assets, and everything in its folders. */
export function reimportArgs(sel: ProjectSelection, settings: ReimportSettings): Record<string, unknown> {
  const assetIds = sel.items.filter((i) => isAssetKind(i.kind)).map((i) => i.id);
  return { ...(assetIds.length > 0 ? { assetIds } : {}), ...(sel.folders.length > 0 ? { folders: [...sel.folders] } : {}), ...settings };
}

/** What a re-import did, in a sentence or two. */
export function describeReimport(r: AssetUpdateView): string {
  const many = (n: number, what: string): string => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;
  const again = new Set(r.reimported.map((x) => x.assetId));
  const movedOnly = r.moved.filter((m) => !again.has(m.assetId)).length;
  const done = [...(r.reimported.length > 0 ? [`Imported ${many(r.reimported.length, 'file')} again.`] : []), ...(movedOnly > 0 ? [`Found ${many(movedOnly, 'file')} in another folder.`] : [])];
  if (done.length > 0) return `${done.join(' ')} One undo takes it back.`;
  if (r.failed.length > 0) return 'Nothing was imported again.';
  return `Nothing to do: ${r.unchanged === 1 ? 'it is' : `all ${r.unchanged.toLocaleString('en-US')} are`} imported that way already.`;
}
