/**
 * Whole-model placement planning.
 *
 * Placement is a **typed command**, never a direct state write: this module
 * only decides which `commands.md` operation the editor must issue and with
 * what strict `args`; the client transports it and the workspace executes it
 * (the sole mutation path).
 *
 * Placement has two contracted forms:
 *  - a whole GLB is placed by `createEntity` with `kind: "model"` and a
 *    resolving `model.asset.assetId` reference: one placement = one undoable transaction with a
 *    backend-assigned `model-N` ID and an independent transform;
 *  - a prefab copy is placed by `instantiatePrefab` (a linked copy; a prefab
 *    tile dropped in the Scene view places one where it lands).
 *
 * Pure: no DOM, no I/O, no Node builtins.
 */

/** A typed prefab-copy command the editor will transport (never executed here). */
export interface PrefabPlacementCommand {
  op: 'instantiatePrefab';
  args: {
    prefabId: string;
    parentId?: string | null;
    transform?: { position?: readonly number[]; rotation?: readonly number[]; scale?: readonly number[] };
    overrides?: readonly { localId: string; key: string; value: unknown }[];
  };
}

/** A typed whole-GLB placement command (`createEntity` with `kind: "model"`). */
export interface ModelPlacementCommand {
  op: 'createEntity';
  args: {
    kind: 'model';
    model: { asset: { assetId: string } };
    parentId?: string | null;
    name?: string;
    transform?: { position?: readonly number[]; rotation?: readonly number[]; scale?: readonly number[] };
  };
}

export type PlacementCommand = PrefabPlacementCommand | ModelPlacementCommand;

export interface PlacementOptions {
  /** The parent the instance root is attached to (absent ⇒ scene root). */
  parentId?: string | null;
  /** The explicit root transform applied to the instance root only. */
  transform?: { position?: readonly number[]; rotation?: readonly number[]; scale?: readonly number[] };
  /** Declared-property overrides (≤ 64, unique `(localId, key)`). */
  overrides?: readonly { localId: string; key: string; value: unknown }[];
  /** Optional display name (asset placement only). */
  name?: string;
}

/**
 * Plan exactly one whole-model placement as the contracted `createEntity`
 * command with `kind: "model"` and a resolving asset reference. One placement
 * = one undoable transaction, so two placements are two calls with
 * distinct, backend-assigned `model-N` IDs.
 */
export function planAssetPlacement(assetId: string, options: PlacementOptions = {}): ModelPlacementCommand {
  return {
    op: 'createEntity',
    args: {
      kind: 'model',
      model: { asset: { assetId } },
      ...(options.parentId !== undefined ? { parentId: options.parentId } : {}),
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.transform !== undefined ? { transform: options.transform } : {}),
    },
  };
}

/**
 * Plan exactly one prefab-copy placement as the contracted `instantiatePrefab`
 * command. One placement = one undoable transaction, so two placements
 * are two calls with distinct, backend-assigned IDs.
 */
export function planPrefabPlacement(prefabId: string, options: PlacementOptions = {}): PrefabPlacementCommand {
  const overrides = options.overrides?.slice(0, 64).map((o) => ({ localId: o.localId, key: o.key, value: o.value }));
  return {
    op: 'instantiatePrefab',
    args: {
      prefabId,
      ...(options.parentId !== undefined ? { parentId: options.parentId } : {}),
      ...(options.transform !== undefined ? { transform: options.transform } : {}),
      ...(overrides && overrides.length > 0 ? { overrides } : {}),
    },
  };
}

// ---- drag and drop of model assets ------------------------------

/** The DataTransfer type an asset tile drags. */
export const ASSET_DRAG_TYPE = 'application/x-thirdlight-asset';

/** The DataTransfer type a prefab tile drags (its prefab id): dropped in the Scene view it places a linked copy. */
export const PREFAB_DRAG_TYPE = 'application/x-thirdlight-prefab';

/** The DataTransfer type a sprite sheet's tile drags (its id): dropped in the Scene view it places a sprite of it. */
export const SPRITE_SHEET_DRAG_TYPE = 'application/x-thirdlight-sprite-sheet';

/** What an asset tile drags: a whole model file or one piece of it. */
export interface AssetDragPayload {
  assetId: string;
  piece?: string;
  /** The asset's kind (a drop target that takes one kind checks it without reading the asset). */
  kind?: string;
}

export function parseAssetDrag(text: string): AssetDragPayload | null {
  try {
    const v = JSON.parse(text) as { assetId?: unknown; piece?: unknown; kind?: unknown };
    if (typeof v.assetId !== 'string' || v.assetId === '') return null;
    return { assetId: v.assetId, ...(typeof v.piece === 'string' ? { piece: v.piece } : {}), ...(typeof v.kind === 'string' ? { kind: v.kind } : {}) };
  } catch {
    return null;
  }
}

/** An asset tile dropped here, when it is of `kind` (a drag that does not say its kind is taken). */
export function assetDropOf(ev: { dataTransfer: { getData(type: string): string } }, kind: string): AssetDragPayload | null {
  const payload = parseAssetDrag(ev.dataTransfer.getData(ASSET_DRAG_TYPE));
  return payload !== null && (payload.kind === undefined || payload.kind === kind) ? payload : null;
}

export { planModelDrop, type PieceFacts } from '@thirdlight/project-model/model-drop';

/** Whether an asset can be placed directly (the `model` entity kind exists). */
export function assetPlacementAvailable(): boolean {
  return true;
}
