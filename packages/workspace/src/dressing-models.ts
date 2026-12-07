/**
 * The dressings' species checked against their models' files, as rows the
 * backend's Problems show: a species whose model the project lacks (or whose
 * file cannot be read, or holds no piece of the name it places) grows
 * nothing there; one whose model has one level only, over its class's
 * advised count, draws every copy at full detail out to the reach; one whose model's last level is over the advised
 * count makes a wood heavy at the distance most of its copies stand. None is
 * a refusal: deleting an asset is never refused for a reference, and the
 * advised count is advice (the Dressing card shows it beside the levels).
 * A row goes when its cause does (the model imported again, the species
 * changed).
 *
 * The levels are read from each model's current file with project-model's
 * `modelLevelFacts`, the reader the card uses, through the same byte read the
 * piece check at `setDressing` takes.
 */
import { DRESSING_LAST_LEVEL_TRIANGLES_ADVISED, modelLevelFacts, type ModelLevelFacts } from '@thirdlight/project-model';

/** Problem codes of the rows: the model missing, one level only, a last level over the advised count. */
export const DRESSING_MODEL_MISSING = 'dressing_model_missing';
export const DRESSING_MODEL_ONE_LEVEL = 'dressing_model_one_level';
export const DRESSING_MODEL_TRIANGLES = 'dressing_model_triangles';

export interface DressingModelRow {
  readonly code: typeof DRESSING_MODEL_MISSING | typeof DRESSING_MODEL_ONE_LEVEL | typeof DRESSING_MODEL_TRIANGLES;
  readonly dressingId: string;
  /** The species' place in the dressing's list (from 0). */
  readonly species: number;
  readonly model: string;
  /** The Problems line. */
  readonly line: string;
}

/** Levels already read, by `assetId@version|piece` (null: the file is not a readable model). A version's file never changes. */
export type DressingModelLevels = Map<string, ModelLevelFacts | null>;

interface AssetLike {
  readonly assetId?: unknown;
  readonly kind?: unknown;
  readonly currentVersion?: unknown;
}

const count = (n: number): string => n.toLocaleString('en-US');

/**
 * The rows of every dressing's species, in dressing and species order, and
 * the levels read for them (`known`: levels read before, reused; `read`: a
 * model version's bytes, null when unreadable).
 */
export function dressingModelRows(content: unknown, read: (assetId: string, version: number) => Uint8Array | null, known: DressingModelLevels = new Map()): { rows: DressingModelRow[]; levels: DressingModelLevels } {
  const c = content as { dressings?: unknown; assets?: unknown } | null;
  const dressings = Array.isArray(c?.dressings) ? (c.dressings as unknown[]) : [];
  const assets = Array.isArray(c?.assets) ? (c.assets as AssetLike[]) : [];
  const rows: DressingModelRow[] = [];
  const levels: DressingModelLevels = new Map();
  for (const d of dressings as Array<{ dressingId?: unknown; name?: unknown; species?: unknown } | null>) {
    if (typeof d?.dressingId !== 'string' || !Array.isArray(d.species)) continue;
    const dressingId = d.dressingId;
    const named = `Dressing "${typeof d.name === 'string' ? d.name : dressingId}" (${dressingId})`;
    (d.species as Array<{ model?: unknown; piece?: unknown; class?: unknown } | null>).forEach((s, i) => {
      const model = s?.model;
      if (typeof model !== 'string') return;
      const piece = typeof s?.piece === 'string' ? s.piece : null;
      const at = `${named}, species ${i + 1}`;
      const row = (code: DressingModelRow['code'], line: string): void => void rows.push({ code, dressingId, species: i, model, line: `${at}: ${line}` });
      const asset = assets.find((a) => a?.assetId === model && a.kind === 'model');
      if (asset === undefined || typeof asset.currentVersion !== 'number') {
        row(DRESSING_MODEL_MISSING, `its model "${model}" is not in the project, so it grows nothing; import the model again or pick another`);
        return;
      }
      const key = `${model}@${asset.currentVersion}|${piece ?? ''}`;
      let facts = levels.has(key) ? levels.get(key)! : known.get(key);
      if (facts === undefined) {
        const bytes = read(model, asset.currentVersion);
        facts = bytes === null ? null : modelLevelFacts(bytes, piece);
      }
      levels.set(key, facts);
      if (facts === null) {
        row(DRESSING_MODEL_MISSING, `its model "${model}" has a file that cannot be read as a model, so it grows nothing; import the model again`);
        return;
      }
      const tris = facts.triangles;
      if (tris.length === 0) {
        row(DRESSING_MODEL_MISSING, piece !== null ? `its model "${model}" holds no piece "${piece}" (or nothing drawn in it), so it grows nothing; pick a piece the file holds` : `its model "${model}" draws nothing, so it grows nothing`);
        return;
      }
      const cls = s?.class === 'cover' ? 'cover' : 'large';
      const advised = DRESSING_LAST_LEVEL_TRIANGLES_ADVISED[cls];
      if (tris.length === 1) {
        // A single level within the class's advised count (a grass card) is what a last level should be: no row.
        if (tris[0]! > advised) row(DRESSING_MODEL_ONE_LEVEL, `its model "${model}"${piece !== null ? ` (piece "${piece}")` : ''} has one level only (no _LOD<n> nodes), so every copy draws all ${count(tris[0]!)} triangles out to the reach; add levels to the file or import it with generated levels`);
        return;
      }
      const last = tris[tris.length - 1]!;
      if (last > advised) row(DRESSING_MODEL_TRIANGLES, `the last level (LOD${tris.length - 1}) of its model "${model}"${piece !== null ? ` (piece "${piece}")` : ''} is ${count(last)} triangles, over the ${count(advised)} advised for a ${cls} plant's last level, which most copies draw (advice, not a limit)`);
    });
  }
  return { rows, levels };
}
