/**
 * What a voxel surface set's textures must be: each a single-image KTX2
 * (Basis Universal, not a texture array or a cube map) with its whole mip
 * chain down to 1 × 1. The engine never encodes a voxel texture: a build
 * ships the stored file as it is and a page reads only the levels its
 * quality level keeps, so every level has to be in the file already.
 *
 * Binding a set to any other texture is refused at the command with the
 * reason (`voxelSetTextureRefusal`). A project that bound one before keeps
 * its data: those materials draw flat, and each is named in Problems until
 * its texture is imported again as KTX2 (`voxelSetFileProblems`).
 *
 * Only the texture's recorded facts are read (its current version's
 * `metrics`, taken from the file's header at import), so the check is pure.
 */
import { isPlainObject } from './validate';
import { VOXEL_SURFACES, VOXEL_TEXTURE_MAPS, type MaterialVoxel, type VoxelTextureMap } from './voxel-materials';

/** Levels of a whole mip chain of a `width` × `height` image, down to 1 × 1. */
export function ktx2FullChainLevels(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

/** A texture asset record as the check reads it. */
export interface VoxelSetTextureRecord {
  readonly assetId: string;
  readonly kind?: string;
  readonly currentVersion?: number;
  readonly versions?: readonly { readonly version: number; readonly metrics?: unknown }[];
}

/** How to make a texture a voxel set can bind (the end of every refusal and Problems line). */
export const VOXEL_SET_KTX2_HOW = 're-import it as a single-image KTX2 with every mip level';

/** Why a texture cannot be a voxel set's map, in a few words (null: it can). */
export function voxelSetTextureRefusal(record: VoxelSetTextureRecord): string | null {
  if (record.kind !== 'texture') return 'is not a texture asset';
  const v = record.versions?.find((x) => x.version === record.currentVersion);
  const m = isPlainObject(v?.metrics) ? (v!.metrics as Record<string, unknown>) : null;
  if (m === null) return 'has no recorded facts (import it again)';
  const format = m['format'];
  if (format !== 'ktx2') return `is a ${typeof format === 'string' ? format.toUpperCase() : 'non-KTX2'} image, not a KTX2`;
  if (typeof m['layers'] === 'number') return `is a KTX2 texture array of ${m['layers']} layers, not one image`;
  const w = m['width'];
  const h = m['height'];
  const levels = m['levels'];
  if (typeof w !== 'number' || typeof h !== 'number' || typeof levels !== 'number') return 'has no recorded size or levels (import it again)';
  const full = ktx2FullChainLevels(w, h);
  if (levels < full) return `is a KTX2 with ${levels} of its ${full} mip levels (${w} × ${h} down to 1 × 1)`;
  return null;
}

/** The (map, texture) pairs a voxel part's own surface sets name (no fluid textures), in surface then map order. */
export function voxelSetTextures(v: MaterialVoxel | undefined): { map: VoxelTextureMap; texture: string }[] {
  const out: { map: VoxelTextureMap; texture: string }[] = [];
  const seen = new Set<string>();
  for (const s of VOXEL_SURFACES) {
    for (const map of VOXEL_TEXTURE_MAPS) {
      const texture = v?.surfaces?.[s]?.[map];
      if (texture === undefined || seen.has(`${map}\u0000${texture}`)) continue;
      seen.add(`${map}\u0000${texture}`);
      out.push({ map, texture });
    }
  }
  return out;
}

/** One voxel material's set texture that draws flat. */
export interface VoxelSetFileProblem {
  readonly materialId: string;
  readonly name: string;
  readonly texture: string;
  readonly reason: string;
}

/**
 * Every voxel material's set textures that are not single-image KTX2s with their whole chain (one entry a material and
 * texture; a texture not imported yet is not listed: it draws flat until it is, and is checked then).
 */
export function voxelSetFileProblems(content: { readonly materials?: readonly { readonly materialId: string; readonly name?: string; readonly voxel?: MaterialVoxel }[]; readonly assets?: readonly VoxelSetTextureRecord[] } | null | undefined): VoxelSetFileProblem[] {
  const assets = new Map((content?.assets ?? []).map((a) => [a.assetId, a]));
  const sizes = mapSizes(content?.materials ?? [], assets);
  const out: VoxelSetFileProblem[] = [];
  for (const m of content?.materials ?? []) {
    const seen = new Set<string>();
    for (const { map, texture } of voxelSetTextures(m.voxel)) {
      if (seen.has(texture)) continue;
      const record = assets.get(texture);
      let reason = record === undefined ? null : voxelSetTextureRefusal(record);
      const own = record === undefined ? null : sizeOf(record);
      const want = sizes.get(map);
      if (reason === null && own !== null && want !== undefined && (own[0] !== want[0] || own[1] !== want[1])) reason = `is ${own[0]} × ${own[1]}, not the ${want[0]} × ${want[1]} of the map's other textures (one size a map)`;
      if (reason === null) continue;
      seen.add(texture);
      out.push({ materialId: m.materialId, name: m.name ?? m.materialId, texture, reason });
    }
  }
  return out;
}

/** A texture record's current size (null: none recorded). */
function sizeOf(record: VoxelSetTextureRecord): [number, number] | null {
  const v = record.versions?.find((x) => x.version === record.currentVersion);
  const m = isPlainObject(v?.metrics) ? (v!.metrics as Record<string, unknown>) : null;
  return typeof m?.['width'] === 'number' && typeof m['height'] === 'number' ? [m['width'], m['height']] : null;
}

/**
 * A map's one size (until the slot pool, a map's files share one array): the size most of its files have; a tie goes
 * to the larger area, then the larger width, then the larger height, so the order the files come in never decides.
 * The backend's Problems and the page's arrays both pick by it. Null: no sizes.
 */
export function voxelMapSize(sizes: Iterable<readonly [number, number]>): [number, number] | null {
  const counts = new Map<string, { size: [number, number]; n: number }>();
  for (const [w, h] of sizes) {
    const key = `${w}x${h}`;
    const c = counts.get(key) ?? { size: [w, h], n: 0 };
    c.n++;
    counts.set(key, c);
  }
  const rank = (c: { size: [number, number]; n: number }): number[] => [c.n, c.size[0] * c.size[1], c.size[0], c.size[1]];
  const better = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
    return false;
  };
  let best: { size: [number, number]; n: number } | null = null;
  for (const c of counts.values()) if (best === null || better(rank(c), rank(best))) best = c;
  return best === null ? null : best.size;
}

/** Each map's one size ({@link voxelMapSize}) over its drawable textures, each counted once. */
function mapSizes(materials: readonly { readonly voxel?: MaterialVoxel }[], assets: ReadonlyMap<string, VoxelSetTextureRecord>): Map<VoxelTextureMap, [number, number]> {
  const out = new Map<VoxelTextureMap, [number, number]>();
  for (const map of VOXEL_TEXTURE_MAPS) {
    const sizes: [number, number][] = [];
    const seen = new Set<string>();
    for (const m of materials) {
      for (const u of voxelSetTextures(m.voxel)) {
        const record = assets.get(u.texture);
        if (u.map !== map || seen.has(u.texture) || record === undefined || voxelSetTextureRefusal(record) !== null) continue;
        seen.add(u.texture);
        const size = sizeOf(record);
        if (size !== null) sizes.push(size);
      }
    }
    const best = voxelMapSize(sizes);
    if (best !== null) out.set(map, best);
  }
  return out;
}

/** The Problems line of one. */
export function voxelSetFileProblemLine(p: VoxelSetFileProblem): string {
  return `Voxel material "${p.name}" (${p.materialId}) draws flat: texture "${p.texture}" ${p.reason}; ${VOXEL_SET_KTX2_HOW}.`;
}
