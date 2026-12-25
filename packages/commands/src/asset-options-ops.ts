/**
 * `setAssetOptions`: per-asset render options on the asset record (one undo).
 *
 * `vertexColors` (model only): `data` (the default, stored as absence) keeps
 * COLOR_0 as shader data that never multiplies the albedo; `tint` restores the
 * glTF behaviour; `trim` reads it as trim data authored for a trim sheet
 * (R occlusion, B wetness), moved off COLOR_0 as the model loads.
 *
 * `clipsFor` (model only, v4): marks an animation-only file whose
 * clips play on another model asset's rig (matched by bone names); null
 * clears it. The resulting-state check refuses a missing or non-model rig,
 * the asset itself and a rig that is itself clips-only.
 *
 * `partFor` (model only, v4): marks a part (a skinned mesh made on another
 * model's skeleton) worn in objects' `parts` slots; null clears it. Refused
 * `part_bones_missing` when the part has a bone the rig lacks
 * (`part-options.ts`); the resulting-state check refuses the rest as for
 * `clipsFor`.
 *
 * `loadType` and `preload` (audio only): how the game holds the file
 * (decode on load, decode while playing, stream; null = the default for its
 * length) and whether it is read with its scene (true, stored as absence) or
 * only when played.
 *
 * `streaming` (texture only): stream its mips under the page's texture
 * budget (null = the default: on for a KTX2 texture over 1024 px). Stored
 * as given; it takes effect only where a KTX2 mip chain exists.
 *
 * `lod` (model only): its LOD group settings — the screen sizes where each
 * coarser level takes over and the size below which it is not drawn (null
 * = the defaults, stored as absence; `model-lod.ts`).
 *
 * `occluder` (model only): what of it hides what is behind it from the view
 * for occlusion culling — `auto` (stored as absence: its `_OCC` nodes when
 * it has any, else its opaque surfaces), `occ` (only its `_OCC` nodes) or
 * `none` (nothing; its `_OCC` nodes are not drawn); `model-occluders.ts`.
 *
 * `voxelStamp` (model only): the voxel materials its stamped cells carry
 * (`solid`, `cover`); null clears it, and its next stamp makes them again.
 *
 * `sourcePath` (any kind): where the asset's file now is in the game folder.
 * The file is the asset and the id stays, so every reference keeps working;
 * the workspace moves the file and its `.tlasset` sidecar when they are still
 * at the old path, or records a move made outside the editor. A converted
 * version records the path of its original (FBX, PNG/JPEG).
 */

import { canonicalModelCapsule, canonicalModelLod, type ModelCapsule, type ModelLodSettings, type ModelVoxelStamp } from '@thirdlight/project-model';

import { assetKindMismatch, assetNotFound } from './errors';
import { partBonesRefusal } from './part-options';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import { assetKindOf } from './v3';
import type { CommandAssetRecord, ContentDocument, SetAssetOptionsArgs, SetAssetOptionsChange } from './types';

export function applySetAssetOptions(input: OpInput, args: SetAssetOptionsArgs): OpOutcome {
  const catalog = contentOf(input.content);
  const existing = (catalog.assets as unknown as CommandAssetRecord[]).find((a) => a.assetId === args.assetId);
  if (existing === undefined) return { ok: false, error: assetNotFound(args.assetId) };
  const modelOnly = args.vertexColors !== undefined || args.materials !== undefined || args.clipsFor !== undefined || args.partFor !== undefined || args.lod !== undefined || args.capsule !== undefined || args.occluder !== undefined || args.voxelStamp !== undefined;
  if (modelOnly && assetKindOf(existing) !== 'model') return { ok: false, error: assetKindMismatch(args.assetId, 'model', assetKindOf(existing)) };
  const audioOnly = args.loadType !== undefined || args.preload !== undefined;
  if (audioOnly && assetKindOf(existing) !== 'audio') return { ok: false, error: assetKindMismatch(args.assetId, 'audio', assetKindOf(existing)) };
  if (args.streaming !== undefined && assetKindOf(existing) !== 'texture') return { ok: false, error: assetKindMismatch(args.assetId, 'texture', assetKindOf(existing)) };
  const previous = deepClone(existing);
  let next: CommandAssetRecord = deepClone(existing);
  if (args.vertexColors !== undefined) {
    const { vertexColors: _old, ...rest } = next;
    next = args.vertexColors === 'data' ? rest : { ...rest, vertexColors: args.vertexColors };
  }
  if (args.materials !== undefined) {
    const { materials: _m, ...rest } = next as CommandAssetRecord & { materials?: Record<string, string> };
    next = (args.materials === null ? rest : { ...rest, materials: deepClone(args.materials) }) as CommandAssetRecord;
  }
  if (args.clipsFor !== undefined) {
    const { clipsFor: _c, ...rest } = next as CommandAssetRecord & { clipsFor?: string };
    next = (args.clipsFor === null ? rest : { ...rest, clipsFor: args.clipsFor }) as CommandAssetRecord;
  }
  if (args.partFor !== undefined) {
    const { partFor: _pf, ...rest } = next as CommandAssetRecord & { partFor?: string };
    next = (args.partFor === null ? rest : { ...rest, partFor: args.partFor }) as CommandAssetRecord;
    if (args.partFor !== null) {
      const refused = partBonesRefusal(next, (catalog.assets as unknown as CommandAssetRecord[]).find((a) => a.assetId === args.partFor && assetKindOf(a) === 'model'));
      if (refused !== null) return { ok: false, error: refused };
    }
  }
  if (args.loadType !== undefined) {
    const { loadType: _l, ...rest } = next as CommandAssetRecord & { loadType?: string };
    next = (args.loadType === null ? rest : { ...rest, loadType: args.loadType }) as CommandAssetRecord;
  }
  if (args.preload !== undefined) {
    const { preload: _p, ...rest } = next as CommandAssetRecord & { preload?: false };
    next = (args.preload ? rest : { ...rest, preload: false }) as CommandAssetRecord;
  }
  if (args.streaming !== undefined) {
    const { streaming: _s, ...rest } = next as CommandAssetRecord & { streaming?: boolean };
    next = (args.streaming === null ? rest : { ...rest, streaming: args.streaming }) as CommandAssetRecord;
  }
  if (args.lod !== undefined) {
    const { lod: _lod, ...rest } = next as CommandAssetRecord & { lod?: ModelLodSettings };
    const lod = args.lod === null ? undefined : canonicalModelLod(args.lod);
    next = (lod === undefined ? rest : { ...rest, lod }) as CommandAssetRecord;
  }
  if (args.capsule !== undefined) {
    const { capsule: _k, ...rest } = next as CommandAssetRecord & { capsule?: ModelCapsule };
    next = (args.capsule === null ? rest : { ...rest, capsule: canonicalModelCapsule(args.capsule) }) as CommandAssetRecord;
  }
  if (args.occluder !== undefined) {
    const { occluder: _o, ...rest } = next as CommandAssetRecord & { occluder?: string };
    next = (args.occluder === 'auto' ? rest : { ...rest, occluder: args.occluder }) as CommandAssetRecord;
  }
  if (args.voxelStamp !== undefined) {
    const { voxelStamp: _v, ...rest } = next as CommandAssetRecord & { voxelStamp?: ModelVoxelStamp };
    next = (args.voxelStamp === null ? rest : { ...rest, voxelStamp: { ...args.voxelStamp } }) as CommandAssetRecord;
  }
  if (args.sourcePath !== undefined) {
    const current = next.versions.find((v) => v.version === next.currentVersion);
    if (current !== undefined) {
      const moved = { ...current } as typeof current & { sourcePath?: string; convertedFrom?: { sourcePath?: string } };
      if (moved.convertedFrom !== undefined) moved.convertedFrom = { ...moved.convertedFrom, sourcePath: args.sourcePath };
      else moved.sourcePath = args.sourcePath;
      next = { ...next, versions: next.versions.map((v) => (v === current ? moved : v)) };
    }
  }
  const assets = (catalog.assets as unknown as CommandAssetRecord[]).map((a) => (a.assetId === args.assetId ? next : a));
  const nextContent = { ...catalog, assets } as unknown as ContentDocument;
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, nextContent);
  if (!gate.ok) return gate;
  const committed = (gate.content?.assets as unknown as CommandAssetRecord[] | undefined)?.find((a) => a.assetId === args.assetId) ?? next;
  const change: SetAssetOptionsChange = { type: 'setAssetOptions', assetId: args.assetId, previous, next: deepClone(committed) };
  return {
    ok: true,
    op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setAssetOptions', assetId: args.assetId, restore: previous } },
  };
}
