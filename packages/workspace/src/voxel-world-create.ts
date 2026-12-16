/**
 * A voxel world made by command (`createVoxelWorld {world, start?}`): a new
 * folder `voxels/<world>/` written in today's formats, a manifest of format
 * 3 and, for a flat start, the world grid's region files, and nothing else.
 *
 * The grid is the storage every world is measured on ({@link NEW_WORLD_STORAGE});
 * a caller does not choose it, since the streaming budgets were measured on it.
 * A flat start is ground of one terrain material over a rectangle up to a
 * height. The ground reaches down through the chunk its surface lies in and
 * the {@link FLAT_START_CHUNKS_BELOW} chunks under it, so every chunk wholly in
 * the ground is a uniform chunk (a table entry, no stored bytes) and only the
 * chunks the surface or the rectangle's edges cut are stored; those are
 * encoded once per distinct cut and the bytes reused, so a world of
 * kilometres is written a region tile at a time in bounded memory.
 *
 * The write is deterministic in the world id and the start, so a redo writes
 * the same bytes; an undo removes the folder it wrote. The project's undo
 * line (undo-timeline.ts) holds the step and decides when it may be taken.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseOrigin } from '@thirdlight/commands';
import type { MaterialDef } from '@thirdlight/project-model';
import { REQUEST_ID_RE } from '@thirdlight/project-model/request-id';
import {
  ALL_DERIVED_PARTS,
  BASE_LAYER_ID,
  chunkGrid,
  chunksPerRegionSide,
  createDenseChunk,
  DEFAULT_REGION_FOOTPRINT,
  localIndex,
  MATERIAL_ID_MAX,
  packRegionChunk,
  recordValue,
  regionFileName,
  SHAPE_FULL,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  VOXEL_WORLD_NAME_RE,
  WORLD_CELL_MAX_XZ,
  WORLD_CELL_MAX_Y,
  WORLD_CELL_MIN_XZ,
  WORLD_CELL_MIN_Y,
  WORLD_GRID_ID,
  WORLD_ID_BYTES,
  writeRegion,
  type CellBox,
  type ChunkEdge,
  type RegionEntry,
  type RegionFootprint,
  type RegionLayout,
} from '@thirdlight/voxel';
import { bytesToHex, hexToBytes } from '@thirdlight/shared';
import { HeightmapUnreadable, parseHeightmapSpec, type HeightmapOpen, type HeightmapSpec } from './heightmap-source';
import { terrainMaterialRefusal, writeHeightmapGround } from './heightmap-import';
import { newWriteCounts, type HeightmapFileWrite, type HeightmapGrid } from './heightmap-write';
import { parseBiomeMapSpec, writeBiomeMapGrids, type BiomeMapReport, type BiomeMapSpec } from './biome-map';
import { pickStore, replaceFile, zstdCompress } from './voxel-world-files';
import { gridFolder, manifestBytes, readVoxelWorldManifest, writeVoxelWorldManifest, VOXEL_WORLD_FORMAT, VOXEL_WORLD_MANIFEST, VOXEL_WORLDS_FOLDER, type VoxelWorldManifest } from './voxel-world-manifest';
import { fileSha256, HEIGHTMAP_LAYER_NAME, heightmapLayerEntry, heightmapSettings, imagePath } from './heightmap-layer';
import { BIOME_LAYER_NAME, biomeTableId, emptyBiomeSettings, handEditsLayers, layerFolder, propsRowEntry, withBiomes, type VoxelLayer } from './voxel-world-layers';
import { compiledLayers, keyXZ, regionColumnFiles, regionColumnKey, SourceDigests, stackRegions } from './voxel-layer-keys';
import { writeCompiledKeys } from './voxel-layer-files';
import { ANSWERS_KEPT, NO_CELLS, NO_STROKE, refuse, type VoxelCommandApplied, type VoxelCommandResult, type VoxelStepDirection, type VoxelWorldError } from './voxel-world-answers';

/** The op that makes a world (one of the voxel world ops). */
export const CREATE_WORLD_OP = 'createVoxelWorld';

/** The storage every new world is written in: 32³ chunks, stacked 256 m region tiles. */
export const NEW_WORLD_STORAGE: { readonly edge: ChunkEdge; readonly layout: RegionLayout; readonly footprint: RegionFootprint } = Object.freeze({ edge: 32, layout: 'stacked', footprint: DEFAULT_REGION_FOOTPRINT });

/** Whole chunks of ground a flat start keeps under the chunk its surface lies in. */
export const FLAT_START_CHUNKS_BELOW = 2;

/**
 * How a new world starts: no voxels, flat ground of one terrain material over a rectangle (metres) up to a height
 * (metres), the ground a heightmap makes (heightmap-source.ts), or a whole stack from one import: a heightmap and,
 * optionally, a biome map placed as it is (biome-map.ts), whose biomes give the ground its materials.
 */
export type VoxelWorldStart =
  | { readonly kind: 'empty' }
  | { readonly kind: 'flat'; readonly height: number; readonly material: number; readonly min: readonly [number, number]; readonly max: readonly [number, number] }
  | ({ readonly kind: 'heightmap' } & HeightmapSpec)
  | { readonly kind: 'layers'; readonly heightmap: HeightmapSpec; readonly biomes?: BiomeMapSpec };

/** A world a create wrote: what writes it again byte for byte. */
export interface CreatedWorld {
  readonly world: string;
  /** The world id its manifest and region files carry (32 hex digits). */
  readonly worldId: string;
  readonly start: VoxelWorldStart;
  /** A heightmap start's cells as its write found them (its image's extent and heights). */
  readonly box?: Readonly<CellBox>;
}

/** What a write of a new world put on disk. */
interface WorldWrite {
  readonly files: Array<{ name: string; etag: string | null }>;
  readonly bytes: number;
  readonly cells: number;
  readonly box: Readonly<CellBox>;
  readonly ms: number;
  /** A heightmap start's counts (heightmap-write.ts). */
  readonly heightmap?: VoxelCommandApplied['heightmap'];
  /** A layers start's biome map report. */
  readonly biomeMap?: BiomeMapReport;
  /** A heightmap start with a materials image: the columns written by material id. */
  readonly materials?: Readonly<Record<string, number>>;
}

const isMetres = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Whole cells in `m` metres, or null when it is not a whole number of cells. */
const wholeCells = (m: number): number | null => (Number.isInteger(m / VOXEL_SIZE_M) ? m / VOXEL_SIZE_M : null);
const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(isMetres);

/** The ground's cells of a flat start (inclusive), the box every check and the writer use. */
export function flatStartBox(start: Extract<VoxelWorldStart, { kind: 'flat' }>, edge: ChunkEdge = NEW_WORLD_STORAGE.edge): CellBox {
  const top = start.height / VOXEL_SIZE_M;
  const bottom = (Math.floor((top - 1) / edge) - FLAT_START_CHUNKS_BELOW) * edge;
  return { minX: start.min[0] / VOXEL_SIZE_M, minY: bottom, minZ: start.min[1] / VOXEL_SIZE_M, maxX: start.max[0] / VOXEL_SIZE_M - 1, maxY: top - 1, maxZ: start.max[1] / VOXEL_SIZE_M - 1 };
}

/** The create's arguments checked (unknown fields refused) and its start read; the material's use is checked against the project apart. */
export function parseCreateWorldArgs(args: unknown): { ok: true; world: string; start: VoxelWorldStart } | { ok: false; error: VoxelWorldError } {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return refuse('invalid_request', 'validation', 'args must be an object', '/args');
  const a = args as Record<string, unknown>;
  const extra = Object.keys(a).find((k) => k !== 'world' && k !== 'start');
  if (extra !== undefined) return refuse('invalid_request', 'validation', `unknown field ${extra}`, `/args/${extra}`);
  if (typeof a.world !== 'string' || !VOXEL_WORLD_NAME_RE.test(a.world)) return refuse('invalid_request', 'validation', `args.world is a new world's folder name matching ${VOXEL_WORLD_NAME_RE.source}`, '/args/world');
  const s = a.start;
  if (s === undefined) return { ok: true, world: a.world, start: { kind: 'empty' } };
  if (typeof s !== 'object' || s === null || Array.isArray(s)) return refuse('invalid_request', 'validation', "start is {kind: 'empty'}, {kind: 'flat', height, material, min, max} or {kind: 'heightmap', image, metresPerPixel, heights, …}", '/args/start');
  const o = s as Record<string, unknown>;
  if (o.kind === 'heightmap') {
    const h = parseHeightmapSpec(Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'kind')), '/args/start', []);
    return h.ok ? { ok: true, world: a.world, start: { kind: 'heightmap', ...h.spec } } : h;
  }
  if (o.kind === 'layers') {
    const more = Object.keys(o).find((k) => k !== 'kind' && k !== 'heightmap' && k !== 'biomes');
    if (more !== undefined) return refuse('invalid_request', 'validation', `unknown field ${more}`, `/args/start/${more}`);
    if (typeof o.heightmap !== 'object' || o.heightmap === null || Array.isArray(o.heightmap)) return refuse('invalid_request', 'validation', 'start.heightmap is a heightmap {image, metresPerPixel, heights, …}', '/args/start/heightmap');
    const h = parseHeightmapSpec(o.heightmap as Record<string, unknown>, '/args/start/heightmap', []);
    if (!h.ok) return h;
    if (h.spec.materials !== undefined) return refuse('materials_layered', 'validation', "a layers start compiles its heightmap layer in one material: a materials image goes in a heightmap start ({kind: 'heightmap'}), which then makes a world that is no stack", '/args/start/heightmap/materials');
    if (o.biomes === undefined) return { ok: true, world: a.world, start: { kind: 'layers', heightmap: h.spec } };
    if (typeof o.biomes !== 'object' || o.biomes === null || Array.isArray(o.biomes)) return refuse('invalid_request', 'validation', 'start.biomes is a biome map {image, colours, tolerance?, metresPerPixel?, origin?}', '/args/start/biomes');
    const b = parseBiomeMapSpec(o.biomes as Record<string, unknown>, '/args/start/biomes', [], h.spec);
    return b.ok ? { ok: true, world: a.world, start: { kind: 'layers', heightmap: h.spec, biomes: b.spec } } : b;
  }
  if (o.kind === 'empty') {
    const more = Object.keys(o).find((k) => k !== 'kind');
    return more === undefined ? { ok: true, world: a.world, start: { kind: 'empty' } } : refuse('invalid_request', 'validation', `unknown field ${more}`, `/args/start/${more}`);
  }
  if (o.kind !== 'flat') return refuse('invalid_request', 'validation', "start.kind is 'empty', 'flat', 'heightmap' or 'layers'", '/args/start/kind');
  const more = Object.keys(o).find((k) => !['kind', 'height', 'material', 'min', 'max'].includes(k));
  if (more !== undefined) return refuse('invalid_request', 'validation', `unknown field ${more}`, `/args/start/${more}`);
  if (!isMetres(o.height) || wholeCells(o.height) === null) return refuse('invalid_request', 'validation', `start.height is metres, a whole number of ${VOXEL_SIZE_M} m cells`, '/args/start/height');
  if (typeof o.material !== 'number' || !Number.isInteger(o.material) || o.material < 1 || o.material > MATERIAL_ID_MAX) return refuse('invalid_request', 'validation', `start.material is a voxel material id 1 … ${MATERIAL_ID_MAX}`, '/args/start/material');
  for (const k of ['min', 'max'] as const) {
    const v = o[k];
    if (!pair(v) || v.some((m) => wholeCells(m) === null)) return refuse('invalid_request', 'validation', `start.${k} is [x, z] metres, each a whole number of ${VOXEL_SIZE_M} m cells`, `/args/start/${k}`);
  }
  const min = o.min as [number, number];
  const max = o.max as [number, number];
  if (!(min[0] < max[0] && min[1] < max[1])) return refuse('invalid_request', 'validation', 'start.min is below start.max on x and on z', '/args/start/max');
  const start = { kind: 'flat' as const, height: o.height, material: o.material, min: [min[0], min[1]] as const, max: [max[0], max[1]] as const };
  const b = flatStartBox(start);
  if (b.minX < WORLD_CELL_MIN_XZ || b.minZ < WORLD_CELL_MIN_XZ || b.maxX > WORLD_CELL_MAX_XZ || b.maxZ > WORLD_CELL_MAX_XZ) return refuse('invalid_request', 'validation', `the rectangle leaves the world's cells (x and z ${WORLD_CELL_MIN_XZ * VOXEL_SIZE_M} … ${(WORLD_CELL_MAX_XZ + 1) * VOXEL_SIZE_M} m)`, '/args/start/max');
  if (b.minY < WORLD_CELL_MIN_Y || b.maxY > WORLD_CELL_MAX_Y) return refuse('invalid_request', 'validation', `start.height leaves the world's cells (y ${WORLD_CELL_MIN_Y * VOXEL_SIZE_M} … ${(WORLD_CELL_MAX_Y + 1) * VOXEL_SIZE_M} m, with the ground under it)`, '/args/start/height');
  return { ok: true, world: a.world, start };
}

/** A world's folder in its project. */
export function worldFolder(projectDir: string, world: string): string {
  return join(projectDir, VOXEL_WORLDS_FOLDER, world);
}

/**
 * Writes a new world's folder: a flat start's region files a tile column at a time, then the manifest at revision 0
 * (written last: a folder without one holds no world). Throws on a failed write (the caller removes the folder).
 */
export function writeNewWorld(dir: string, made: CreatedWorld): WorldWrite {
  const t0 = performance.now();
  const grid = chunkGrid(NEW_WORLD_STORAGE.edge);
  const worldId = hexToBytes(made.worldId);
  const gridDir = join(dir, gridFolder(WORLD_GRID_ID));
  const files: Array<{ name: string; etag: string | null }> = [];
  let bytes = 0;
  let cells = 0;
  let box: Readonly<CellBox> = NO_CELLS;
  mkdirSync(dir, { recursive: true });
  if (made.start.kind === 'heightmap' || made.start.kind === 'layers') throw new Error('a heightmap or layers start is written by writeHeightmapWorld');
  if (made.start.kind === 'flat') {
    mkdirSync(gridDir, { recursive: true });
    const s = made.start;
    box = flatStartBox(s);
    cells = (box.maxX - box.minX + 1) * (box.maxY - box.minY + 1) * (box.maxZ - box.minZ + 1);
    const value = recordValue(s.material, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
    const E = grid.edge;
    const side = chunksPerRegionSide(grid, NEW_WORLD_STORAGE.footprint);
    // A cut chunk's bytes by the box it holds inside the chunk: the same cut is encoded once.
    const cuts = new Map<string, { stored: Uint8Array; raw: boolean }>();
    const cut = (lo: readonly number[], hi: readonly number[]): { stored: Uint8Array; raw: boolean } => {
      const key = `${lo.join(',')};${hi.join(',')}`;
      let e = cuts.get(key);
      if (e === undefined) {
        const dense = createDenseChunk(grid);
        for (let lx = lo[0]!; lx < hi[0]!; lx++)
          for (let lz = lo[2]!; lz < hi[2]!; lz++)
            for (let ly = lo[1]!; ly < hi[1]!; ly++) {
              const i = localIndex(grid, lx, ly, lz);
              dense.material[i] = s.material;
              dense.role[i] = VOXEL_ROLE.terrain;
              dense.shape[i] = SHAPE_FULL;
            }
        const store = pickStore(grid);
        store.importChunk(0, 0, 0, dense);
        const packed = packRegionChunk(grid, 0, 0, 0, store.encodeChunk(0, 0, 0)!, 'zstd', zstdCompress);
        if ('uniform' in packed) throw new Error('a cut chunk encoded as uniform');
        cuts.set(key, (e = { stored: packed.stored, raw: packed.raw }));
      }
      return e;
    };
    const span = (a: number, b: number, c: number): [number, number] => [Math.max(a, c * E) - c * E, Math.min(b + 1, (c + 1) * E) - c * E];
    const [cx0, cx1, cy0, cy1, cz0, cz1] = [Math.floor(box.minX / E), Math.floor(box.maxX / E), Math.floor(box.minY / E), Math.floor(box.maxY / E), Math.floor(box.minZ / E), Math.floor(box.maxZ / E)];
    for (let rx = Math.floor(cx0 / side); rx <= Math.floor(cx1 / side); rx++)
      for (let rz = Math.floor(cz0 / side); rz <= Math.floor(cz1 / side); rz++) {
        // One tile column's entries, by stack: what one write holds in memory.
        const stacks = new Map<number, RegionEntry[]>();
        for (let cx = Math.max(cx0, rx * side); cx <= Math.min(cx1, rx * side + side - 1); cx++)
          for (let cz = Math.max(cz0, rz * side); cz <= Math.min(cz1, rz * side + side - 1); cz++)
            for (let cy = cy0; cy <= cy1; cy++) {
              const x = span(box.minX, box.maxX, cx);
              const y = span(box.minY, box.maxY, cy);
              const z = span(box.minZ, box.maxZ, cz);
              const whole = x[0] === 0 && x[1] === E && y[0] === 0 && y[1] === E && z[0] === 0 && z[1] === E;
              const ry = Math.floor(cy / side);
              const list = stacks.get(ry) ?? stacks.set(ry, []).get(ry)!;
              list.push(whole ? { cx, cy, cz, uniform: value } : { cx, cy, cz, ...cut([x[0], y[0], z[0]], [x[1], y[1], z[1]]) });
            }
        for (const [ry, entries] of [...stacks].sort((a, b) => a[0] - b[0])) {
          const name = regionFileName(NEW_WORLD_STORAGE.layout, rx, ry, rz);
          const out = writeRegion({ worldId, gridId: WORLD_GRID_ID, layout: NEW_WORLD_STORAGE.layout, grid, footprint: NEW_WORLD_STORAGE.footprint, rx, ry, rz, compressor: 'zstd' }, entries);
          const r = replaceFile(gridDir, name, out, null);
          if (!r.ok) throw new Error(`${gridFolder(WORLD_GRID_ID)}/${name}: ${r.why}`);
          files.push({ name, etag: r.hash });
          bytes += out.length;
        }
      }
  }
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  writeVoxelWorldManifest(dir, { worldId: made.worldId, ...NEW_WORLD_STORAGE }, files.map((f) => f.name));
  bytes += readFileSync(join(dir, VOXEL_WORLD_MANIFEST)).length;
  return { files, bytes, cells, box, ms: performance.now() - t0 };
}

/**
 * Writes a new world's folder from a heightmap start, as a layer stack: the image's heightmap layer over an empty base
 * (heightmap-layer.ts), its compiled region files a tile column at a time (heightmap-write.ts) with their keys, then
 * the manifest at revision 0. A refusal (an image the readers cannot read, heights past the world's cells) leaves
 * the folder for the caller to remove, as a throw does.
 */
export async function writeHeightmapWorld(dir: string, made: CreatedWorld & { start: { kind: 'heightmap' | 'layers' } }, gameDir: string, open: HeightmapOpen, materials: readonly MaterialDef[]): Promise<{ ok: true; write: WorldWrite } | { ok: false; error: VoxelWorldError }> {
  const t0 = performance.now();
  const hm: HeightmapSpec = made.start.kind === 'layers' ? made.start.heightmap : made.start;
  if (hm.materials !== undefined) return writeMaterialsWorld(dir, made.worldId, hm, gameDir, open, materials, t0);
  const map = made.start.kind === 'layers' ? made.start.biomes : undefined;
  const at = made.start.kind === 'layers' ? '/args/start/heightmap' : '/args/start';
  const gridDir = join(dir, gridFolder(WORLD_GRID_ID));
  mkdirSync(gridDir, { recursive: true });
  const files: Array<{ name: string; etag: string | null }> = [];
  let bytes = 0;
  const put: HeightmapFileWrite = (name, _before, after) => {
    if (after === null) return;
    const r = replaceFile(gridDir, name, after, null);
    if (!r.ok) throw new Error(`${gridFolder(WORLD_GRID_ID)}/${name}: ${r.why}`);
    files.push({ name, etag: r.hash });
    bytes += after.length;
  };
  const g = { grid: chunkGrid(NEW_WORLD_STORAGE.edge), layout: NEW_WORLD_STORAGE.layout, footprint: NEW_WORLD_STORAGE.footprint, worldId: hexToBytes(made.worldId) };
  // The stack: an empty base, the image's heightmap layer, the Hand edits layers and the props row.
  const levelsDir = join(dir, layerFolder(HEIGHTMAP_START_LAYER));
  mkdirSync(levelsDir, { recursive: true });
  const levels = await writeHeightmapGround(gameDir, levelsDir, g, hm, open, new Set(), put, at, {
    layerId: HEIGHTMAP_START_LAYER,
    put: (name, b) => {
      if (b === null) return;
      const r = replaceFile(levelsDir, name, b, null);
      if (!r.ok) throw new Error(`${layerFolder(HEIGHTMAP_START_LAYER)}/${name}: ${r.why}`);
      bytes += b.length;
    },
  });
  if (!levels.ok) return levels;
  // The biome map's grids, its layer just above the heightmap's.
  let biomes: { entry: VoxelLayer; report: BiomeMapReport } | null = null;
  if (map !== undefined) {
    const b = await writeStartBiomes(dir, g, map, gameDir, open);
    if (!b.ok) return b;
    biomes = b;
    bytes += b.bytes;
  }
  // Its compile, written by the import's own writer (the fold of a stack of the heightmap alone gives the same cells),
  // keyed as current; with a biome map the keys are left out, so the world opened compiles its biomes' ground.
  const out = await writeHeightmapGround(gameDir, gridDir, g, hm, open, new Set(), put, at);
  if (!out.ok) return out;
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const layers: VoxelLayer[] = [
    { id: BASE_LAYER_ID, kind: 'base', name: 'Base', on: true, files: [], settings: {} } as VoxelLayer,
    heightmapLayerEntry(HEIGHTMAP_START_LAYER, HEIGHTMAP_LAYER_NAME, [...levels.written.regions], heightmapSettings(hm, fileSha256(imagePath(gameDir, hm)), levels.written.box.minY)),
    ...(biomes !== null ? [biomes.entry] : []),
  ];
  layers.push(...handEditsLayers(layers.length));
  layers.push(propsRowEntry(layers.length));
  const m: VoxelWorldManifest = { format: VOXEL_WORLD_FORMAT, worldId: made.worldId, ...NEW_WORLD_STORAGE, regions: files.map((f) => f.name), grids: [], layers, nextLayer: layers.length, revision: 0 };
  if (biomes === null) {
    const keys = new Map<string, string>();
    const digests = new SourceDigests();
    for (const r of stackRegions(m, compiledLayers(layers))) {
      const [rx, rz] = keyXZ(r);
      const key = regionColumnKey(dir, m, compiledLayers(layers), rx, rz, digests);
      for (const f of regionColumnFiles(m.layout, m.regions, rx, rz)) keys.set(f, key);
    }
    writeCompiledKeys(dir, keys, null);
  }
  const written = replaceFile(dir, VOXEL_WORLD_MANIFEST, manifestBytes(m), null);
  if (!written.ok) throw new Error(`${VOXEL_WORLD_MANIFEST}: ${written.why}`);
  bytes += readFileSync(join(dir, VOXEL_WORLD_MANIFEST)).length;
  const c = out.written.counts;
  return { ok: true, write: { files, bytes, cells: out.written.cells, box: out.written.box, ms: performance.now() - t0, heightmap: { format: out.written.format, rows: c.rows.most, regions: c.regionsMost, tiles: c.tiles, built: c.built, uniform: c.uniform }, ...(biomes !== null ? { biomeMap: biomes.report } : {}) } };
}

/**
 * A heightmap start with a materials image: a world that is no stack (a heightmap layer compiles one material), its
 * grid written as an import into an empty world writes it, then its manifest at revision 0.
 */
async function writeMaterialsWorld(dir: string, worldId: string, hm: HeightmapSpec, gameDir: string, open: HeightmapOpen, materials: readonly MaterialDef[], t0: number): Promise<{ ok: true; write: WorldWrite } | { ok: false; error: VoxelWorldError }> {
  const gridDir = join(dir, gridFolder(WORLD_GRID_ID));
  mkdirSync(gridDir, { recursive: true });
  const files: Array<{ name: string; etag: string | null }> = [];
  let bytes = 0;
  const put: HeightmapFileWrite = (name, _before, after) => {
    if (after === null) return;
    const r = replaceFile(gridDir, name, after, null);
    if (!r.ok) throw new Error(`${gridFolder(WORLD_GRID_ID)}/${name}: ${r.why}`);
    files.push({ name, etag: r.hash });
    bytes += after.length;
  };
  const g: HeightmapGrid = { grid: chunkGrid(NEW_WORLD_STORAGE.edge), layout: NEW_WORLD_STORAGE.layout, footprint: NEW_WORLD_STORAGE.footprint, worldId: hexToBytes(worldId) };
  const out = await writeHeightmapGround(gameDir, gridDir, g, hm, open, new Set(), put, '/args/start', undefined, (v, path) => terrainMaterialRefusal(materials, v, path));
  if (!out.ok) return out;
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  writeVoxelWorldManifest(dir, { worldId, ...NEW_WORLD_STORAGE }, files.map((f) => f.name));
  bytes += readFileSync(join(dir, VOXEL_WORLD_MANIFEST)).length;
  const c = out.written.counts;
  return { ok: true, write: { files, bytes, cells: out.written.cells, box: out.written.box, ms: performance.now() - t0, heightmap: { format: out.written.format, rows: c.rows.most, regions: c.regionsMost, tiles: c.tiles, built: c.built, uniform: c.uniform }, ...(out.written.materials !== undefined ? { materials: out.written.materials } : {}) } };
}

/** A layers start's biome map written into its biome layer's folder: the layer's entry (its table in the colours' order) and the report. */
async function writeStartBiomes(dir: string, g: HeightmapGrid, map: BiomeMapSpec, gameDir: string, open: HeightmapOpen): Promise<{ ok: true; entry: VoxelLayer; report: BiomeMapReport; bytes: number } | { ok: false; error: VoxelWorldError }> {
  const folder = join(dir, layerFolder(BIOME_START_LAYER));
  mkdirSync(folder, { recursive: true });
  const settings = withBiomes(emptyBiomeSettings(), map.colours.map((c) => c.biome));
  const ids = new Map(map.colours.map((c) => [c.biome, biomeTableId(settings, c.biome)!] as const));
  let source: Awaited<ReturnType<HeightmapOpen>>;
  try {
    source = await open(gameDir, { image: map.image, colour: true });
  } catch (e) {
    if (e instanceof HeightmapUnreadable) return refuse('heightmap_unreadable', 'validation', e.message, '/args/start/biomes/image');
    throw e;
  }
  let bytes = 0;
  try {
    const out = await writeBiomeMapGrids(g, BIOME_START_LAYER, source, map, ids, (name, b) => {
      if (b === null) return;
      const r = replaceFile(folder, name, b, null);
      if (!r.ok) throw new Error(`${layerFolder(BIOME_START_LAYER)}/${name}: ${r.why}`);
      bytes += b.length;
    }, newWriteCounts());
    const entry = { id: BIOME_START_LAYER, kind: 'biome', name: BIOME_LAYER_NAME, on: true, files: [...out.names].sort(), settings } as VoxelLayer;
    return { ok: true, entry, report: out.report, bytes };
  } finally {
    await source.close();
  }
}

/** The heightmap layer's id in a world a heightmap or layers start makes (the base is 0), and a layers start's biome layer's. */
const HEIGHTMAP_START_LAYER = BASE_LAYER_ID + 1;
const BIOME_START_LAYER = HEIGHTMAP_START_LAYER + 1;

/** What the create's answers are made from (the project's folder and its materials; `written`: told after every write, the far cache's build; `open`: the heightmap readers). */
export interface WorldCreationsDeps {
  projectDir(projectId: string): string | null;
  /** The game folder (a heightmap start's image is read from there). */
  gameDir(projectId: string): string | null;
  materials(projectId: string): readonly MaterialDef[];
  /** The project's biome resource ids (a layers start's biome map names them). */
  biomes?(projectId: string): readonly string[];
  written?(projectId: string, world: string): void;
  readonly open?: HeightmapOpen;
}

/** The creates of this process: each new world's write, its undo (the folder removed) and its redo (the same bytes). */
export class WorldCreations {
  /** Answers by request id (a create sent again after a lost answer answers as the first time). */
  private readonly answers = new Map<string, { result: VoxelCommandApplied; made: CreatedWorld }>();

  constructor(private readonly deps: WorldCreationsDeps) {}

  /** A `createVoxelWorld` envelope applied: the world written, or why not (nothing on disk then). */
  async create(projectId: string, envelope: Record<string, unknown>): Promise<{ result: VoxelCommandResult; made?: CreatedWorld }> {
    if (envelope.op !== CREATE_WORLD_OP) return { result: refuse('invalid_request', 'validation', `not ${CREATE_WORLD_OP}`, '/op') };
    if (envelope.projectId !== projectId) return { result: refuse('invalid_request', 'validation', 'projectId must name the project of the route', '/projectId') };
    const rid = envelope.requestId;
    if (rid !== undefined && (typeof rid !== 'string' || !REQUEST_ID_RE.test(rid))) return { result: refuse('invalid_request', 'validation', 'requestId must be req- + 32 hex', '/requestId') };
    if (envelope.origin !== undefined) {
      const origin = parseOrigin(envelope.origin);
      if (!origin.ok) return { result: refuse('invalid_request', 'validation', origin.error.message, origin.error.path ?? '/origin') };
    }
    if (envelope.expectedRevision !== undefined) return { result: refuse('invalid_request', 'validation', 'a new world has no revision yet: leave expectedRevision out', '/expectedRevision') };
    if (typeof rid === 'string') {
      const seen = this.answers.get(rid);
      if (seen !== undefined) return { result: { ...seen.result, duplicated: true } };
    }
    const parsed = parseCreateWorldArgs(envelope.args);
    if (!parsed.ok) return { result: parsed };
    const projectDir = this.deps.projectDir(projectId);
    if (projectDir === null) return { result: refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`) };
    const dir = worldFolder(projectDir, parsed.world);
    if (existsSync(dir)) return { result: refuse('world_exists', 'conflict', `voxels/${parsed.world}/ is there already${existsSync(join(dir, VOXEL_WORLD_MANIFEST)) ? ' (a voxel world)' : ' (no world: a write cut short; deleteVoxelWorld removes it)'}: choose another name`, '/args/world') };
    if (parsed.start.kind !== 'empty') {
      const st = parsed.start;
      const refused = st.kind === 'layers' ? terrainMaterialRefusal(this.deps.materials(projectId), st.heightmap.material, '/args/start/heightmap/material') : terrainMaterialRefusal(this.deps.materials(projectId), st.material, '/args/start/material');
      if (refused !== null) return { result: refused };
      if (st.kind === 'layers' && st.biomes !== undefined) {
        const known = new Set(this.deps.biomes?.(projectId) ?? []);
        const missing = st.biomes.colours.findIndex((c) => !known.has(c.biome));
        if (missing >= 0) return { result: refuse('biome_not_found', 'not_found', `the project has no biome ${st.biomes.colours[missing]!.biome}`, `/args/start/biomes/colours/${missing}/biome`) };
      }
    }
    const first: CreatedWorld = { world: parsed.world, worldId: bytesToHex(randomBytes(WORLD_ID_BYTES)), start: parsed.start };
    const written = await this.write(projectId, dir, first);
    if (!written.ok) return { result: written };
    const made: CreatedWorld = parsed.start.kind === 'heightmap' || parsed.start.kind === 'layers' ? { ...first, box: written.write.box } : first;
    const result = answer(CREATE_WORLD_OP, typeof rid === 'string' ? rid : null, made.world, written.write);
    if (typeof rid === 'string') {
      this.answers.set(rid, { result, made });
      if (this.answers.size > ANSWERS_KEPT) this.answers.delete(this.answers.keys().next().value!);
    }
    return { result, made };
  }

  /**
   * Takes a create back (its folder removed) or applies it again (the same bytes). `history_gone`: the folder is not
   * the world it wrote (undo: gone or another world's; redo: something is there now), so the line skips the step.
   */
  async step(projectId: string, op: VoxelStepDirection, made: CreatedWorld, requestId: string | null): Promise<VoxelCommandResult> {
    const projectDir = this.deps.projectDir(projectId);
    if (projectDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    const dir = worldFolder(projectDir, made.world);
    if (op === 'redo') {
      if (existsSync(dir)) return refuse('history_gone', 'conflict', `voxels/${made.world}/ was made again since its create was undone`);
      const written = await this.write(projectId, dir, made);
      return written.ok ? answer('redo', requestId, made.world, written.write) : written;
    }
    let held: string | null = null;
    try {
      held = readVoxelWorldManifest(dir).worldId;
    } catch {
      held = null;
    }
    if (held !== made.worldId) return refuse('history_gone', 'conflict', `voxels/${made.world}/ no longer holds the world its create wrote`);
    const t0 = performance.now();
    const files = [...readVoxelWorldManifest(dir).regions].map((name) => ({ name, etag: null }));
    const box = made.start.kind === 'flat' ? flatStartBox(made.start) : (made.box ?? NO_CELLS);
    rmSync(dir, { recursive: true, force: true });
    return answer('undo', requestId, made.world, { files, bytes: 0, cells: box === NO_CELLS ? 0 : (box.maxX - box.minX + 1) * (box.maxY - box.minY + 1) * (box.maxZ - box.minZ + 1), box, ms: performance.now() - t0 });
  }

  private async write(projectId: string, dir: string, made: CreatedWorld): Promise<{ ok: true; write: WorldWrite } | { ok: false; error: VoxelWorldError }> {
    try {
      let write: WorldWrite;
      if (made.start.kind === 'heightmap' || made.start.kind === 'layers') {
        const gameDir = this.deps.gameDir(projectId);
        if (this.deps.open === undefined || gameDir === null) return refuse('heightmap_unreadable', 'internal', 'this backend reads no heightmaps');
        const out = await writeHeightmapWorld(dir, made as CreatedWorld & { start: { kind: 'heightmap' | 'layers' } }, gameDir, this.deps.open, this.deps.materials(projectId));
        if (!out.ok) {
          rmSync(dir, { recursive: true, force: true });
          return out;
        }
        write = out.write;
      } else write = writeNewWorld(dir, made);
      this.deps.written?.(projectId, made.world);
      return { ok: true, write };
    } catch (e) {
      // Nothing half made stays: a folder without its manifest would block the name.
      rmSync(dir, { recursive: true, force: true });
      return refuse('write_failed', 'internal', `voxels/${made.world}/ could not be written: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** A create's (or its step's) answer as a voxel world command's: every part of the world made stale, no chunk to read again (nothing streamed it). */
function answer(op: VoxelCommandApplied['op'], requestId: string | null, world: string, w: WorldWrite): VoxelCommandApplied {
  return { ok: true, op, requestId, world, revision: 0, far: null, cells: w.cells, chunks: [], box: w.box, parts: w.cells > 0 ? ALL_DERIVED_PARTS : 0, materialSwaps: [], files: w.files, undoable: 0, redoable: 0, stroke: NO_STROKE, duplicated: false, ms: { apply: 0, save: w.ms }, ...(w.heightmap !== undefined ? { heightmap: w.heightmap } : {}), ...(w.biomeMap !== undefined ? { biomeMap: w.biomeMap } : {}), ...(w.materials !== undefined ? { materials: w.materials } : {}) };
}
