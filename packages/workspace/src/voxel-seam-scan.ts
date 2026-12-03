/**
 * Where two materials whose kits both dress a material seam meet on a flat
 * wall (the backend's Problems line for an overlap): read from a project's
 * voxel worlds on disk, the world grid and every structure grid each in its
 * own frame (a seam lies in the grid its cells are in).
 *
 * Only what can hold such a place is decoded: a chunk's palette (no cell
 * decoded) says which materials it holds, so only the chunks holding one of
 * a pair's two materials with the other in the chunk or round it are read,
 * with the chunks round them (a seam's other cell and its face may lie
 * across the chunk's edge). The first place a pair is found at is enough to
 * name; a pair that never meets costs the palettes only. Nothing is stored.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { seamOverlapPairs, type BindableMaterial, type SeamOverlapPair, type SeamPairKit } from '@thirdlight/project-model';
import { hexToBytes } from '@thirdlight/shared';
import {
  chunkGrid,
  denseRecordAt,
  forEachSeam,
  liftChunkBytes,
  localIndex,
  paletteMaterials,
  parseRegionFileName,
  RegionIndex,
  valueMaterial,
  VOXEL_WORLD_NAME_RE,
  WORLD_GRID_ID,
  type ChunkEdge,
  type ChunkGrid,
  type FarCells,
  type SeamCaseId,
} from '@thirdlight/voxel';
import { readCells, RegionFolder } from './voxel-far-cache';
import { pickStore, zstdDecompress } from './voxel-world-files';
import { VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';
import { gridFolder, readVoxelWorldManifest, type VoxelWorldManifest } from './voxel-worlds';

/** Two voxel materials whose kits both fill a seam slot: the seams (kinds) both dress. */
export interface SeamPair {
  readonly materials: readonly [number, number];
  readonly kinds: readonly SeamCaseId[];
}

/** Where a pair was found: the world, the grid (0: the world's own), the anchor cell in that grid's frame, the seam. */
export interface SeamOverlapPlace {
  readonly pair: SeamPair;
  readonly world: string;
  readonly grid: number;
  readonly cell: readonly [number, number, number];
  readonly kind: SeamCaseId;
}

const key = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

/** Decoded chunks held at once while one grid is read: a memory bound of the backend (a dense chunk is a few hundred KB), not a count of anything a project holds. */
const CHUNKS_HELD = 1024;

/** One grid's chunks holding any of `wanted`, by chunk, with the materials (of those) each holds. */
function heldChunks(dir: string, m: VoxelWorldManifest, grid: ChunkGrid, gridId: number, regions: readonly string[], wanted: ReadonlySet<number>): Map<string, { c: [number, number, number]; ids: Set<number> }> {
  const out = new Map<string, { c: [number, number, number]; ids: Set<number> }>();
  const id = hexToBytes(m.worldId);
  const folder = new RegionFolder(dir, grid, id, m.footprint, m.layout, new Set(regions), 1, gridId);
  const c = { cx: 0, cy: 0, cz: 0 };
  for (const name of regions) {
    const at = parseRegionFileName(m.layout, name);
    if (at === null) continue;
    const f = folder.file(at.rx, at.ry, at.rz);
    if (f === null) continue;
    for (let i = 0; i < f.index.size; i++) {
      f.index.coordOf(i, c);
      const r = f.index.read(i, f.bytes);
      const ids = r.kind === 'uniform' ? [valueMaterial(r.value)] : r.kind === 'stored' ? paletteMaterials(liftChunkBytes(r.raw ? r.bytes : zstdDecompress(r.bytes))) : [];
      const held = ids.filter((x) => wanted.has(x));
      if (held.length > 0) out.set(key(c.cx, c.cy, c.cz), { c: [c.cx, c.cy, c.cz], ids: new Set(held) });
    }
  }
  return out;
}

/** Whether the chunk at `c` or one of the 26 round it holds material `m`. */
function nearHolds(held: ReadonlyMap<string, { ids: Set<number> }>, c: readonly number[], m: number): boolean {
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (held.get(key(c[0]! + dx, c[1]! + dy, c[2]! + dz))?.ids.has(m) === true) return true;
  return false;
}

/**
 * The first place each pair is found at in the project's voxel worlds (`projectDir`'s), worlds by name, the world
 * grid before its structure grids; a pair found nowhere is left out. A world whose manifest does not read is skipped.
 */
export function seamOverlapPlaces(projectDir: string, pairs: readonly SeamPair[]): SeamOverlapPlace[] {
  const out: SeamOverlapPlace[] = [];
  const root = join(projectDir, VOXEL_WORLDS_FOLDER);
  if (pairs.length === 0 || !existsSync(root)) return out;
  const open = new Set(pairs);
  const names = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && VOXEL_WORLD_NAME_RE.test(e.name)).map((e) => e.name).sort();
  for (const world of names) {
    if (open.size === 0) break;
    let m: VoxelWorldManifest;
    try {
      m = readVoxelWorldManifest(join(root, world));
    } catch {
      continue;
    }
    const grid = chunkGrid(m.edge as ChunkEdge);
    for (const g of [{ id: WORLD_GRID_ID, regions: m.regions }, ...m.grids]) {
      if (open.size === 0) break;
      const dir = join(root, world, gridFolder(g.id));
      const wanted = new Set([...open].flatMap((p) => [...p.materials]));
      const held = heldChunks(dir, m, grid, g.id, g.regions, wanted);
      if (held.size === 0) continue;
      const folder = new RegionFolder(dir, grid, hexToBytes(m.worldId), m.footprint, m.layout, new Set(g.regions), 4, g.id);
      const store = pickStore(grid);
      const cells = new Map<string, FarCells>();
      const chunkOf = (cx: number, cy: number, cz: number): FarCells => {
        const k = key(cx, cy, cz);
        let c = cells.get(k);
        if (c === undefined) {
          const r = folder.read(cx, cy, cz);
          c = r.kind === 'damaged' ? null : readCells(grid, store, r);
          cells.set(k, c);
        }
        return c;
      };
      const sh = grid.shift;
      const at = (x: number, y: number, z: number): number => {
        const c = chunkOf(x >> sh, y >> sh, z >> sh);
        if (c === null) return 0;
        if (typeof c === 'number') return c;
        return denseRecordAt(c, localIndex(grid, x & grid.mask, y & grid.mask, z & grid.mask));
      };
      for (const { c, ids } of held.values()) {
        const here = [...open].filter((p) => (ids.has(p.materials[0]) && nearHolds(held, c, p.materials[1])) || (ids.has(p.materials[1]) && nearHolds(held, c, p.materials[0])));
        if (here.length === 0) continue;
        const e = grid.edge;
        forEachSeam(at, [c[0] * e, c[1] * e, c[2] * e], [(c[0] + 1) * e, (c[1] + 1) * e, (c[2] + 1) * e], (s) => {
          const pair = here.find((p) => open.has(p) && p.kinds.includes(s.kind) && ((p.materials[0] === s.materials[0] && p.materials[1] === s.materials[1]) || (p.materials[0] === s.materials[1] && p.materials[1] === s.materials[0])));
          if (pair === undefined) return false;
          open.delete(pair);
          out.push({ pair, world, grid: g.id, cell: s.cell, kind: s.kind });
          return here.every((p) => !open.has(p));
        });
        if (open.size === 0) break;
        // Decoded cells are kept while this grid is read: a neighbour read for one chunk is the next one's own.
        if (cells.size > CHUNKS_HELD) cells.clear();
      }
    }
  }
  return out;
}

/**
 * A project's seams both materials' kits dress: its kits and materials (`content`, as captured) give the pairs
 * (project-model `seamOverlapPairs`), and each pair's first place is looked for in the worlds under `projectDir`
 * (none read when no pair exists, or without a folder). `pairs`: how many pairs exist.
 */
export function seamOverlaps(projectDir: string | null, content: unknown): { pairs: number; places: Array<{ pair: SeamOverlapPair; place: SeamOverlapPlace }> } {
  const c = (content ?? {}) as { voxelKits?: SeamPairKit[]; materials?: (BindableMaterial & { name?: string })[] };
  const pairs = seamOverlapPairs(c.voxelKits ?? [], c.materials ?? []);
  if (pairs.length === 0 || projectDir === null) return { pairs: pairs.length, places: [] };
  const asked = pairs.map((p) => ({ materials: p.materials, kinds: p.kinds }));
  const places = seamOverlapPlaces(projectDir, asked);
  return { pairs: pairs.length, places: places.map((place) => ({ pair: pairs[asked.indexOf(place.pair as (typeof asked)[number])]!, place })) };
}
