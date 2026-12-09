/**
 * What the ground of a covered voxel material is tinted toward where its cover ends: its cover's mean colour, the
 * share of the ground the cover hides and how far the cover reaches (the surface's cover tint block, three-adapter
 * `voxel-cover-tint.ts`). Worked out where a page makes its cover table, from what the page already reads: the cover
 * species' model files and the textures their materials draw.
 *
 * **Colour** is what the model draws: each of its materials read as the stamp reads it ({@link modelColourSources} →
 * {@link stampColourPicks}: its mapped project material's colour and map, else its extracted texture, else the file's
 * own), but the texture read where the model's own UVs fall, a texel a triangle of its drawn level (the texel under
 * the triangle's middle, weighed by how much of it the material draws, `texelOpacity`), not the texture's mean: cover
 * plants share one atlas, and its mean is every plant's colour at once (a meadow's tint would be its pebbles' and
 * flowers' too). A primitive without UVs, or a texture that did not read, gives its factor. A material's cover colour
 * is its species' colours weighed by how much ground each covers.
 *
 * **Share**: a species covers its density (no more than its spacing lets stand: one a spacing²) × its model's
 * footprint (what its drawn level hides seen from above) × its mean scale², the species summed and capped at 1.
 *
 * **Reach**: the farthest of the species' own distances (`coverDistance`, absent the cover default). The world's
 * reach caps it where it is drawn (the surface's uniform), as it caps the plants.
 *
 * Nothing is stored: made again each time a page makes its cover table. Pure but for the reads the host hands in.
 */
import type { DressingSpecies } from './dressing';
import { resolveMaterialInstances, type MaterialDef } from './materials';
import { modelRenderPrimitives, readModelGeometry, type ModelGeometry } from './model-collision';
import { modelColourSources, stampColourPicks, texelOpacity, type StampColourPick, type StampMaterialLike } from './prop-stamp-build';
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
  /** A level of a texture a model's material draws, RGBA (sRGB bytes, row 0 the image's top; null: not read: the factor alone). */
  texels(texture: NonNullable<StampColourPick['texture']>): Promise<CoverTexels | null>;
  /** The project's material records, as stored (instances resolved here). */
  readonly materials: readonly MaterialDef[];
}

/** A texture level's RGBA texels. */
export interface CoverTexels {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** An sRGB byte as linear light. */
const linear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/**
 * The colour a model draws (linear rgb): over its drawn level's triangles, each the colour of its material's pick
 * (by material index) × the texel under its UVs' middle (repeating, nearest), weighed by how much of that texel the
 * material draws; mid grey when nothing is drawn.
 */
export function modelDrawnAlbedo(g: ModelGeometry, picks: readonly StampColourPick[], texels: readonly (CoverTexels | null)[]): [number, number, number] {
  const sum = [0, 0, 0];
  let weight = 0;
  for (const p of modelRenderPrimitives(g, null)) {
    const m = typeof p.materialIndex === 'number' ? p.materialIndex : -1;
    const pick = picks[m];
    const t = texels[m] ?? null;
    const factor = pick?.factor ?? [0.5, 0.5, 0.5];
    for (const tri of p.triangles) {
      let w = 1;
      let c: readonly number[] = factor;
      if (t !== null && p.uv !== undefined && p.uv !== null && pick !== undefined) {
        const u = (p.uv[tri[0] * 2]! + p.uv[tri[1] * 2]! + p.uv[tri[2] * 2]!) / 3;
        const v = (p.uv[tri[0] * 2 + 1]! + p.uv[tri[1] * 2 + 1]! + p.uv[tri[2] * 2 + 1]!) / 3;
        const x = ((Math.floor(u * t.width) % t.width) + t.width) % t.width;
        const y = ((Math.floor(v * t.height) % t.height) + t.height) % t.height;
        const i = (y * t.width + x) * 4;
        w = texelOpacity(pick.alpha, t.data[i + 3]!);
        c = [factor[0]! * linear(t.data[i]!), factor[1]! * linear(t.data[i + 1]!), factor[2]! * linear(t.data[i + 2]!)];
      }
      if (w === 0) continue;
      weight += w;
      for (let k = 0; k < 3; k++) sum[k]! += c[k]! * w;
    }
  }
  return weight > 0 ? [sum[0]! / weight, sum[1]! / weight, sum[2]! / weight] : [0.5, 0.5, 0.5];
}

/** One cover species as the tint weighs it: its colour, the share of ground it covers and its reach. */
export interface CoverSpeciesPart {
  readonly rgb: readonly [number, number, number];
  readonly coverage: number;
  readonly reachM: number;
}

/**
 * A model's footprint (m², at scale 1): the area its drawn level's triangles (of piece `piece`; null: the whole file)
 * hide seen from above, each triangle's area projected on the ground. Not its box: a clump's blades stand apart, and a
 * box would call a sparse tuft a solid mat (the Basic Kit's grass: 0.03 m² against a 0.17 m² box).
 */
export function modelFootprintM2(g: ModelGeometry, piece: string | null): number {
  let sum = 0;
  for (const p of modelRenderPrimitives(g, piece)) {
    for (const t of p.triangles) {
      const a = p.positions[t[0]]!, b = p.positions[t[1]]!, c = p.positions[t[2]]!;
      sum += Math.abs((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])) / 2;
    }
  }
  return sum;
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

/** A cover model's colour (as it draws, {@link modelDrawnAlbedo}) and footprint (null: its file does not read). */
async function modelLook(assetId: string, piece: string | null, reads: CoverTintReads, materials: readonly StampMaterialLike[]): Promise<ModelLook | null> {
  const m = await reads.model(assetId).catch(() => null);
  if (m === null) return null;
  const g = readModelGeometry(m.bytes, { surface: true });
  const sources = modelColourSources(m.bytes);
  if (!g.ok || typeof sources === 'string') return null;
  const picks = stampColourPicks(sources, { ...(m.materials !== undefined ? { materials: m.materials } : {}), ...(m.textures !== undefined ? { textures: m.textures } : {}) }, materials);
  const texels = await Promise.all(picks.map(async (p) => (p.texture === null ? null : await reads.texels(p.texture).catch(() => null))));
  return { rgb: modelDrawnAlbedo(g.geometry, picks, texels), footprint: modelFootprintM2(g.geometry, piece) };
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
