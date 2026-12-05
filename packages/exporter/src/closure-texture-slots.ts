/**
 * Per-layer texture slots in a build (Play and the export alike).
 *
 * A graph material's texture parameter may name one single-layer texture
 * per array layer (project-model `texture-slots.ts`). The runtime samples
 * arrays only and the exported game runs without the backend, so the build
 * ships each distinct slot list the used materials draw with as one
 * assembled KTX2 array, and the materials as the runtime gets them name that
 * array instead of the list. The assembly is the backend's (injected:
 * `ClosureTextureSlots`), cached by the layers' digests, so a build after a
 * one-slot change assembles only the array that changed, and two materials
 * (an A/B instance and its parent) sharing a list share one array.
 *
 * An assembled array ships under an id of its own made from its file's
 * digest (`slots-…`): the same layers give the same file and the same id
 * build after build; the slots' own textures ship only when something else
 * names them.
 *
 * The voxel materials' texture sets are not joined: each texture ships as
 * its own map file (`closure-voxel-maps.ts`), listed in the catalog's
 * `voxelMaterialMaps` block.
 */
import type { WorkspaceService, BlobFile } from '@thirdlight/workspace';
import { materialTextureSlotSets, parseFillLayer, textureSlotSetKey, type Ktx2Encoding, type ManifestAssetInputV2, type TextureSlotSet, type VoxelMaterialMapRow, type VoxelTextureMap } from '@thirdlight/project-model';

import type { ClosureDecalPages } from './closure-decal-pages';
import { closureVoxelMaps, type ClosureVoxelMapFile } from './closure-voxel-maps';
import type { ClosureArtifact, ClosureFileArtifact, ClosureStreamedTexture, ContentClosureError } from './content-closure';

/** One layer of a slot list: the texture version the captured content holds. */
export interface ClosureSlotLayer {
  readonly assetId: string;
  readonly version: number;
  readonly sourceDigest: string;
}

/** The backend's texture-array assembly from single-layer textures (cached by their digests), and of decal pages. */
export interface ClosureTextureSlots extends ClosureDecalPages {
  /** `options.height`: a height array (a layer without a height in A gets one from its brightness: `TextureSlotSet.height`). */
  assemble(projectId: string, layers: readonly ClosureSlotLayer[], mode: Ktx2Encoding, options?: { readonly height?: boolean }): Promise<{ ok: true; file: BlobFile } | { ok: false; code: string; message: string }>;
  /** A voxel material texture's map file (`closure-voxel-maps.ts`): made once, cached by its digest. */
  voxelMap?: ClosureVoxelMapFile;
  /** After a build: the arrays it did not ship leave the cache (`keep`: the shipped arrays' file digests). */
  evict?(projectId: string, keep: readonly string[]): number;
}

/** The id prefix of an assembled array (then its file digest's first 57 hex digits: 63 characters, within the id syntax). */
export const SLOT_ARRAY_ID_PREFIX = 'slots-';

/** What the build ships for the slot lists, and the id each list's array ships under (by `textureSlotSetKey`). */
export interface ClosureSlotArrays {
  readonly ids: ReadonlyMap<string, string>;
  readonly rows: readonly ManifestAssetInputV2[];
  readonly files: readonly ClosureFileArtifact[];
  readonly artifacts: readonly ClosureArtifact[];
  /** The voxel materials' map files (the catalog's `voxelMaterialMaps` block; empty: no voxel material has a texture set). */
  readonly voxelMaps: readonly VoxelMaterialMapRow[];
  /** With `standIns`: the voxel maps with a file still being made (their layers draw flat until a later Play). */
  readonly standIns: readonly VoxelTextureMap[];
}

interface AssetRecordLike {
  readonly assetId: string;
  readonly kind?: string;
  readonly currentVersion?: number;
  readonly versions?: readonly { readonly version: number; readonly sourceDigest: string }[];
}

const refused = (message: string, reason = 'texture_slots'): { ok: false; error: ContentClosureError } => ({ ok: false, error: { code: 'export_scene_invalid', cls: 'validation', reason, message: message.slice(0, 256) } });

/** Assemble (or find cached) the array of every distinct slot list of `materials` (resolved, the used ones). */
export async function closureSlotArrays(o: {
  readonly port: ClosureTextureSlots | undefined;
  readonly service: WorkspaceService;
  readonly projectId: string;
  readonly assets: readonly AssetRecordLike[];
  readonly materials: Parameters<typeof materialTextureSlotSets>[0];
  readonly locate: boolean;
  readonly hash: (bytes: Uint8Array) => string;
  /** Where files shipped as their mip parts in place of their whole file go (the voxel map files a located build cuts). */
  readonly streamed: ClosureStreamedTexture[];
  /** Play: a voxel map file still to be encoded is not waited for. */
  readonly standIns?: boolean;
  /** The build's clock: the arrays' part of its assets stage is added as `assets.arrays` (not a stage of its own). */
  readonly timings?: { readonly now: () => number; readonly add: (part: string, ms: number) => void };
}): Promise<{ ok: true; arrays: ClosureSlotArrays } | { ok: false; error: ContentClosureError }> {
  const ids = new Map<string, string>();
  const rows: ManifestAssetInputV2[] = [];
  const files: ClosureFileArtifact[] = [];
  const artifacts: ClosureArtifact[] = [];
  const voxel = await closureVoxelMaps({ file: o.port?.voxelMap, service: o.service, projectId: o.projectId, assets: o.assets, materials: o.materials as never, locate: o.locate, streamed: o.streamed, ...(o.standIns === true ? { noWait: true } : {}), readWhole: (f) => readWhole(o.service, o.projectId, f) });
  if (!voxel.ok) return voxel;
  rows.push(...voxel.maps.rows);
  files.push(...voxel.maps.files);
  artifacts.push(...voxel.maps.artifacts);
  const done = { ids, rows, files, artifacts, voxelMaps: voxel.maps.block, standIns: voxel.maps.pending };
  const sets = materialTextureSlotSets(o.materials);
  // The arrays this build does not ship (the voxel arrays of before, old generations) leave the import cache.
  const evict = (): void => void o.port?.evict?.(o.projectId, rows.filter((r) => r.assetId.startsWith(SLOT_ARRAY_ID_PREFIX)).map((r) => r.sourceDigest));
  if (sets.length === 0) {
    evict();
    return { ok: true, arrays: done };
  }
  if (o.port === undefined) return refused('a material names per-layer texture slots, and this build has no texture assembly');
  const port = o.port;
  const byId = new Map(o.assets.map((a) => [a.assetId, a]));
  const listed: { set: TextureSlotSet; layers: ClosureSlotLayer[] }[] = [];
  for (const set of sets) {
    const layers = slotLayers(set, byId);
    if (typeof layers === 'string') return refused(layers);
    listed.push({ set, layers });
  }
  // Every array is asked for at once: each waits on the encoder's pool, not on the arrays before it.
  const arraysAt = o.timings?.now() ?? 0;
  const answers = await Promise.all(listed.map(({ set, layers }) => port.assemble(o.projectId, layers, set.mode, set.height === true ? { height: true } : undefined)));
  o.timings?.add('assets.arrays', o.timings.now() - arraysAt);
  const shipped = new Set<string>();
  for (let k = 0; k < listed.length; k++) {
    const { set, layers } = listed[k]!;
    const made = answers[k]!;
    if (!made.ok) return refused(`the ${set.mode} array of slots ${set.layers.join(', ')}: ${made.message}`, made.code);
    const f = made.file;
    const id = `${SLOT_ARRAY_ID_PREFIX}${f.digest.slice(0, 57)}`;
    if (byId.has(id)) return refused(`the assembled array's id ${id} is an asset of the project`);
    ids.set(textureSlotSetKey(set), id);
    if (shipped.has(id)) continue;
    shipped.add(id);
    const path = `content/sha256/${f.digest}`;
    if (o.locate) files.push({ path, digest: f.digest, byteLength: f.byteLength, contentType: 'image/x-texture', file: f });
    else {
      const bytes = await readWhole(o.service, o.projectId, f);
      if (typeof bytes === 'string') return { ok: false, error: { code: 'asset_digest_mismatch', cls: 'unavailable', reason: 'asset_digest_mismatch', message: bytes } };
      artifacts.push({ path, bytes, digest: f.digest, contentType: 'image/x-texture' });
    }
    // The metrics digest stands for what the array is made of (its layers' files and encoding).
    const metricsDigest = o.hash(new TextEncoder().encode(JSON.stringify({ slots: layers.map((l) => l.sourceDigest), mode: set.mode, ...(set.height === true ? { height: true } : {}) })));
    rows.push({ assetId: id, kind: 'texture', version: 1, sourceDigest: f.digest, sourceByteLength: f.byteLength, metricsDigest });
  }
  evict();
  return { ok: true, arrays: done };
}

/** The project-wide dependencies with the voxel materials' map files (every voxel world of the game draws from them, like the kits). */
export function withVoxelArrays(dependencies: string[], arrays: ClosureSlotArrays | null): string[] {
  const ids = (arrays?.voxelMaps ?? []).map((r) => r.id);
  return ids.length === 0 ? dependencies : [...new Set([...dependencies, ...ids])];
}

/** The capture's `voxelMaterialMaps` input (nothing when no voxel material has a texture set). */
export function voxelTexturesBlock(arrays: ClosureSlotArrays | null): { voxelMaterialMaps?: readonly VoxelMaterialMapRow[] } {
  const v = arrays?.voxelMaps ?? [];
  return v.length > 0 ? { voxelMaterialMaps: v } : {};
}

/** Each layer's texture version in the captured content, or why there is none. */
function slotLayers(set: TextureSlotSet, byId: ReadonlyMap<string, AssetRecordLike>): ClosureSlotLayer[] | string {
  const out: ClosureSlotLayer[] = [];
  for (const assetId of set.layers) {
    // A constant layer (an empty slot's flat normal or neutral value) is made from its id alone.
    if (parseFillLayer(assetId) !== null) {
      out.push({ assetId, version: 0, sourceDigest: assetId });
      continue;
    }
    const a = byId.get(assetId);
    if (a === undefined || a.kind !== 'texture') return `texture slot "${assetId}" names no texture asset of the project`;
    const v = a.versions?.find((x) => x.version === a.currentVersion);
    if (v === undefined) return `texture slot "${assetId}" has no current version`;
    out.push({ assetId, version: v.version, sourceDigest: v.sourceDigest });
  }
  return out;
}

/** A located file's bytes, checked against its digest while read (a message when it changed). */
export async function readWhole(service: WorkspaceService, projectId: string, f: BlobFile): Promise<Uint8Array | string> {
  const opened = service.openBlobFile(projectId, f);
  if (!opened.ok) return `the assembled array ${f.digest.slice(0, 12)}… cannot be read: ${opened.error.message}`;
  const parts: Uint8Array[] = [];
  let n = 0;
  try {
    for await (const c of opened.blob.chunks()) {
      parts.push(c);
      n += c.length;
    }
  } catch (e) {
    return `the assembled array ${f.digest.slice(0, 12)}… changed while it was read (${e instanceof Error ? e.message : String(e)})`;
  } finally {
    opened.blob.close();
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of parts) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
