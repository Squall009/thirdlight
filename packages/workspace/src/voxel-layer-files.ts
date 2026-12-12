/**
 * A layer stack's files on disk, read and written by the store layer only:
 *
 * - a sculpt layer's two stores in `layers/<id>/` (region file v2, world
 *   grid cells: `r.*` the cells it writes as something, `d.*` the cells it
 *   writes as air), checked whenever read or written (`checkSculptStores`:
 *   the dug store holds the dug value only, and no cell is in both);
 * - a 2D layer's column grids (`c.<x>.<z>.vxc`) and its mask's
 *   (`m.<x>.<z>.vxc`), `TLVC` v1, checked against the world, the layer and
 *   the region their name gives;
 * - the world's `compiled.json` (each compiled region's content key; absent:
 *   the compiled result is the base, nothing to compile), committed with the
 *   world so a clone knows it is current;
 * - the caches below a layer, `cache/voxel-layers/<world>/<id>/` in the
 *   project (region files and `keys.json`), derived, git-ignored, deleted
 *   freely: a cache whose key differs is a miss.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSculptStores, ColumnGrid, columnGridFileName, encodeColumnGrid, LAYER_KIND_FORMS, MASK_GRID, layerKeysBytes, parseColumnGridFileName, parseLayerKeys, parseRegionFileName, WORLD_GRID_ID, type ColumnGridForm, type PaletteStore, type PlacedColumnTile } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, replaceFile, zstdCompress } from './voxel-world-files';
import { worldOptions, type VoxelWorldManifest } from './voxel-world-manifest';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { writeAtomic } from './write';

/** A world's compiled regions' content keys, beside its manifest. */
export const COMPILED_KEYS_FILE = 'compiled.json';
/** Where a project keeps the caches below its worlds' layers: a folder per world, then per layer. */
export const LAYER_CACHE_SEGMENTS = ['cache', 'voxel-layers'] as const;
/**
 * Where deleted layers' folders lie while their delete can be undone: a folder per backend process (its undo line
 * is the process's own), whose earlier processes' folders are removed the first time a layer of the project goes.
 */
export const LAYER_TRASH_SEGMENTS = ['cache', 'voxel-layer-trash'] as const;
/** A cached layer's keys, beside its region files. */
export const LAYER_CACHE_KEYS_FILE = 'keys.json';

/** The cache folder below a world's layer. */
export function layerCacheDir(projectDir: string, world: string, layerId: number): string {
  return join(projectDir, ...LAYER_CACHE_SEGMENTS, world, String(layerId));
}

/** A layer of a world's stack by id; throws when the world lists none. */
export function layerOf(m: VoxelWorldManifest, id: number): VoxelLayer {
  const l = m.layers?.find((x) => x.id === id);
  if (l === undefined) throw new Error(`the world has no layer ${id}`);
  return l;
}

/** A sculpt layer's two stores. */
export interface SculptStores {
  readonly cells: RegionWorld;
  readonly dug: RegionWorld;
}

/**
 * A sculpt layer's stores opened whole (what tests and tools read): the files
 * its entry lists, each checked to hold its tile as any region file, then the
 * two stores checked together. A listed file missing or unreadable is a
 * damaged region (`damagedRegions`), never air.
 */
export async function openSculptLayer(worldDir: string, m: VoxelWorldManifest, id: number): Promise<SculptStores> {
  const l = layerOf(m, id);
  if (l.kind !== 'sculpt') throw new Error(`layer ${id} is a ${l.kind} layer, not a sculpt layer`);
  const dir = join(worldDir, layerFolder(id));
  const opts = worldOptions(m, WORLD_GRID_ID);
  const cells = (await RegionWorld.open(dir, opts, l.files.filter((n) => parseRegionFileName(m.layout, n) !== null))).world;
  const dug = (await RegionWorld.open(dir, { ...opts, prefix: 'd' }, l.files.filter((n) => parseRegionFileName(m.layout, n, 'd') !== null))).world;
  checkSculptStores(cells.store, dug.store, `layer ${id}`);
  return { cells, dug };
}

/**
 * Writes a sculpt layer's stores into a folder that holds none yet,
 * refusing a dug store with another value or a cell written in both; the
 * names to list in the layer's `files` (sorted).
 */
export function writeSculptLayer(worldDir: string, m: VoxelWorldManifest, id: number, cells: PaletteStore, dug: PaletteStore): string[] {
  checkSculptStores(cells, dug, `layer ${id}`);
  const dir = join(worldDir, layerFolder(id));
  const opts = worldOptions(m, WORLD_GRID_ID);
  const a = RegionWorld.create(dir, opts, cells).listedRegions();
  const b = RegionWorld.create(dir, { ...opts, prefix: 'd' }, dug).listedRegions();
  return [...a, ...b].sort();
}

/** The grid a column grid file of a layer holds: the layer's channels (`c.`) or its mask (`m.`). */
export function columnGridForm(l: VoxelLayer, file: 'c' | 'm'): ColumnGridForm {
  if (file === 'm') {
    if (LAYER_KIND_FORMS[l.kind].shape !== '2d') throw new Error(`a ${l.kind} layer has no mask`);
    return MASK_GRID;
  }
  const g = LAYER_KIND_FORMS[l.kind].grid;
  if (g === null) throw new Error(`a ${l.kind} layer keeps no column grid`);
  return g;
}

function gridPlace(m: VoxelWorldManifest, l: VoxelLayer, name: string): { file: 'c' | 'm'; place: Parameters<typeof ColumnGrid.parse>[1] } {
  const at = parseColumnGridFileName(name);
  if (at === null) throw new Error(`${name} is not a column grid's name`);
  return { file: at.file, place: { worldId: hexToBytes(m.worldId), layerId: l.id, rx: at.rx, rz: at.rz, edge: m.edge, footprint: m.footprint, form: columnGridForm(l, at.file) } };
}

/** Whether the layer's entry lists a column grid file (its channels' or its mask's). */
function listsGrid(l: VoxelLayer, name: string): boolean {
  return l.files.includes(name) || (l.mask?.files.includes(name) ?? false);
}

/**
 * A layer's column grid read and checked against the world, layer and
 * region its name gives (null: the entry lists no such file, so the layer
 * passes there). A listed file that is missing or refused throws: damage,
 * never the defaults.
 */
export function readColumnGridFile(worldDir: string, m: VoxelWorldManifest, layerId: number, name: string): ColumnGrid | null {
  const l = layerOf(m, layerId);
  const { place } = gridPlace(m, l, name);
  if (!listsGrid(l, name)) return null;
  return ColumnGrid.parse(new Uint8Array(readFileSync(join(worldDir, layerFolder(layerId), name))), place);
}

/**
 * Writes a layer's column grid for region (rx, rz) from its tiles (`file`:
 * `c` its channels, `m` its mask), canonical and compressed at rest; a grid
 * of only absent tiles removes the file. `expect`: the hash of the file this
 * process last saw (null: none). Returns the name and whether a file is
 * left to list.
 */
export function writeColumnGridFile(worldDir: string, m: VoxelWorldManifest, layerId: number, file: 'c' | 'm', rx: number, rz: number, tiles: Iterable<PlacedColumnTile>, expect: string | null): { name: string; listed: boolean; hash: string | null } {
  const l = layerOf(m, layerId);
  const name = columnGridFileName(file, rx, rz);
  const { place } = gridPlace(m, l, name);
  const bytes = encodeColumnGrid(place, tiles, zstdCompress);
  const out = replaceFile(join(worldDir, layerFolder(layerId)), name, bytes, expect);
  if (!out.ok) throw new Error(`${layerFolder(layerId)}/${name}: ${out.why}`);
  return { name, listed: bytes !== null, hash: out.hash };
}

/** A world's compiled keys (region file name → content key); null where it has no `compiled.json` (compiled equals base). */
export function readCompiledKeys(worldDir: string): Map<string, string> | null {
  const path = join(worldDir, COMPILED_KEYS_FILE);
  if (!existsSync(path)) return null;
  return parseLayerKeys(JSON.parse(readFileSync(path, 'utf8')) as unknown, COMPILED_KEYS_FILE);
}

/** Writes a world's compiled keys (after the region files they describe). */
export function writeCompiledKeys(worldDir: string, keys: ReadonlyMap<string, string>, expect: string | null): string | null {
  const out = replaceFile(worldDir, COMPILED_KEYS_FILE, layerKeysBytes(keys), expect);
  if (!out.ok) throw new Error(`${COMPILED_KEYS_FILE}: ${out.why}`);
  return out.hash;
}

/** A cached layer's keys (null: no cache there, or one that does not read: a miss, rebuilt). */
export function readLayerCacheKeys(projectDir: string, world: string, layerId: number): Map<string, string> | null {
  const path = join(layerCacheDir(projectDir, world, layerId), LAYER_CACHE_KEYS_FILE);
  if (!existsSync(path)) return null;
  try {
    return parseLayerKeys(JSON.parse(readFileSync(path, 'utf8')) as unknown, LAYER_CACHE_KEYS_FILE);
  } catch {
    return null;
  }
}

/** Writes a cached layer's keys (a cache is this process's own: no check of what it held). */
export function writeLayerCacheKeys(projectDir: string, world: string, layerId: number, keys: ReadonlyMap<string, string>): void {
  const dir = layerCacheDir(projectDir, world, layerId);
  mkdirSync(dir, { recursive: true });
  const out = writeAtomic({ dir, target: LAYER_CACHE_KEYS_FILE, bytes: layerKeysBytes(keys), allowedPreHashes: [], previousHash: null });
  if (!out.ok) throw new Error(`${join(dir, LAYER_CACHE_KEYS_FILE)}: not written`);
}
