/**
 * The voxel materials' map files in a build (Play and the export alike).
 *
 * Each texture a voxel material's surface sets name ships as one KTX2 a map
 * (the backend's map file: a KTX2 texture as stored, an image encoded once,
 * cached by its digest), under an id made from the file's digest
 * (`vmap-…`), cut into its mip parts when the build locates its files, as
 * a streamed texture asset ships. The catalog's `voxelMaterialMaps` block
 * lists every file with its size, levels and encoding and the voxel ids
 * naming it; a page builds its arrays from those rows and the shipped
 * material records. Nothing is joined: a changed material ships its own
 * files anew and every other file as it was.
 *
 * Play does not wait for a file still to be encoded (`wait: false`): it ships
 * the files made and lists the maps with one missing (`pending`); the page
 * draws those layers flat until a later Play. An export waits for every file.
 */
import { isVoxelMaterial, voxelSurfaceSet, VOXEL_MAP_ID_PREFIX, VOXEL_SURFACES, VOXEL_TEXTURE_MAPS, type ManifestAssetInputV2, type MaterialVoxel, type VoxelMapEncoding, type VoxelMaterialMapRow, type VoxelTexturedMaterial, type VoxelTextureMap } from '@thirdlight/project-model';
import type { BlobFile, WorkspaceService } from '@thirdlight/workspace';

import type { ClosureArtifact, ClosureFileArtifact, ClosureStreamedTexture, ContentClosureError } from './content-closure';

/** The texture version a map file is made from. */
export interface ClosureMapSource {
  readonly assetId: string;
  readonly version: number;
  readonly sourceDigest: string;
}

/** The backend's map file of a texture (`wait: false`: never waits on an encode; `file: null` while one runs). */
export type ClosureVoxelMapFile = (
  projectId: string,
  source: ClosureMapSource,
  map: VoxelTextureMap,
  options?: { readonly wait?: boolean },
) => Promise<{ ok: true; file: BlobFile; width: number; height: number; levels: number; encoding: VoxelMapEncoding } | { ok: true; file: null } | { ok: false; code: string; message: string }>;

/** What the build ships for the voxel materials' maps. */
export interface ClosureVoxelMaps {
  readonly rows: readonly ManifestAssetInputV2[];
  readonly files: readonly ClosureFileArtifact[];
  readonly artifacts: readonly ClosureArtifact[];
  /** The catalog block (H1). */
  readonly block: readonly VoxelMaterialMapRow[];
  /** The maps with a file still being made (Play only): their layers draw flat until a later Play. */
  readonly pending: readonly VoxelTextureMap[];
}

interface AssetRecordLike {
  readonly assetId: string;
  readonly kind?: string;
  readonly currentVersion?: number;
  readonly versions?: readonly { readonly version: number; readonly sourceDigest: string }[];
}

const refused = (message: string, code = 'export_scene_invalid', reason = 'voxel_maps'): { ok: false; error: ContentClosureError } => ({ ok: false, error: { code, cls: 'validation', reason, message: message.slice(0, 256) } });

/**
 * The (map, texture) pairs of the voxel materials' surface sets (resolved; the first material naming an id decides for
 * it), with the voxel ids naming each, in map then first-use order. Every set counts: no array bounds the list.
 */
export function voxelMapUses(materials: readonly VoxelTexturedMaterial[]): { map: VoxelTextureMap; texture: string; materials: number[] }[] {
  const byId = new Map<number, MaterialVoxel>();
  for (const m of materials) if (isVoxelMaterial(m) && !byId.has(m.voxel!.id)) byId.set(m.voxel!.id, m.voxel!);
  const ids = [...byId.keys()].sort((a, b) => a - b);
  const out: { map: VoxelTextureMap; texture: string; materials: number[] }[] = [];
  for (const map of VOXEL_TEXTURE_MAPS) {
    const at = new Map<string, number[]>();
    for (const id of ids) {
      for (const surface of VOXEL_SURFACES) {
        const set = voxelSurfaceSet(byId.get(id)!, surface);
        // A set without an albedo has no layer: its surfaces draw the material's flat colour.
        const texture = set === null || set.albedo === undefined ? undefined : set[map];
        if (texture === undefined) continue;
        let users = at.get(texture);
        if (users === undefined) {
          at.set(texture, (users = []));
          out.push({ map, texture, materials: users });
        }
        if (users[users.length - 1] !== id) users.push(id);
      }
    }
  }
  return out;
}

/** Make (or find) and list every map file of the used voxel materials. */
export async function closureVoxelMaps(o: {
  readonly file: ClosureVoxelMapFile | undefined;
  readonly service: WorkspaceService;
  readonly projectId: string;
  readonly assets: readonly AssetRecordLike[];
  readonly materials: readonly VoxelTexturedMaterial[];
  readonly locate: boolean;
  readonly streamed: ClosureStreamedTexture[];
  /** Play: a file still to be encoded is not waited for. */
  readonly noWait?: boolean;
  readonly readWhole: (f: BlobFile) => Promise<Uint8Array | string>;
}): Promise<{ ok: true; maps: ClosureVoxelMaps } | { ok: false; error: ContentClosureError }> {
  const uses = voxelMapUses(o.materials);
  const empty: ClosureVoxelMaps = { rows: [], files: [], artifacts: [], block: [], pending: [] };
  if (uses.length === 0) return { ok: true, maps: empty };
  if (o.file === undefined) return refused('a voxel material names a texture set, and this build has no voxel map files');
  const byId = new Map(o.assets.map((a) => [a.assetId, a]));
  const sources: ClosureMapSource[] = [];
  for (const u of uses) {
    const a = byId.get(u.texture);
    const v = a?.kind === 'texture' ? a.versions?.find((x) => x.version === a.currentVersion) : undefined;
    if (v === undefined) return refused(`voxel texture "${u.texture}" names no texture asset of the project with a current version`);
    sources.push({ assetId: u.texture, version: v.version, sourceDigest: v.sourceDigest });
  }
  // Every file is asked for at once: each waits on the encoder's pool, not on the files before it.
  const answers = await Promise.all(uses.map((u, k) => o.file!(o.projectId, sources[k]!, u.map, { wait: o.noWait !== true })));
  const rows: ManifestAssetInputV2[] = [];
  const files: ClosureFileArtifact[] = [];
  const artifacts: ClosureArtifact[] = [];
  const block: VoxelMaterialMapRow[] = [];
  const pending = new Set<VoxelTextureMap>();
  const shipped = new Set<string>();
  for (let k = 0; k < uses.length; k++) {
    const u = uses[k]!;
    const made = answers[k]!;
    if (!made.ok) return refused(`the ${u.map} file of voxel texture "${u.texture}": ${made.message}`, 'export_scene_invalid', made.code);
    if (made.file === null) {
      pending.add(u.map);
      continue;
    }
    const f = made.file;
    const id = `${VOXEL_MAP_ID_PREFIX}${f.digest.slice(0, 57)}`;
    if (byId.has(id)) return refused(`the voxel map file's id ${id} is an asset of the project`);
    block.push({ map: u.map, texture: u.texture, id, width: made.width, height: made.height, levels: made.levels, byteLength: f.byteLength, encoding: made.encoding, materials: u.materials });
    if (shipped.has(id)) continue;
    shipped.add(id);
    const path = `content/sha256/${f.digest}`;
    // Streams: its parts ship in place of the whole file (none when it has nothing past its tail).
    const cut = o.locate ? o.service.locateMipParts(o.projectId, f) : null;
    if (cut !== null && !cut.ok) return { ok: false, error: { code: 'export_scene_invalid', cls: 'unavailable', reason: 'voxel_maps', message: `the voxel map file ${f.digest.slice(0, 12)}… could not be cut into its mip parts: ${cut.error.message}`.slice(0, 256) } };
    const parts = cut?.ok === true ? cut.parts : null;
    if (parts !== null) o.streamed.push({ assetId: id, digest: f.digest, parts: parts.map((p) => ({ path: `content/sha256/${p.digest}`, digest: p.digest, byteLength: p.byteLength, contentType: 'application/octet-stream', file: p.file })) });
    else if (o.locate) files.push({ path, digest: f.digest, byteLength: f.byteLength, contentType: 'image/x-texture', file: f });
    else {
      const bytes = await o.readWhole(f);
      if (typeof bytes === 'string') return { ok: false, error: { code: 'asset_digest_mismatch', cls: 'unavailable', reason: 'asset_digest_mismatch', message: bytes } };
      artifacts.push({ path, bytes, digest: f.digest, contentType: 'image/x-texture' });
    }
    rows.push({ assetId: id, kind: 'texture', version: 1, sourceDigest: f.digest, sourceByteLength: f.byteLength, metricsDigest: f.digest, ...(parts !== null ? { mipParts: parts.map((p) => ({ digest: p.digest, byteLength: p.byteLength, offset: p.offset, levels: [...p.levels] })) } : {}) });
  }
  return { ok: true, maps: { rows, files, artifacts, block, pending: VOXEL_TEXTURE_MAPS.filter((m) => pending.has(m)) } };
}
