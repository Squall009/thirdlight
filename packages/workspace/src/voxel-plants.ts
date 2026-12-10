/**
 * The large-plant set of a voxel world as the backend makes and keeps it
 * (the set itself is project-model large-plants.ts): `voxels/<world>/plants/`
 * holds a generated list a 256 m tile (`tile_<tx>_<tz>.json`, stored to be
 * read, made again whenever it is gone or its inputs change) and the
 * overrides (`overrides.json`, authoring data, written by the plant commands
 * on the project's one undo line).
 *
 * **A tile's job** ({@link plantTileJob}) reads the world as the set must see
 * it: its region files and its structure grids where their objects stand,
 * without any prop overlay (so the set never reads its own plants), with the
 * hand-placed props' whole cells laid in (handed over with the job: a plant
 * keeps off a trunk's or a rock's foot). It reads cells point by point as
 * the scatter core asks, a bounded number of decoded chunks held, so a tile
 * with a 100 m spacing reads no box of its whole reach. It is plain data in
 * and out: the backend runs it on its far cache worker threads.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { decodePlantOverrides, decodePlantTile, effectivePlants, encodePlantTile, largePlantsOfTile, NO_PLANT_OVERRIDES, PLANT_TILE_M, plantKey, plantsByTile, plantTileKey, plantTileOf, type PlantTileList, type PointSurfaceSource, type VoxelCoverTable } from '@thirdlight/project-model';
import { chunksPerRegionSide, composePropValue, createDenseChunk, denseRecordAt, localIndex, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE, type DenseChunk, type FarCells, type GridPlacement, type ShippedPlant } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { sameStamp, STAMP_RACY_MS, stampOf, type Stamp } from './file-stamps';
import { FarWorldSource } from './voxel-far-cache';
import { replaceFile } from './voxel-world-files';
import { VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';

/** The folder of a world's plant files, under its folder. */
export const PLANTS_FOLDER = 'plants';
/** The overrides file in it. */
export const PLANT_OVERRIDES_FILE = 'overrides.json';

const TILE_FILE_RE = /^tile_(-?\d{1,6})_(-?\d{1,6})\.json$/;

/** A tile's list file name. */
export function plantTileFile(tile: readonly [number, number]): string {
  return `tile_${tile[0]}_${tile[1]}.json`;
}

/**
 * Decoded chunks a tile's job holds at once (about 0.2 MB each at 32 cells): a memory bound of one job, the reads
 * running along the core's candidate rows, so a tile of any reach is read in bounded memory.
 */
const CHUNKS_HELD = 384;

/** One tile to make. */
export interface PlantTileTask {
  readonly worldDir: string;
  /** Where the world's structure grids stand (their objects' places). */
  readonly grids: readonly GridPlacement[];
  readonly tile: readonly [number, number];
  readonly table: VoxelCoverTable;
  /** The hand-placed props' whole cells within the tile's reach: world cells and their values, 4 numbers each (x, y, z, value as int32). */
  readonly whole: Int32Array;
}

/** A tile made: its list file's bytes (null: no plant there) and what it took. */
export interface PlantTileResult {
  readonly tile: readonly [number, number];
  readonly bytes: Uint8Array | null;
  readonly plants: number;
  readonly ms: number;
}

/**
 * A world's cells as the large-plant set reads them, point by point: the
 * world read through `src` (no overlay), the hand-placed props' cells in
 * `whole` composed over it (`composePropValue`, as every reader composes).
 */
export function plantCellSource(src: FarWorldSource, whole: Int32Array): PointSurfaceSource {
  const g = src.grid;
  const sh = g.shift;
  const e = g.edge;
  const side = chunksPerRegionSide(g, src.manifest.footprint);
  const regionShift = Math.log2(side);
  const laid = new Map<string, Array<[number, number]>>();
  for (let i = 0; i + 3 < whole.length; i += 4) {
    const x = whole[i]!, y = whole[i + 1]!, z = whole[i + 2]!;
    const key = `${x >> sh},${y >> sh},${z >> sh}`;
    (laid.get(key) ?? laid.set(key, []).get(key)!).push([localIndex(g, x & g.mask, y & g.mask, z & g.mask), whole[i + 3]! >>> 0]);
  }
  const held = new Map<string, FarCells>();
  const load = (cx: number, cy: number, cz: number, key: string): FarCells => {
    let c = src.chunk(cx, cy, cz);
    const props = laid.get(key);
    if (props !== undefined) {
      const d: DenseChunk = createDenseChunk(g);
      if (typeof c === 'number') {
        d.material.fill(valueMaterial(c));
        d.role.fill(valueRole(c));
        d.shape.fill(valueShape(c));
        d.wetness.fill(valueWetness(c));
      } else if (c !== null) {
        d.material.set(c.material);
        d.role.set(c.role);
        d.shape.set(c.shape);
        d.wetness.set(c.wetness);
      }
      for (const [i, v] of props) {
        const out = composePropValue(denseRecordAt(d, i), v);
        d.material[i] = valueMaterial(out);
        d.role[i] = valueRole(out);
        d.shape[i] = valueShape(out);
        d.wetness[i] = valueWetness(out);
      }
      c = d;
    }
    if (held.size >= CHUNKS_HELD) held.delete(held.keys().next().value!);
    held.set(key, c);
    return c;
  };
  // Reads run along columns: the last chunk asked is remembered.
  let lk = '';
  let lc: FarCells = null;
  const chunkAt = (cx: number, cy: number, cz: number): FarCells => {
    const key = `${cx},${cy},${cz}`;
    if (key === lk) return lc;
    let c = held.get(key);
    if (c === undefined) c = load(cx, cy, cz, key);
    lk = key;
    lc = c;
    return c;
  };
  /** A chunk column's rows that can hold anything: the region rows its column holds, as chunk rows (inclusive), or null. */
  const rows = new Map<string, [number, number] | null>();
  const rowsOf = (cx: number, cz: number): [number, number] | null => {
    const key = `${cx},${cz}`;
    let r = rows.get(key);
    if (r === undefined) {
      const list = src.columnRows(cx >> regionShift, cz >> regionShift);
      r = list.length === 0 ? null : [list[0]! * side, (list[list.length - 1]! + 1) * side - 1];
      rows.set(key, r);
    }
    return r;
  };
  const tops = new Map<string, number>();
  return {
    cellM: VOXEL_SIZE_M,
    value: (x, y, z) => {
      const c = chunkAt(x >> sh, y >> sh, z >> sh);
      return c === null ? 0 : typeof c === 'number' ? c : denseRecordAt(c, localIndex(g, x & g.mask, y & g.mask, z & g.mask));
    },
    top: (x, z) => {
      const cx = x >> sh;
      const cz = z >> sh;
      const key = `${cx},${cz}`;
      let t = tops.get(key);
      if (t === undefined) {
        const r = rowsOf(cx, cz);
        t = r === null ? -1 : r[0] * e - 1;
        if (r !== null) for (let cy = r[1]; cy >= r[0]; cy--) if (chunkAt(cx, cy, cz) !== null) {
          t = (cy + 1) * e - 1;
          break;
        }
        tops.set(key, t);
      }
      return t;
    },
    bottom: (x, z) => {
      const r = rowsOf(x >> sh, z >> sh);
      return r === null ? 0 : r[0] * e;
    },
  };
}

/** A tile made from the world's files as they are now (the job a worker thread runs). */
export function plantTileJob(task: PlantTileTask): PlantTileResult {
  const t0 = performance.now();
  const src = new FarWorldSource(task.worldDir, task.grids, false);
  const plants = largePlantsOfTile(plantCellSource(src, task.whole), task.tile, task.table);
  const bytes = encodePlantTile({ plantsFormat: 1, tile: task.tile, plants });
  return { tile: task.tile, bytes, plants: plants.length, ms: performance.now() - t0 };
}

/** Tile jobs in this thread, answered in order, the event loop given back between tiles. */
export async function* inThreadPlantTiles(tasks: readonly PlantTileTask[]): AsyncIterable<PlantTileResult> {
  for (const t of tasks) {
    yield plantTileJob(t);
    await new Promise((ok) => setImmediate(ok));
  }
}

/** The tiles (tx, tz) a world's ground can hold plants in: every tile its region columns and its placed grids' columns meet. */
export function worldPlantTiles(worldDir: string, grids: readonly GridPlacement[]): Array<[number, number]> {
  const src = new FarWorldSource(worldDir, grids, false);
  const regionM = src.manifest.footprint * VOXEL_SIZE_M;
  const out = new Map<string, [number, number]>();
  for (const [rx, rz] of src.columns()) {
    const x0 = Math.floor((rx * regionM) / PLANT_TILE_M);
    const z0 = Math.floor((rz * regionM) / PLANT_TILE_M);
    const x1 = Math.ceil(((rx + 1) * regionM) / PLANT_TILE_M) - 1;
    const z1 = Math.ceil(((rz + 1) * regionM) / PLANT_TILE_M) - 1;
    for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) out.set(`${tx},${tz}`, [tx, tz]);
  }
  return [...out.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/** A tile list as last decoded, with its file's stamp then and when it was read (the racy-stamp rule). */
interface HeldList {
  readonly stamp: Stamp;
  readonly readAtMs: number;
  readonly list: PlantTileList | null;
}

/** Decoded tile lists by world folder and file name, kept between steps: a list is decoded again only when its file's stamp changed. */
const heldLists = new Map<string, Map<string, HeldList>>();

/**
 * Lets go of the lists held for the world folders at or under `folder` (a project's folder when it closes, a world's
 * when it is moved aside or renamed; absent: every one), so they live only while their project is open.
 */
export function dropPlantLists(folder?: string): void {
  if (folder === undefined) return heldLists.clear();
  const under = folder.endsWith(sep) ? folder : folder + sep;
  for (const dir of [...heldLists.keys()]) if (dir === folder || dir.startsWith(under)) heldLists.delete(dir);
}

/** How many world folders hold decoded lists now (the tests read it). */
export const heldPlantListFolders = (): number => heldLists.size;

/** Tile list files read: decoded from disk against those held (the tests and the bench read it). */
export const plantListReads = { files: 0, held: 0 };

/**
 * A world's stored tile lists, by file name (a file that does not read is left out: it is made again on the next
 * generation). A list whose file has the stamp it had when it was decoded is not read again (file-stamps.ts: size,
 * times and inode; a stamp taken within {@link STAMP_RACY_MS} of a write is not trusted).
 */
export function readPlantLists(worldDir: string): Map<string, PlantTileList> {
  const dir = join(worldDir, PLANTS_FOLDER);
  const out = new Map<string, PlantTileList>();
  if (!existsSync(dir)) {
    heldLists.delete(worldDir);
    return out;
  }
  const was = heldLists.get(worldDir) ?? new Map<string, HeldList>();
  const now = new Map<string, HeldList>();
  for (const name of readdirSync(dir).sort()) {
    if (!TILE_FILE_RE.test(name)) continue;
    const path = join(dir, name);
    let stamp: Stamp;
    try {
      stamp = stampOf(statSync(path));
    } catch {
      continue;
    }
    const h = was.get(name);
    let held: HeldList;
    if (h !== undefined && sameStamp(h.stamp, stamp) && h.stamp.mtimeMs <= h.readAtMs - STAMP_RACY_MS) {
      plantListReads.held++;
      held = h;
    } else {
      const readAtMs = Date.now();
      let list: PlantTileList | null = null;
      try {
        list = decodePlantTile(new Uint8Array(readFileSync(path)));
      } catch {
        // A damaged list is rebuildable: the next generation of its tile writes it again.
      }
      plantListReads.files++;
      held = { stamp, readAtMs, list };
    }
    now.set(name, held);
    if (held.list !== null) out.set(name, held.list);
  }
  heldLists.set(worldDir, now);
  return out;
}

/** The overrides file's bytes (null: none). */
export function readPlantOverrideBytes(worldDir: string): Uint8Array | null {
  const path = join(worldDir, PLANTS_FOLDER, PLANT_OVERRIDES_FILE);
  return existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
}

/** The overrides as stored (none where the file is absent; throws on a malformed file). */
export function readPlantOverrides(worldDir: string): ReturnType<typeof decodePlantOverrides> {
  return decodePlantOverrides(readPlantOverrideBytes(worldDir));
}

/** Writes a tile's list where it differs from the file (null: no plant there, the file goes); true when the file changed. */
export function writePlantTile(worldDir: string, tile: readonly [number, number], bytes: Uint8Array | null): boolean {
  const dir = join(worldDir, PLANTS_FOLDER);
  const name = plantTileFile(tile);
  const path = join(dir, name);
  const before = existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
  if (before === null ? bytes === null : bytes !== null && before.length === bytes.length && before.every((b, i) => b === bytes[i])) return false;
  if (bytes !== null) mkdirSync(dir, { recursive: true });
  const r = replaceFile(dir, name, bytes, before === null ? null : sha256HexNative(before));
  if (!r.ok) throw new Error(`plant list ${name}: ${r.why}`);
  return true;
}

/**
 * A world's plants as its files hold them now, overrides applied (`effectivePlants`), and the misfits; null where it
 * has no plant file. A malformed overrides file holds no override here (the plant commands refuse to write over it).
 */
export function worldPlants(worldDir: string): ReturnType<typeof effectivePlants> | null {
  const lists = readPlantLists(worldDir);
  let overrides = NO_PLANT_OVERRIDES;
  try {
    overrides = readPlantOverrides(worldDir);
  } catch {
    // Read as none, as the overlay writer reads it: what is drawn and shipped is what is stamped.
  }
  if (lists.size === 0 && overrides.added.length === 0 && overrides.erased.length === 0 && Object.keys(overrides.moved).length === 0) return null;
  return effectivePlants(lists.values(), overrides);
}

/** What the editor is told of a tile's plants beside what a page draws: their names and the hand edits standing there. */
export interface PlantTileNames {
  /** Each drawn plant's name (`plants`' order): its candidate key, or `+<n>` for an added one. */
  readonly ids: readonly string[];
  /** The names of the drawn plants an override moved. */
  readonly moved: readonly string[];
  /** The generated plants erased by hand whose candidates lie in the tile, where their rules put them. */
  readonly erased: ReadonlyArray<{ readonly id: string; readonly at: readonly [number, number, number] }>;
}

/** A world's plants as a page draws them: tile by tile, overrides applied. */
export interface PlantTilesAnswer {
  readonly ok: true;
  readonly world: string;
  /** Each tile asked (absent `only`: every tile holding a plant), z then x; a tile with none has an empty list. */
  readonly tiles: ReadonlyArray<{ readonly tile: readonly [number, number]; readonly plants: readonly ShippedPlant[] } & Partial<PlantTileNames>>;
}

/**
 * The plants of the world in `worldDir` (named `world`) by the tile each stands in now (`only`: those tiles, each
 * answered, empty where none stands): what the Scene view and Play draw, read from the files as they are. `names`:
 * each tile also names its plants and the hand edits standing there (the editor's Plants rail picks by them; Play
 * and a build are never told).
 */
export function plantTilesAnswer(worldDir: string, world: string, only?: ReadonlyArray<readonly [number, number]>, names = false): PlantTilesAnswer {
  const set = worldPlants(worldDir);
  const placed = set?.plants ?? [];
  const by = plantsByTile(placed);
  const blank = (t: readonly [number, number]) => ({ tile: [t[0], t[1]] as const, plants: [] as ShippedPlant[] });
  const tiles = only === undefined ? [...by.values()] : only.map((t) => by.get(plantTileKey(t)) ?? blank(t));
  if (!names) return { ok: true, world, tiles };
  let overrides = NO_PLANT_OVERRIDES;
  try {
    overrides = readPlantOverrides(worldDir);
  } catch {
    // Read as none, as `worldPlants` reads it.
  }
  const ids = new Map<string, string[]>();
  for (const p of placed) {
    const k = plantTileKey(plantTileOf(p.at[0], p.at[2]));
    (ids.get(k) ?? ids.set(k, []).get(k)!).push(p.id);
  }
  const erasedKeys = new Set(overrides.erased);
  const erased = new Map<string, Array<{ id: string; at: readonly [number, number, number] }>>();
  if (erasedKeys.size > 0) {
    for (const list of readPlantLists(worldDir).values()) {
      for (const p of list.plants) {
        const id = plantKey(p.dressing, p.species, p.key);
        if (!erasedKeys.has(id)) continue;
        const k = plantTileKey(list.tile);
        (erased.get(k) ?? erased.set(k, []).get(k)!).push({ id, at: p.at });
      }
    }
  }
  // An erased plant's tile is listed even with nothing drawn there, so the rail can offer it back.
  const all = only === undefined ? [...tiles, ...[...erased.keys()].filter((k) => !by.has(k)).map((k) => blank(k.split(',').map(Number) as [number, number]))] : tiles;
  const moved = new Set(Object.keys(overrides.moved));
  return {
    ok: true,
    world,
    tiles: all.map((t) => {
      const k = plantTileKey(t.tile);
      const own = ids.get(k) ?? [];
      return { ...t, ids: own, moved: own.filter((id) => moved.has(id)), erased: erased.get(k) ?? [] };
    }),
  };
}

/** The tiles a `?tiles=` query names (`tx,tz;tx,tz`; null: not that form). */
export function parsePlantTilesQuery(q: string): Array<[number, number]> | null {
  const out: Array<[number, number]> = [];
  for (const part of q.split(';')) {
    const m = /^(-?\d{1,6}),(-?\d{1,6})$/.exec(part);
    if (m === null) return null;
    out.push([Number(m[1]), Number(m[2])]);
  }
  return out;
}

/** A world's folder under a project's (null: no project, or not a world name, so no path outside the worlds is read). */
export function plantWorldDir(projectDir: string | null, world: string): string | null {
  return projectDir === null || !VOXEL_WORLD_NAME_RE.test(world) ? null : join(projectDir, VOXEL_WORLDS_FOLDER, world);
}
