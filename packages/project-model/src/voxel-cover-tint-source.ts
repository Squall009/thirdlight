/**
 * What the ground of a covered voxel material is tinted toward where its cover ends: its cover's mean colour, the
 * share of the ground the cover hides and how far the cover reaches (the surface's cover tint block, three-adapter
 * `voxel-cover-tint.ts`). Worked out where a page makes its cover table, from what the page already reads: the cover
 * species' model files and the textures their materials draw.
 *
 * **Colour** is the stamp's own reading of a model ({@link modelColourSources} → {@link stampColourPicks} →
 * {@link materialMeanAlbedo} → {@link modelStampAlbedo}'s cover part): each material read as the page draws it (its
 * mapped project material's colour × its map's mean texel, else its extracted texture's, else the file's own), each
 * texel weighed by how much of it the material draws, the materials weighed by triangle count. A material's cover
 * colour is its species' colours weighed by how much ground each covers.
 *
 * **Share**: a species covers its density (no more than its spacing lets stand: one a spacing²) × its model's
 * footprint (the drawn level's extent across the ground) × its mean scale², the species summed and capped at 1.
 *
 * **Reach**: the farthest of the species' own distances (`coverDistance`, absent the cover default). The world's
 * reach caps it where it is drawn (the surface's uniform), as it caps the plants.
 *
 * Nothing is stored: made again each time a page makes its cover table. Pure but for the reads the host hands in.
 */
import type { DressingSpecies } from './dressing';
import { resolveMaterialInstances, type MaterialDef } from './materials';
import { modelRenderPrimitives, readModelGeometry, type ModelGeometry } from './model-collision';
import { materialMeanAlbedo, modelColourSources, modelStampAlbedo, stampColourPicks, type StampColourPick, type StampMaterialLike } from './prop-stamp-build';
import { SCATTER_COVER_DISTANCE_DEFAULT } from './scatter';
import type { VoxelCoverTable } from './voxel-dressing-source';

/** A voxel material's ground tint: its cover's mean colour (linear rgb), the share of the ground it covers (0 … 1) and its reach (m). */
export interface CoverGroundTint {
  readonly rgb: readonly [number, number, number];
  readonly share: number;
  readonly reachM: number;
}

/** A species model as the page read it: its file and its asset row's material mapping and extracted textures. */
export interface CoverModelRead {
  readonly bytes: Uint8Array;
  readonly materials?: Readonly<Record<string, string>>;
  readonly textures?: Readonly<Record<string, string>>;
}

/** What the tints read of the page. */
export interface CoverTintReads {
  /** A model asset's current file and row (null: not readable). */
  model(assetId: string): Promise<CoverModelRead | null>;
  /** The RGBA texels (sRGB bytes) of a texture a model's material draws, any level (null: not read: the factor alone). */
  texels(texture: NonNullable<StampColourPick['texture']>): Promise<Uint8Array | null>;
  /** The project's material records, as stored (instances resolved here). */
  readonly materials: readonly MaterialDef[];
}

/** One cover species as the tint weighs it: its colour, the share of ground it covers and its reach. */
export interface CoverSpeciesPart {
  readonly rgb: readonly [number, number, number];
  readonly coverage: number;
  readonly reachM: number;
}

/** A model's footprint (m², at scale 1): the extent across the ground (x by z) of its drawn level, of piece `piece` (null: the whole file). */
export function modelFootprintM2(g: ModelGeometry, piece: string | null): number {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of modelRenderPrimitives(g, piece)) {
    if (p.triangles.length === 0) continue;
    for (const v of p.positions) {
      x0 = Math.min(x0, v[0]);
      x1 = Math.max(x1, v[0]);
      z0 = Math.min(z0, v[2]);
      z1 = Math.max(z1, v[2]);
    }
  }
  return x1 > x0 && z1 > z0 ? (x1 - x0) * (z1 - z0) : 0;
}

/** The share of ground a species covers (uncapped): its density no more than its spacing lets stand, × footprint × mean scale². */
export function coverSpeciesCoverage(species: Pick<DressingSpecies, 'density' | 'spacing' | 'scale'>, footprintM2: number): number {
  const s = species.spacing ?? 0;
  const density = s > 0 ? Math.min(species.density, 1 / (s * s)) : species.density;
  const [a, b] = species.scale ?? [1, 1];
  // A size uniform between a and b: the mean of its square.
  return Math.max(0, density) * Math.max(0, footprintM2) * ((a * a + a * b + b * b) / 3);
}

/** A species' own reach (m): its `coverDistance`, else the cover default. */
export const coverSpeciesReachM = (species: Pick<DressingSpecies, 'coverDistance'>): number => species.coverDistance ?? SCATTER_COVER_DISTANCE_DEFAULT;

/** A material's tint from its species' parts: their colours weighed by coverage, the coverage summed (at most 1), the farthest reach (null: no part covers any ground). */
export function coverGroundTint(parts: readonly CoverSpeciesPart[]): CoverGroundTint | null {
  let sum = 0;
  let reach = 0;
  const rgb = [0, 0, 0];
  for (const p of parts) {
    if (!(p.coverage > 0)) continue;
    sum += p.coverage;
    reach = Math.max(reach, p.reachM);
    for (let k = 0; k < 3; k++) rgb[k]! += p.rgb[k]! * p.coverage;
  }
  if (sum <= 0) return null;
  return { rgb: [rgb[0]! / sum, rgb[1]! / sum, rgb[2]! / sum], share: Math.min(1, sum), reachM: reach };
}

/** A model's cover colour (linear rgb) and footprint, read once per model and piece. */
interface ModelLook {
  readonly rgb: readonly [number, number, number];
  readonly footprint: number;
}

/** A cover model's colour (the stamp's reading, its cover part) and footprint (null: its file does not read). */
async function modelLook(assetId: string, piece: string | null, reads: CoverTintReads, materials: readonly StampMaterialLike[]): Promise<ModelLook | null> {
  const m = await reads.model(assetId).catch(() => null);
  if (m === null) return null;
  const g = readModelGeometry(m.bytes, { surface: true });
  const sources = modelColourSources(m.bytes);
  if (!g.ok || typeof sources === 'string') return null;
  const picks = stampColourPicks(sources, { ...(m.materials !== undefined ? { materials: m.materials } : {}), ...(m.textures !== undefined ? { textures: m.textures } : {}) }, materials);
  const albedos = await Promise.all(picks.map(async (p) => materialMeanAlbedo(p, p.texture === null ? null : await reads.texels(p.texture).catch(() => null))));
  return { rgb: modelStampAlbedo(g.geometry, albedos).cover, footprint: modelFootprintM2(g.geometry, piece) };
}

/** Every covered voxel material's ground tint (by voxel material id): a material whose dressing grows no cover, or none that reads, has none. */
export async function voxelCoverTints(table: VoxelCoverTable, reads: CoverTintReads): Promise<Map<number, CoverGroundTint>> {
  const materials = resolveMaterialInstances(reads.materials) as unknown as StampMaterialLike[];
  const looks = new Map<string, Promise<ModelLook | null>>();
  const look = (s: DressingSpecies): Promise<ModelLook | null> => {
    const key = `${s.model}\n${s.piece ?? ''}`;
    let p = looks.get(key);
    if (p === undefined) looks.set(key, (p = modelLook(s.model, s.piece ?? null, reads, materials)));
    return p;
  };
  const byDressing = await Promise.all(
    table.dressings.map(async (d) => {
      const parts: CoverSpeciesPart[] = [];
      for (const s of d.species) {
        if (s.class !== 'cover') continue;
        const l = await look(s);
        if (l !== null) parts.push({ rgb: l.rgb, coverage: coverSpeciesCoverage(s, l.footprint), reachM: coverSpeciesReachM(s) });
      }
      return coverGroundTint(parts);
    }),
  );
  const out = new Map<number, CoverGroundTint>();
  for (const [id, i] of table.materials) {
    const t = byDressing[i];
    if (t !== null && t !== undefined) out.set(id, t);
  }
  return out;
}
