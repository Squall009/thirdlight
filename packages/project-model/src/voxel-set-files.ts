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
  const out: VoxelSetFileProblem[] = [];
  for (const m of content?.materials ?? []) {
    const seen = new Set<string>();
    for (const { texture } of voxelSetTextures(m.voxel)) {
      if (seen.has(texture)) continue;
      const record = assets.get(texture);
      const reason = record === undefined ? null : voxelSetTextureRefusal(record);
      if (reason === null) continue;
      seen.add(texture);
      out.push({ materialId: m.materialId, name: m.name ?? m.materialId, texture, reason });
    }
  }
  return out;
}

/** The Problems line of one. */
export function voxelSetFileProblemLine(p: VoxelSetFileProblem): string {
  return `Voxel material "${p.name}" (${p.materialId}) draws flat: texture "${p.texture}" ${p.reason}; ${VOXEL_SET_KTX2_HOW}.`;
}

const isPow2 = (n: number): boolean => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

/**
 * Why a voxel set's KTX2 never draws its texels (null: it can): the material pool lays a file in a square slot by its
 * levels, so a file not square, or whose side is not a power of two, draws its mean colour instead. A line in
 * Problems, never a refusal: the binding stands, and the project's data is kept.
 */
export function voxelSetTextureShape(record: VoxelSetTextureRecord): string | null {
  if (voxelSetTextureRefusal(record) !== null) return null;
  const m = record.versions?.find((x) => x.version === record.currentVersion)?.metrics as Record<string, number>;
  const w = m['width']!;
  const h = m['height']!;
  if (w !== h) return `is ${w} × ${h}, not square`;
  if (!isPow2(w)) return `is ${w} × ${h}, its side not a power of two`;
  return null;
}

/** Every voxel material's set KTX2 that draws its mean colour for its shape (one entry a material and texture). */
export function voxelSetShapeProblems(content: Parameters<typeof voxelSetFileProblems>[0]): VoxelSetFileProblem[] {
  const assets = new Map((content?.assets ?? []).map((a) => [a.assetId, a]));
  const out: VoxelSetFileProblem[] = [];
  for (const m of content?.materials ?? []) {
    const seen = new Set<string>();
    for (const { texture } of voxelSetTextures(m.voxel)) {
      const record = assets.get(texture);
      const reason = seen.has(texture) || record === undefined ? null : voxelSetTextureShape(record);
      if (reason === null) continue;
      seen.add(texture);
      out.push({ materialId: m.materialId, name: m.name ?? m.materialId, texture, reason });
    }
  }
  return out;
}

/** The Problems line of a set texture drawn by its mean for its shape. */
export function voxelSetShapeProblemLine(p: VoxelSetFileProblem): string {
  return `Voxel material "${p.name}" (${p.materialId}) draws its mean colour, never the texels, of texture "${p.texture}": it ${p.reason}; re-import it square with a power-of-two side.`;
}
