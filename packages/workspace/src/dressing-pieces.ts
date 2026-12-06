/**
 * What a `setDressing` is checked against beside its own values: the pieces of
 * each model file one of its species names a piece of, read from the model's
 * current file (the command refuses a piece the file does not hold). A model
 * not imported, or whose file cannot be read, is left out: its piece is not
 * checked, as its model is not.
 */
import { modelPieceNames } from '@thirdlight/project-model';

interface AssetLike {
  readonly assetId?: unknown;
  readonly kind?: unknown;
  readonly currentVersion?: unknown;
}

/** The pieces of the models `dressing`'s species name a piece of, by asset id (`read`: a model version's bytes, null when unreadable). */
export function dressingModelPieces(dressing: unknown, content: unknown, read: (assetId: string, version: number) => Uint8Array | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const species = (dressing as { species?: unknown } | null)?.species;
  if (!Array.isArray(species)) return out;
  const assets = ((content as { assets?: unknown } | null)?.assets ?? []) as AssetLike[];
  for (const s of species as Array<{ model?: unknown; piece?: unknown } | null>) {
    const model = s?.model;
    if (typeof model !== 'string' || typeof s?.piece !== 'string' || out.has(model)) continue;
    const a = Array.isArray(assets) ? assets.find((x) => x?.assetId === model && x.kind === 'model') : undefined;
    if (typeof a?.currentVersion !== 'number') continue;
    const bytes = read(model, a.currentVersion);
    const names = bytes === null ? null : modelPieceNames(bytes);
    if (names !== null) out.set(model, names);
  }
  return out;
}
