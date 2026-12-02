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
 * The voxel surfaces' texture arrays (`voxelSurfaceTextures`: a map's
 * array of every voxel material's surface sets) are slot lists the same
 * way and ship the same way; the build names them in its `voxelTextures`
 * block by map. They always stream (a quality level's texel density and the
 * page's texture budget choose their resident levels): a build that finds
 * its files on disk ships each cut into its mip parts, as a streamed
 * texture asset ships.
 */
import type { WorkspaceService, BlobFile } from '@thirdlight/workspace';
import { materialTextureSlotSets, parseFillLayer, textureSlotSetKey, voxelMapAbsentLayer, voxelSurfaceTextures, VOXEL_TEXTURE_MAPS, type Ktx2Encoding, type ManifestAssetInputV2, type TextureSlotSet, type VoxelTextureMap } from '@thirdlight/project-model';

import type { ClosureDecalPages } from './closure-decal-pages';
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
  /**
   * What a Play draws in the array's place without waiting for any encode: `final` when the array is made (or joined
   * from its layers as stored), else the newest preview made of it while it is made, else its layers' mean colours (one
   * block a layer); null: not even those could be made. `options.unknown`: what a layer whose mean is not known yet
   * draws (RGBA 0–255; absent: mid grey), the map's own neutral where grey would read as something (a normal, a glow).
   */
  standIn?(projectId: string, layers: readonly ClosureSlotLayer[], mode: Ktx2Encoding, options?: { readonly height?: boolean; readonly unknown?: readonly number[] }): Promise<{ ok: true; final: true } | { ok: true; final: false; preview: Uint8Array | null } | { ok: false; code: string; message: string }>;
}

/** The id prefix of an assembled array (then its file digest's first 57 hex digits: 63 characters, within the id syntax). */
export const SLOT_ARRAY_ID_PREFIX = 'slots-';

/** What the build ships for the slot lists, and the id each list's array ships under (by `textureSlotSetKey`). */
export interface ClosureSlotArrays {
  readonly ids: ReadonlyMap<string, string>;
  readonly rows: readonly ManifestAssetInputV2[];
  readonly files: readonly ClosureFileArtifact[];
  readonly artifacts: readonly ClosureArtifact[];
  /** The voxel surfaces' arrays' ids by map (empty: no voxel material has a texture set). */
  readonly voxelTextures: Readonly<Partial<Record<VoxelTextureMap, string>>>;
  /**
   * With `standIns`: the voxel maps whose arrays are still being made (drawn from their previews or their layers' mean
   * colours, or, when one map has neither, every voxel map left out: the worlds draw their plain looks).
   */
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
  /** Where arrays shipped as their mip parts in place of their whole file go (the voxel arrays a located build cuts). */
  readonly streamed: ClosureStreamedTexture[];
  /** Play: a voxel map's array still to be encoded is not waited for (`arrayOf`). */
  readonly standIns?: boolean;
  /** The build's clock: the arrays' part of its assets stage is added as `assets.arrays` (not a stage of its own). */
  readonly timings?: { readonly now: () => number; readonly add: (part: string, ms: number) => void };
}): Promise<{ ok: true; arrays: ClosureSlotArrays } | { ok: false; error: ContentClosureError }> {
  const voxel = voxelSurfaceTextures(o.materials as unknown as Parameters<typeof voxelSurfaceTextures>[0]);
  const voxelSets = voxel === null ? [] : VOXEL_TEXTURE_MAPS.flatMap((m) => (voxel.sets[m] !== undefined ? [[m, voxel.sets[m]] as const] : []));
  const sets = [...materialTextureSlotSets(o.materials), ...voxelSets.map(([, set]) => set)];
  const ids = new Map<string, string>();
  const rows: ManifestAssetInputV2[] = [];
  const files: ClosureFileArtifact[] = [];
  const artifacts: ClosureArtifact[] = [];
  const voxelTextures: Partial<Record<VoxelTextureMap, string>> = {};
  const standIns: VoxelTextureMap[] = [];
  if (sets.length === 0) return { ok: true, arrays: { ids, rows, files, artifacts, voxelTextures, standIns } };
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
  const voxelMapOf = (set: TextureSlotSet): VoxelTextureMap | null => voxelSets.find(([, v]) => v === set)?.[0] ?? null;
  const answers = await Promise.all(listed.map(({ set, layers }) => arrayOf(port, o.projectId, layers, set, o.standIns === true ? voxelMapOf(set) : null)));
  // A voxel map with no stand-in at all: no voxel map ships (a world drawn with one map's array and not another's would
  // show neither look), and the worlds draw their plain looks until a later Play.
  const plain = answers.some((a) => a.ok && 'preview' in a && a.preview === null);
  for (const [m, v] of voxelSets) if (answers.some((a, k) => listed[k]!.set === v && a.ok && 'preview' in a)) standIns.push(m);
  o.timings?.add('assets.arrays', o.timings.now() - arraysAt);
  const shipped = new Set<string>();
  for (let k = 0; k < listed.length; k++) {
    const { set, layers } = listed[k]!;
    const made = answers[k]!;
    if (!made.ok) return refused(`the ${set.mode} array of slots ${set.layers.join(', ')}: ${made.message}`, made.code);
    if (plain && voxelSets.some(([, v]) => v === set)) continue;
    const preview = 'preview' in made ? made.preview : null;
    if ('preview' in made && preview === null) continue;
    const digest = 'file' in made ? made.file.digest : o.hash(preview!);
    const id = `${SLOT_ARRAY_ID_PREFIX}${digest.slice(0, 57)}`;
    if (byId.has(id)) return refused(`the assembled array's id ${id} is an asset of the project`);
    ids.set(textureSlotSetKey(set), id);
    for (const [m, s] of voxelSets) if (s === set) voxelTextures[m] = id;
    if (shipped.has(id)) continue;
    shipped.add(id);
    const path = `content/sha256/${digest}`;
    let parts: { digest: string; byteLength: number; offset: number; levels: readonly number[] }[] | null = null;
    let byteLength = 0;
    if (preview !== null) {
      // A stand-in ships whole, as bytes (it is never on disk); the next Play finds the array itself.
      byteLength = preview.byteLength;
      artifacts.push({ path, bytes: preview, digest, contentType: 'image/x-texture' });
    } else if ('file' in made) {
      const f = made.file;
      byteLength = f.byteLength;
      // A voxel array streams: its parts ship in place of the whole file (none when it has nothing past its tail).
      const cut = o.locate && voxelSets.some(([, s]) => s === set) ? o.service.locateMipParts(o.projectId, f) : null;
      if (cut !== null && !cut.ok) return { ok: false, error: { code: 'export_scene_invalid', cls: 'unavailable', reason: 'texture_slots', message: `the voxel array ${f.digest.slice(0, 12)}… could not be cut into its mip parts: ${cut.error.message}`.slice(0, 256) } };
      const cutParts = cut?.ok === true ? cut.parts : null;
      parts = cutParts;
      if (cutParts !== null) o.streamed.push({ assetId: id, digest: f.digest, parts: cutParts.map((p) => ({ path: `content/sha256/${p.digest}`, digest: p.digest, byteLength: p.byteLength, contentType: 'application/octet-stream', file: p.file })) });
      else if (o.locate) files.push({ path, digest: f.digest, byteLength: f.byteLength, contentType: 'image/x-texture', file: f });
      else {
        const bytes = await readWhole(o.service, o.projectId, f);
        if (typeof bytes === 'string') return { ok: false, error: { code: 'asset_digest_mismatch', cls: 'unavailable', reason: 'asset_digest_mismatch', message: bytes } };
        artifacts.push({ path, bytes, digest: f.digest, contentType: 'image/x-texture' });
      }
    }
    // The metrics digest stands for what the array is made of (its layers' files and encoding).
    const metricsDigest = o.hash(new TextEncoder().encode(JSON.stringify({ slots: layers.map((l) => l.sourceDigest), mode: set.mode, ...(set.height === true ? { height: true } : {}) })));
    rows.push({ assetId: id, kind: 'texture', version: 1, sourceDigest: digest, sourceByteLength: byteLength, metricsDigest, ...(parts !== null ? { mipParts: parts.map((p) => ({ digest: p.digest, byteLength: p.byteLength, offset: p.offset, levels: [...p.levels] })) } : {}) });
  }
  return { ok: true, arrays: { ids, rows, files, artifacts, voxelTextures, standIns } };
}

/**
 * One list's array: the file itself (found, or assembled now and waited for), or with `standIns`, when it still has to
 * be encoded, its stand-in (a preview held of it, else its layers' mean colours; null: neither) while it goes on being made, never waited for (its failure is
 * the assembler's to report; the next build asks again).
 */
async function arrayOf(port: ClosureTextureSlots, projectId: string, layers: readonly ClosureSlotLayer[], set: TextureSlotSet, standInFor: VoxelTextureMap | null): Promise<{ ok: true; file: BlobFile } | { ok: true; preview: Uint8Array | null } | { ok: false; code: string; message: string }> {
  const options = set.height === true ? { height: true } : undefined;
  if (standInFor !== null && port.standIn !== undefined) {
    const absent = voxelMapAbsentLayer(standInFor);
    const unknown = absent === null ? null : parseFillLayer(absent);
    const s = await port.standIn(projectId, layers, set.mode, { ...options, ...(unknown !== null ? { unknown } : {}) });
    if (!s.ok) return s;
    if (!s.final) {
      void port.assemble(projectId, layers, set.mode, options).catch(() => undefined);
      return { ok: true, preview: s.preview };
    }
  }
  return port.assemble(projectId, layers, set.mode, options);
}

/** The project-wide dependencies with the voxel surfaces' arrays (every voxel world of the game draws from them, like the kits). */
export function withVoxelArrays(dependencies: string[], arrays: ClosureSlotArrays | null): string[] {
  const ids = Object.values(arrays?.voxelTextures ?? {});
  return ids.length === 0 ? dependencies : [...new Set([...dependencies, ...ids])];
}

/** The capture's `voxelTextures` input (nothing when no voxel material has a texture set). */
export function voxelTexturesBlock(arrays: ClosureSlotArrays | null): { voxelTextures?: Partial<Record<VoxelTextureMap, string>> } {
  const v = arrays?.voxelTextures ?? {};
  return Object.keys(v).length > 0 ? { voxelTextures: { ...v } } : {};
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
