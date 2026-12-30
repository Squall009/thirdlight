/**
 * A voxel world as an exported game ships it.
 *
 * An export has no backend to read region files by range from: each world
 * a scene names ships its listed region files whole, as content-addressed
 * files (`content/sha256/<digest>`), and the build's catalog lists the
 * world (its id, grid, layout, footprint and revision) with every file's
 * name, digest and length. A game reads a file once, the first time a
 * chunk of its region is asked for, checks it against its row and then
 * serves the region's reads from those bytes ({@link wholeFileByteSource});
 * a file the world does not list is air, as on the backend. Each structure
 * grid its structure objects place ships the same way (`grids`: its id,
 * where it stands and its region files), never resampled into the world
 * grid and never with its definition or overrides.
 *
 * Pure: the read of a file is passed in (the exported page's content
 * reader, a test's disk read), so this module does no I/O of its own.
 */
import { chunkGrid, CHUNK_EDGES, isRegionFootprint, REGION_FOOTPRINTS, type ChunkEdge, type RegionFootprint } from './coords';
import { parseRegionFileName, VOXEL_GRID_ID_MAX, VOXEL_WORLD_NAME_RE, WORLD_GRID_ID, WORLD_ID_BYTES, type RegionByteSource, type RegionLayout } from './region-file';
import { RegionChunkSource } from './region-source';
import { FAR_BAKED_LEVELS, FAR_GAS_LEVELS, FAR_LIQUID_LEVELS, regionFarSource, type FarNodeSource } from './far-field';
import { FAR_MAX_LEVEL } from './far-tree';
import { SEA_MASK_FILE } from './far-liquid';
import { FAR_LIGHT_FILE_RE, FAR_LIGHT_FOLDER, FAR_LIGHT_MANIFEST, farLightManifestProblem, type FarLightManifest, type FarLightSource } from './far-light';
import { NEAR_LIGHT_FILE_RE } from './near-light';
import { gridBoxProblem } from './grid-place';
import type { CellBox } from './stroke';
import { hexToBytes } from '@thirdlight/shared';

/** One shipped region file: its name in the world grid's folder, and the digest and length of its bytes. */
export interface ShippedVoxelFile {
  readonly name: string;
  readonly digest: string;
  readonly byteLength: number;
}

/** One shipped world (the world manifest's fields, and its region files as shipped). */
export interface ShippedVoxelWorld {
  /** The world's name (`voxels/<world>/` in the project; what a `voxelWorld` component names). */
  readonly world: string;
  /** The world id the region files carry (hex). */
  readonly worldId: string;
  readonly edge: ChunkEdge;
  readonly layout: RegionLayout;
  readonly footprint: RegionFootprint;
  /** The world's revision when the build was made. */
  readonly revision: number;
  /** Its listed region files, by name; any other region is air. */
  readonly files: readonly ShippedVoxelFile[];
  /**
   * Its far cache as built at that revision (absent: none shipped, nothing
   * drawn past the near rings): the kept levels and the cache's level files,
   * named `L<level>/<region file name>` (sorted).
   */
  readonly far?: ShippedFarCache;
  /** Its placed structure grids, by id (absent: none). */
  readonly grids?: readonly ShippedVoxelGrid[];
  /**
   * Its large plants (the generated lists with the overrides applied; absent: none), drawn as stored copies of
   * their species' models: never scene objects. Their cells ship flattened into the region files with the props.
   */
  readonly plants?: readonly ShippedPlant[];
}

/** One shipped large plant: its species (its dressing's id and the species' place in its list) and where it stands. */
export interface ShippedPlant {
  readonly dressing: string;
  readonly species: number;
  /** World metres: its foot on its surface. */
  readonly at: readonly [number, number, number];
  /** Its turn about up (degrees, 0-360) and its uniform size. */
  readonly yaw: number;
  readonly scale: number;
}

/**
 * One shipped structure grid: its id (≥ 1), where it stands (its cell (0, 0, 0)'s corner in metres, and a yaw in
 * radians), its structure's box (its generator's cells, inclusive, in its own cells: where world fog gives way to the
 * grid's) and its region files.
 */
export interface ShippedVoxelGrid {
  readonly id: number;
  readonly position: readonly [number, number, number];
  readonly yawRad: number;
  readonly box: CellBox;
  readonly files: readonly ShippedVoxelFile[];
}

/** A shipped world's far cache. */
export interface ShippedFarCache {
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly files: readonly ShippedVoxelFile[];
  /**
   * The finest fine level whose bricks it ships baked (`B<level>/` below `minLevel`, every level from it up to
   * `minLevel`; far-fine-bake.ts). Absent: none, the fine levels are built while playing.
   */
  readonly bakeLevel?: number;
}

/** A shipped world's fields, in their canonical order. */
const WORLD_KEYS = 'world,worldId,edge,layout,footprint,revision,files';
/** The optional fields a shipped world may add after them, in their order: each subset of far, grids, plants. */
const OPTIONAL_WORLD_KEYS = new Set(['far', 'grids', 'plants'].reduce<string[]>((all, k) => [...all, ...all.map((s) => `${s},${k}`)], ['']));
const FILE_KEYS = 'name,digest,byteLength';
const DIGEST = /^[0-9a-f]{64}$/;
const WORLD_ID = new RegExp(`^[0-9a-f]{${WORLD_ID_BYTES * 2}}$`);

/** Region tables a world's chunk source keeps open at once (a shipped one holds each open file's bytes too, counted in its budget). */
export const OPEN_REGION_FILES = 64;

/** A shipped world rebuilt field by field, in the canonical key order. */
export function canonicalShippedVoxelWorld(w: ShippedVoxelWorld): ShippedVoxelWorld {
  return {
    world: w.world,
    worldId: w.worldId,
    edge: w.edge,
    layout: w.layout,
    footprint: w.footprint,
    revision: w.revision,
    files: sortedFiles(w.files),
    ...(w.far !== undefined ? { far: { minLevel: w.far.minLevel, maxLevel: w.far.maxLevel, files: sortedFiles(w.far.files), ...(w.far.bakeLevel !== undefined ? { bakeLevel: w.far.bakeLevel } : {}) } } : {}),
    ...(w.grids !== undefined && w.grids.length > 0 ? { grids: [...w.grids].sort((a, b) => a.id - b.id).map((g) => ({ id: g.id, position: [g.position[0], g.position[1], g.position[2]] as const, yawRad: g.yawRad, box: { minX: g.box.minX, minY: g.box.minY, minZ: g.box.minZ, maxX: g.box.maxX, maxY: g.box.maxY, maxZ: g.box.maxZ }, files: sortedFiles(g.files) })) } : {}),
    ...(w.plants !== undefined && w.plants.length > 0 ? { plants: w.plants.map((p) => ({ dressing: p.dressing, species: p.species, at: [p.at[0], p.at[1], p.at[2]] as const, yaw: p.yaw, scale: p.scale })) } : {}),
  };
}

/** A shipped plant's fields, in their canonical order. */
const PLANT_KEYS = 'dressing,species,at,yaw,scale';
/** A dressing id as a plant names it (a project resource id's form). */
const PLANT_DRESSING = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Why a shipped world's plants are not a list of plants (null: they are). */
function plantsProblem(at: string, list: unknown): string | null {
  if (!Array.isArray(list)) return `${at} is a list`;
  for (const [k, raw] of (list as unknown[]).entries()) {
    if (typeof raw !== 'object' || raw === null || Object.keys(raw).join(',') !== PLANT_KEYS) return `${at}[${k}] has the keys ${PLANT_KEYS.replace(/,/g, ', ')}`;
    const p = raw as Record<string, unknown>;
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (typeof p.dressing !== 'string' || !PLANT_DRESSING.test(p.dressing)) return `${at}[${k}].dressing is a dressing id`;
    if (typeof p.species !== 'number' || !Number.isInteger(p.species) || p.species < 0) return `${at}[${k}].species is a whole number ≥ 0`;
    if (!Array.isArray(p.at) || p.at.length !== 3 || !p.at.every(finite)) return `${at}[${k}].at is [x, y, z] in metres`;
    if (!finite(p.yaw) || p.yaw < 0 || p.yaw > 360) return `${at}[${k}].yaw is 0-360 degrees`;
    if (!finite(p.scale) || p.scale <= 0) return `${at}[${k}].scale is a positive number`;
  }
  return null;
}

function sortedFiles(files: readonly ShippedVoxelFile[]): ShippedVoxelFile[] {
  return [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((f) => ({ name: f.name, digest: f.digest, byteLength: f.byteLength }));
}

/**
 * A shipped far cache file's name: a kept level's folder (`L`: its nodes, `B`: their baked bricks, `Q`: their liquid
 * channel, far-liquid.ts, `G`: their gas channel, far-gas.ts) and a stacked region file name.
 */
const FAR_FILE_RE = /^([LBQG])(\d{1,2})\/([^/]+)$/;

/**
 * A shipped far cache file's level, region file name and whether it holds the level's baked bricks, its liquid
 * channel or its gas channel (null: not one).
 */
export function shippedFarFile(name: string): { level: number; region: string; bricks: boolean; liquid: boolean; gas: boolean } | null {
  const m = FAR_FILE_RE.exec(name);
  if (m === null || Number(m[2]) > FAR_MAX_LEVEL || parseRegionFileName('stacked', m[3]!) === null) return null;
  return { level: Number(m[2]), region: m[3]!, bricks: m[1] === 'B', liquid: m[1] === 'Q', gas: m[1] === 'G' };
}

/** The shipped file of a world's sea mask (far-liquid.ts; null: none ships, the world has no sea or its mask is not built). */
export function shippedSeaMask(w: ShippedVoxelWorld): ShippedVoxelFile | null {
  return w.far?.files.find((f) => f.name === SEA_MASK_FILE) ?? null;
}

/** Whether a shipped far file is its light's (far-light.ts): read by the page, never by the far source. */
function isLightFile(name: string): boolean {
  return name.startsWith(FAR_LIGHT_FOLDER) && (name === `${FAR_LIGHT_FOLDER}${FAR_LIGHT_MANIFEST}` || FAR_LIGHT_FILE_RE.test(name.slice(FAR_LIGHT_FOLDER.length)) || NEAR_LIGHT_FILE_RE.test(name.slice(FAR_LIGHT_FOLDER.length)));
}

/** A shipped world's baked far light (null: none ships). */
export function shippedLightSource(w: ShippedVoxelWorld, readFile: (file: ShippedVoxelFile) => Promise<Uint8Array>): FarLightSource | null {
  const files = new Map((w.far?.files ?? []).filter((f) => isLightFile(f.name)).map((f) => [f.name.slice(FAR_LIGHT_FOLDER.length), f]));
  const list = files.get(FAR_LIGHT_MANIFEST);
  if (list === undefined) return null;
  return {
    manifest: async () => {
      const v = JSON.parse(new TextDecoder().decode(await readFile(list))) as unknown;
      return farLightManifestProblem(v) === null ? (v as FarLightManifest) : null;
    },
    file: async (name) => {
      const f = files.get(name);
      return f === undefined ? null : readFile(f);
    },
  };
}

/**
 * Why a list of shipped worlds is not one (null: it is): each world once,
 * in name order, with exactly its fields; its files in name order, each a
 * region file name of its layout with a digest and a length.
 */
export function shippedVoxelWorldsProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'voxelWorlds is a list';
  let last = '';
  for (const [i, raw] of v.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return `voxelWorlds[${i}] is not an object`;
    const w = raw as Record<string, unknown>;
    const keys = Object.keys(w).join(',');
    const extra = keys.startsWith(WORLD_KEYS) ? keys.slice(WORLD_KEYS.length) : null;
    if (extra === null || !OPTIONAL_WORLD_KEYS.has(extra)) return `voxelWorlds[${i}] has the keys ${WORLD_KEYS.replace(/,/g, ', ')} (and far, grids, plants)`;
    if (typeof w.world !== 'string' || !VOXEL_WORLD_NAME_RE.test(w.world)) return `voxelWorlds[${i}].world is not a world name`;
    if (i > 0 && !(last < w.world)) return 'voxelWorlds are in ascending world name order, each once';
    last = w.world;
    if (typeof w.worldId !== 'string' || !WORLD_ID.test(w.worldId)) return `voxelWorlds[${i}].worldId is ${WORLD_ID_BYTES * 2} hex digits`;
    if (!(CHUNK_EDGES as readonly unknown[]).includes(w.edge)) return `voxelWorlds[${i}].edge is one of ${CHUNK_EDGES.join(', ')}`;
    if (w.layout !== 'stacked' && w.layout !== 'column') return `voxelWorlds[${i}].layout is stacked or column`;
    if (!isRegionFootprint(w.footprint)) return `voxelWorlds[${i}].footprint is one of ${REGION_FOOTPRINTS.join(', ')}`;
    if (typeof w.revision !== 'number' || !Number.isSafeInteger(w.revision) || w.revision < 0) return `voxelWorlds[${i}].revision is a whole number ≥ 0`;
    const files = filesProblem(`voxelWorlds[${i}].files`, w.files, (name) => parseRegionFileName(w.layout as RegionLayout, name) !== null, `a ${w.layout} region file name`);
    if (files !== null) return files;
    if (w.far !== undefined) {
      const f = w.far as Record<string, unknown> | null;
      const fk = typeof f === 'object' && f !== null ? Object.keys(f).join(',') : '';
      if (f === null || (fk !== 'minLevel,maxLevel,files' && fk !== 'minLevel,maxLevel,files,bakeLevel')) return `voxelWorlds[${i}].far has the keys minLevel, maxLevel, files (and bakeLevel)`;
      const lo = f.minLevel, hi = f.maxLevel, bake = f.bakeLevel;
      if (typeof lo !== 'number' || typeof hi !== 'number' || !Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo || hi > FAR_MAX_LEVEL) return `voxelWorlds[${i}].far levels are whole numbers 1 ≤ minLevel ≤ maxLevel ≤ ${FAR_MAX_LEVEL}`;
      if (bake !== undefined && (typeof bake !== 'number' || !Number.isInteger(bake) || bake < 0 || bake >= lo)) return `voxelWorlds[${i}].far.bakeLevel is a whole number 0 ≤ bakeLevel < minLevel`;
      const levelOk = (name: string): boolean => {
        if (name === SEA_MASK_FILE || isLightFile(name)) return true;
        const at = shippedFarFile(name);
        return at !== null && at.level <= hi && (at.level >= lo || (at.bricks && typeof bake === 'number' && at.level >= bake));
      };
      const p = filesProblem(`voxelWorlds[${i}].far.files`, f.files, levelOk, `L<level>/, B<level>/ or Q<level>/<stacked region file name> of a kept level, B<level>/ of a baked fine level, ${SEA_MASK_FILE}, or ${FAR_LIGHT_FOLDER}<light file>`);
      if (p !== null) return p;
    }
    if (w.grids !== undefined) {
      if (!Array.isArray(w.grids)) return `voxelWorlds[${i}].grids is a list`;
      let lastId = 0;
      for (const [k, g] of (w.grids as unknown[]).entries()) {
        const at = `voxelWorlds[${i}].grids[${k}]`;
        if (typeof g !== 'object' || g === null || Object.keys(g).join(',') !== 'id,position,yawRad,box,files') return `${at} has the keys id, position, yawRad, box, files (a build made before grids shipped their box is exported again)`;
        const r = g as Record<string, unknown>;
        if (typeof r.id !== 'number' || !Number.isInteger(r.id) || r.id <= lastId || r.id > VOXEL_GRID_ID_MAX) return `${at}.id is a whole number 1 … 2³² − 1, in ascending order, each once`;
        lastId = r.id;
        if (!Array.isArray(r.position) || r.position.length !== 3 || !r.position.every((v) => typeof v === 'number' && Number.isFinite(v))) return `${at}.position is [x, y, z] in metres`;
        if (typeof r.yawRad !== 'number' || !Number.isFinite(r.yawRad)) return `${at}.yawRad is a finite number`;
        const boxWhy = gridBoxProblem(r.box);
        if (boxWhy !== null) return `${at}.${boxWhy}`;
        const p = filesProblem(`${at}.files`, r.files, (name) => parseRegionFileName(w.layout as RegionLayout, name) !== null, `a ${w.layout} region file name`);
        if (p !== null) return p;
      }
    }
    if (w.plants !== undefined) {
      const p = plantsProblem(`voxelWorlds[${i}].plants`, w.plants);
      if (p !== null) return p;
    }
  }
  return null;
}

/** Why a list of shipped files is not one (null: it is): names that pass `nameOk`, ascending, each once, with a digest and a length. */
function filesProblem(at: string, list: unknown, nameOk: (name: string) => boolean, what: string): string | null {
  if (!Array.isArray(list)) return `${at} is a list`;
  let lastName = '';
  for (const [k, f] of (list as unknown[]).entries()) {
    if (typeof f !== 'object' || f === null || Object.keys(f).join(',') !== FILE_KEYS) return `${at}[${k}] has the keys name, digest, byteLength`;
    const r = f as Record<string, unknown>;
    if (typeof r.name !== 'string' || !nameOk(r.name)) return `${at}[${k}].name is not ${what}`;
    if (k > 0 && !(lastName < r.name)) return `${at} are in ascending name order, each once`;
    lastName = r.name;
    if (typeof r.digest !== 'string' || !DIGEST.test(r.digest)) return `${at}[${k}].digest is 64 lowercase hex`;
    if (typeof r.byteLength !== 'number' || !Number.isSafeInteger(r.byteLength) || r.byteLength < 1) return `${at}[${k}].byteLength is a positive whole number`;
  }
  return null;
}

/**
 * A region file read whole on its first read (`load`, once) and every read
 * served from those bytes (a copy of the range): up to `length` bytes from
 * `offset`, fewer at the end. A failed load fails this read and the next
 * one tries again. The held bytes are reported (`heldBytes`), so a world's
 * open files count in its stream budget like its tables.
 */
export function wholeFileByteSource(load: () => Promise<Uint8Array>): RegionByteSource {
  let bytes: Promise<Uint8Array> | null = null;
  let held = 0;
  return {
    heldBytes: () => held,
    read: async (offset, length) => {
      const p = (bytes ??= load());
      p.then(
        (b) => {
          if (bytes === p) held = b.length;
        },
        () => {
          if (bytes === p) bytes = null;
        },
      );
      const all = await p;
      // A copy, never a view: what a read returns may be transferred to a worker, which would detach the whole file.
      return all.slice(Math.min(offset, all.length), Math.min(offset + length, all.length));
    },
  };
}

/**
 * The far field's source of a shipped world (null: it ships no far cache):
 * each far cache file read whole through `readFile` the first time its
 * region is opened.
 */
export function shippedFarSource(w: ShippedVoxelWorld, readFile: (file: ShippedVoxelFile) => Promise<Uint8Array>): FarNodeSource | null {
  const far = w.far;
  if (far === undefined) return null;
  // Baked bricks files open at their level past FAR_BAKED_LEVELS (the far source's reads of them).
  const byLevel = new Map<number, Map<string, ShippedVoxelFile>>();
  for (const f of far.files) {
    // The sea mask is read by its own reader; the liquid channel's files open past FAR_LIQUID_LEVELS, the gas's past FAR_GAS_LEVELS.
    const at = shippedFarFile(f.name);
    if (at === null) continue;
    const key = at.gas ? FAR_GAS_LEVELS + at.level : at.liquid ? FAR_LIQUID_LEVELS + at.level : at.bricks ? FAR_BAKED_LEVELS + at.level : at.level;
    let m = byLevel.get(key);
    if (m === undefined) byLevel.set(key, (m = new Map()));
    m.set(at.region, f);
  }
  const listOf = (bricks: boolean): Array<{ level: number; regions: string[] }> =>
    [...byLevel]
      .filter(([k]) => k < FAR_LIQUID_LEVELS && k >= FAR_BAKED_LEVELS === bricks)
      .sort((a, b) => a[0] - b[0])
      .map(([k, m]) => ({ level: bricks ? k - FAR_BAKED_LEVELS : k, regions: [...m.keys()].sort() }));
  const levels = listOf(false);
  // Fine levels (below minLevel) ship whole, from the bake level up (an export never ships part of one).
  const bricks = listOf(true).filter((l) => l.level >= far.minLevel);
  const fine = listOf(true).filter((l) => l.level < far.minLevel && far.bakeLevel !== undefined && l.level >= far.bakeLevel);
  const channel = (from: number, to: number): Array<{ level: number; regions: string[] }> => [...byLevel].filter(([k]) => k >= from && k < to).sort((a, b) => a[0] - b[0]).map(([k, m]) => ({ level: k - from, regions: [...m.keys()].sort() }));
  const liquid = channel(FAR_LIQUID_LEVELS, FAR_GAS_LEVELS);
  const gas = channel(FAR_GAS_LEVELS, Infinity);
  return regionFarSource({
    worldId: hexToBytes(w.worldId),
    grid: chunkGrid(w.edge),
    footprint: w.footprint,
    minLevel: far.minLevel,
    maxLevel: far.maxLevel,
    levels,
    ...(bricks.length > 0 ? { bricks } : {}),
    ...(fine.length > 0 ? { fine } : {}),
    ...(liquid.length > 0 ? { liquid } : {}),
    ...(gas.length > 0 ? { gas } : {}),
    maxOpen: OPEN_REGION_FILES,
    open: (level, name) => {
      const f = byLevel.get(level)?.get(name);
      return f === undefined ? null : wholeFileByteSource(() => readFile(f));
    },
  });
}

/**
 * The chunk source of a shipped world's grid (`gridId`; default the world
 * grid): each listed file read whole through `readFile` (which checks it
 * against its row) the first time its region is opened; regions not listed
 * are air.
 */
export function shippedChunkSource(w: ShippedVoxelWorld, readFile: (file: ShippedVoxelFile) => Promise<Uint8Array>, gridId: number = WORLD_GRID_ID): RegionChunkSource {
  const files = gridId === WORLD_GRID_ID ? w.files : (w.grids?.find((g) => g.id === gridId)?.files ?? []);
  const byName = new Map(files.map((f) => [f.name, f]));
  return new RegionChunkSource({
    worldId: hexToBytes(w.worldId),
    gridId,
    grid: chunkGrid(w.edge),
    layout: w.layout,
    footprint: w.footprint,
    maxOpen: OPEN_REGION_FILES,
    open: (name) => {
      const f = byName.get(name);
      return f === undefined ? null : wholeFileByteSource(() => readFile(f));
    },
  });
}
