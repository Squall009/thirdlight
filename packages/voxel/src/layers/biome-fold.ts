/**
 * A biome layer's fold: per column, the biome after the border blend, then
 * the first of its rules that holds there gives the material of the top
 * surface's fill-role cells down to the biome's depth (none holds: its
 * fallback). A column of biome 0, or of an id the layer's table does not
 * name a biome for, passes.
 *
 * **Rules** are the scatter's conditions (dressing-rules.ts, the one rule
 * language), read on the composite below the layer by the surface fields
 * (surface-fields.ts): every column's choice is made before any is painted,
 * so a rule reading `materialEdge` reads the ground below, never its
 * neighbours' new paint. A rule holds where its share beats the column's
 * hash (column-hash.ts), so a rule's `fade` thins it into the next rule.
 *
 * **The border blend**: within `widthM` of a 1 m sample of another biome a
 * column takes that biome where value noise of `jitterM` scale (the shared
 * `valueNoise01`, on the blend's seed) is under half of what is left of the
 * width: half the columns at the border, none at `widthM` out, on both
 * sides of it. The border so breaks into patches of each biome's ground. Its
 * read of the grid reaches `widthM` round a column: the kind's source reach.
 *
 * Pure: typed data in, cells changed in place.
 */
import { valueNoise01 } from '@thirdlight/shared';
import { VOXEL_SIZE_M } from '../coords';
import { dressingRule, dressingShare, dressingWhyNot, type DressingConditions, type DressingRule, type DressingWhyNot } from '../dressing-rules';
import { MATERIAL_ID_MAX } from '../record';
import { SURFACE_NO_ROW, surfaceFieldsOf, surfacePointOut, surfaceTable, surfaceTop, type SurfacePoint } from '../surface-fields';
import { layerColumnHash } from './column-hash';
import { paintColumnTop, type FoldBox } from './column-writer';
import { blendColumns } from './kinds';
import { BIOME_GRID } from './layer-format';

/** A column reader of a 2D layer's grid (fold.ts's, restated so this module does not import the fold). */
interface GridReader {
  value(channel: number, x: number, z: number): number;
}

/** A biome layer's border blend: the band's width and its patches' size (metres) and the noise's seed. */
export interface BiomeBlend {
  readonly widthM: number;
  readonly jitterM: number;
  readonly seed: number;
}

/** The blend a new biome layer starts with (engine defaults). */
export const BIOME_BLEND_DEFAULTS: BiomeBlend = Object.freeze({ widthM: 12, jitterM: 3, seed: 0 });

/** A biome as the fold reads it: what the resource holds of its ground. */
export interface BiomeFoldEntry {
  readonly depthM: number;
  readonly rules: ReadonlyArray<{ readonly material: number; readonly conditions?: DressingConditions }>;
  readonly fallback: number;
}

interface ReadyBiome {
  readonly depthCells: number;
  readonly rules: ReadonlyArray<{ readonly material: number; readonly rule: DressingRule }>;
  readonly fallback: number;
  /** Whether a rule reads a distance field (the search round a column is made only then). */
  readonly distances: boolean;
}

/** Metres a biome grid's sample covers on a side. */
export const BIOME_SAMPLE_M = BIOME_GRID.sampleCells * VOXEL_SIZE_M;

function ready(b: BiomeFoldEntry): ReadyBiome {
  const rules = b.rules.map((r) => ({ material: r.material, rule: dressingRule(r.conditions) }));
  return { depthCells: Math.max(1, Math.ceil(b.depthM / VOXEL_SIZE_M)), rules, fallback: b.fallback, distances: rules.some((r) => r.rule.distances) };
}

/**
 * The biome id each column of the box takes after the blend (index `x · sz + z`, as the box's columns). `grid` reads
 * the layer's ids by world column.
 */
export function blendedBiomeIds(grid: GridReader, box: Pick<FoldBox, 'ox' | 'oz' | 'sx' | 'sz'>, blend: BiomeBlend): Uint16Array {
  const S = BIOME_GRID.sampleCells;
  const out = new Uint16Array(box.sx * box.sz);
  // Samples searched round a column's own: every cell of one lies within the layer's source reach of the column, so
  // a change to the grid moves no column farther than that.
  const cells = blendColumns({ blend });
  const reach = cells > 0 ? Math.floor((cells - 1) / S) : 0;
  // The samples under the box, and `reach` more round them, read once.
  const s0x = Math.floor(box.ox / S) - reach;
  const s0z = Math.floor(box.oz / S) - reach;
  const nx = Math.floor((box.ox + box.sx - 1) / S) - s0x + reach + 1;
  const nz = Math.floor((box.oz + box.sz - 1) / S) - s0z + reach + 1;
  const ids = new Uint16Array(nx * nz);
  let mixed = false;
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) {
      ids[i * nz + k] = grid.value(0, (s0x + i) * S, (s0z + k) * S);
      if (ids[i * nz + k] !== ids[0]) mixed = true;
    }
  }
  const own = (ix: number, iz: number): number => ids[(Math.floor((box.ox + ix) / S) - s0x) * nz + Math.floor((box.oz + iz) / S) - s0z]!;
  if (!mixed || reach === 0) {
    for (let ix = 0; ix < box.sx; ix++) for (let iz = 0; iz < box.sz; iz++) out[ix * box.sz + iz] = own(ix, iz);
    return out;
  }
  // Per sample under the box: the nearest sample of another biome within the width (its id, and the distance in metres from the border).
  const fx = Math.floor(box.ox / S) - s0x;
  const fz = Math.floor(box.oz / S) - s0z;
  const lx = nx - 2 * reach;
  const lz = nz - 2 * reach;
  const other = new Uint16Array(lx * lz);
  const dist = new Float32Array(lx * lz).fill(Number.POSITIVE_INFINITY);
  const r2 = reach * reach;
  for (let i = 0; i < lx; i++) {
    for (let k = 0; k < lz; k++) {
      const a = ids[(i + fx) * nz + k + fz]!;
      let best = r2 + 1;
      let id = a;
      for (let di = -reach; di <= reach; di++) {
        for (let dk = -reach; dk <= reach; dk++) {
          const d2 = di * di + dk * dk;
          if (d2 >= best) continue;
          const b = ids[(i + fx + di) * nz + k + fz + dk]!;
          if (b === a) continue;
          best = d2;
          id = b;
        }
      }
      if (id === a) continue;
      other[i * lz + k] = id;
      // The border lies halfway between the two samples' centres.
      dist[i * lz + k] = Math.max(0, Math.sqrt(best) - 0.5) * BIOME_SAMPLE_M;
    }
  }
  for (let ix = 0; ix < box.sx; ix++) {
    for (let iz = 0; iz < box.sz; iz++) {
      const x = box.ox + ix;
      const z = box.oz + iz;
      const s = (Math.floor(x / S) - s0x - fx) * lz + Math.floor(z / S) - s0z - fz;
      const d = dist[s]!;
      const c = ix * box.sz + iz;
      out[c] = own(ix, iz);
      if (!(d < blend.widthM)) continue;
      const n = valueNoise01(((x + 0.5) * VOXEL_SIZE_M) / blend.jitterM, ((z + 0.5) * VOXEL_SIZE_M) / blend.jitterM, blend.seed);
      if (n < 0.5 * (1 - d / blend.widthM)) out[c] = other[s]!;
    }
  }
  return out;
}

/** A mask's weight at a column (255: whole, also with no mask). */
const maskAt = (mask: GridReader | null, x: number, z: number): number => (mask === null ? 255 : mask.value(0, x, z));

/** Whether the mask keeps the layer at a column: a dither of its weight, on bits of the hash the rules' threshold does not read. */
function maskKeeps(mask: GridReader | null, x: number, z: number, hash: number): boolean {
  const m = maskAt(mask, x, z);
  return !(m === 0 || (m < 255 && m <= (hash >>> 16) % 255));
}

/** The share (times 255) a rule must beat at a column to win there. */
const ruleThreshold = (hash: number): number => hash % 255;

/** The first rule whose share beats the threshold at surface `p` (metres xm, zm), or −1: the fallback. */
function winningRule(b: ReadyBiome, p: SurfacePoint, threshold: number, xm: number, zm: number): number {
  for (let i = 0; i < b.rules.length; i++) if (dressingShare(b.rules[i]!.rule, p, xm, zm) * 255 > threshold) return i;
  return -1;
}

/**
 * The biome layer `layerId` folded over the box, in place: `biomes` maps the layer's grid ids to their biomes (an id
 * it leaves out passes). Returns the cells it changed.
 */
export function foldBiome(box: FoldBox, layerId: number, grid: GridReader, mask: GridReader | null, blend: BiomeBlend, biomes: ReadonlyMap<number, BiomeFoldEntry>, worldSeed: number): number {
  if (biomes.size === 0) return 0;
  const ids = blendedBiomeIds(grid, box, blend);
  const table = new Map<number, ReadyBiome>();
  for (const id of new Set(ids)) {
    const b = biomes.get(id);
    if (id !== 0 && b !== undefined) table.set(id, ready(b));
  }
  if (table.size === 0) return 0;
  const surfaces = surfaceTable({ sx: box.sx, sy: box.sy, sz: box.sz, ox: box.ox, oy: box.oy, oz: box.oz, cellM: VOXEL_SIZE_M, values: box.values });
  const p = surfacePointOut();
  const pick = new Uint16Array(box.sx * box.sz);
  const depth = new Uint8Array(box.sx * box.sz);
  for (let ix = 0; ix < box.sx; ix++) {
    for (let iz = 0; iz < box.sz; iz++) {
      const c = ix * box.sz + iz;
      const b = table.get(ids[c]!);
      if (b === undefined) continue;
      const x = box.ox + ix;
      const z = box.oz + iz;
      const hash = layerColumnHash(worldSeed, layerId, x, z);
      // A mask keeps a dither of its weight, on bits of the hash the rules' threshold does not read.
      if (!maskKeeps(mask, x, z, hash)) continue;
      const top = surfaceTop(surfaces, ix, iz);
      if (top === SURFACE_NO_ROW) continue;
      surfaceFieldsOf(surfaces, ix, iz, top, b.distances, p);
      const won = winningRule(b, p, ruleThreshold(hash), (x + 0.5) * VOXEL_SIZE_M, (z + 0.5) * VOXEL_SIZE_M);
      const material = won < 0 ? b.fallback : b.rules[won]!.material;
      if (material === 0 || material > MATERIAL_ID_MAX) continue;
      pick[c] = material;
      depth[c] = Math.min(255, b.depthCells);
    }
  }
  let changed = 0;
  for (let c = 0; c < pick.length; c++) if (pick[c] !== 0) changed += paintColumnTop(box, c, pick[c]!, depth[c]!);
  return changed;
}

/** Why a rule did not win at a column: its first failing condition, or `thinned` (it holds, but its share there did not beat the column's hash: a fade). */
export type BiomeRuleWhyNot = DressingWhyNot | 'thinned';

/** One rule as the probe read it, up to the one that won. */
export interface BiomeRuleProbe {
  readonly index: number;
  readonly material: number;
  /** Its share at the surface, 0 … 1. */
  readonly share: number;
  /** Null for the rule that won. */
  readonly why: BiomeRuleWhyNot | null;
}

/** What a biome layer does at one column, and why: the fold's own choices read back. */
export interface BiomeProbe {
  /** The grid's id at the column's sample, and the id the border blend gave the column. */
  readonly own: number;
  readonly id: number;
  /** The layer's mask keeps it off here. */
  readonly masked: boolean;
  /** The surface below the layer the rules read (null: no top surface there). */
  readonly point: SurfacePoint | null;
  /** The share a rule had to beat here (0 … 1: the column's hash). */
  readonly threshold: number;
  /** The rules read in order, up to and with the one that won. */
  readonly rules: readonly BiomeRuleProbe[];
  /** The rule that won (−1: none, the fallback gave the material); null: the layer passes here (no biome, masked or no surface). */
  readonly won: number | null;
  /** The material it gives the top surface (0: it passes). */
  readonly material: number;
}

/**
 * The biome layer at world column (x, z), read as {@link foldBiome} reads it: `box` holds the composite below the
 * layer round the column (its ring at least the kind's composite reach; null: nothing below there).
 */
export function biomeProbeAt(box: FoldBox | null, layerId: number, grid: GridReader, mask: GridReader | null, blend: BiomeBlend, biomes: ReadonlyMap<number, BiomeFoldEntry>, worldSeed: number, x: number, z: number): BiomeProbe {
  const S = BIOME_GRID.sampleCells;
  const own = grid.value(0, Math.floor(x / S) * S, Math.floor(z / S) * S);
  const id = blendedBiomeIds(grid, { ox: x, oz: z, sx: 1, sz: 1 }, blend)[0]!;
  const hash = layerColumnHash(worldSeed, layerId, x, z);
  const threshold = ruleThreshold(hash);
  const masked = !maskKeeps(mask, x, z, hash);
  const entry = biomes.get(id);
  const none: BiomeProbe = { own, id, masked, point: null, threshold: threshold / 255, rules: [], won: null, material: 0 };
  if (id === 0 || entry === undefined || masked || box === null) return none;
  const b = ready(entry);
  const surfaces = surfaceTable({ sx: box.sx, sy: box.sy, sz: box.sz, ox: box.ox, oy: box.oy, oz: box.oz, cellM: VOXEL_SIZE_M, values: box.values });
  const ix = x - box.ox;
  const iz = z - box.oz;
  const top = surfaceTop(surfaces, ix, iz);
  if (top === SURFACE_NO_ROW) return none;
  const p = surfaceFieldsOf(surfaces, ix, iz, top, true, surfacePointOut());
  const xm = (x + 0.5) * VOXEL_SIZE_M;
  const zm = (z + 0.5) * VOXEL_SIZE_M;
  const won = winningRule(b, p, threshold, xm, zm);
  const read = won < 0 ? b.rules : b.rules.slice(0, won + 1);
  const rules = read.map((r, index): BiomeRuleProbe => {
    const share = dressingShare(r.rule, p, xm, zm);
    return { index, material: r.material, share, why: index === won ? null : (dressingWhyNot(r.rule, p, xm, zm) ?? 'thinned') };
  });
  const material = won < 0 ? b.fallback : b.rules[won]!.material;
  return { own, id, masked, point: { ...p }, threshold: threshold / 255, rules, won, material: material > MATERIAL_ID_MAX ? 0 : material };
}
