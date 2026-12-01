/**
 * Where a voxel world's materials lie, read from its region files' chunk
 * palettes (no cell decoded): for each region file, each material id its
 * chunks hold and the box of those chunks across the ground. A change of the
 * large species a material grows reads it to find the plant tiles the change
 * can reach (plant-commands.ts), so a dressing edit makes again the tiles
 * where that ground is, not every tile of every world.
 *
 * A palette lists every material of its chunk, buried ones too, so the tiles
 * found are never fewer than those the material's surface meets. A
 * structure grid's materials count over the whole box its placed grid
 * covers. Held in memory by file and read again when the file's size or time
 * changes; nothing is stored.
 *
 * The same read answers which material ids a project's worlds hold at all
 * (`heldMaterialIds`): a new voxel material must not take an id cells already
 * hold with no record naming it (a deleted material's, a bench's), or those
 * cells are drawn in the new material's look.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { plantTilesOfRect } from '@thirdlight/project-model';
import { chunkGrid, liftChunkBytes, paletteMaterials, parseRegionFileName, RegionIndex, valueMaterial, VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE, WORLD_GRID_ID, type ChunkEdge, type ChunkGrid, type GridPlacement } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { FarWorldSource } from './voxel-far-cache';
import { zstdDecompress } from './voxel-world-files';
import { VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';
import { gridFolder, readVoxelWorldManifest, type VoxelWorldManifest } from './voxel-worlds';

/** A region file's materials: each id and the chunk box (x0, z0, x1, z1, inclusive) of the chunks holding it. */
type FileMaterials = ReadonlyMap<number, readonly [number, number, number, number]>;

/** Region files whose materials are held at once: a memory bound of the backend (a few hundred bytes each), not a count of anything a project holds. */
const FILES_HELD = 1 << 16;

const held = new Map<string, { readonly size: number; readonly mtimeMs: number; readonly materials: FileMaterials }>();

/** What the last calls read (for the tests and the bench: files read from disk against those held). */
export const plantMaterialReads = { files: 0, held: 0, chunks: 0 };

function fileMaterials(path: string, m: VoxelWorldManifest, grid: ChunkGrid, gridId: number, name: string): FileMaterials {
  let st: { size: number; mtimeMs: number };
  try {
    st = statSync(path);
  } catch {
    return new Map();
  }
  const was = held.get(path);
  if (was !== undefined && was.size === st.size && was.mtimeMs === st.mtimeMs) {
    plantMaterialReads.held++;
    return was.materials;
  }
  const at = parseRegionFileName(m.layout, name);
  const out = new Map<number, [number, number, number, number]>();
  if (at !== null) {
    const bytes = new Uint8Array(readFileSync(path));
    const expect = { worldId: hexToBytes(m.worldId), gridId, layout: m.layout, grid, footprint: m.footprint, rx: at.rx, ry: at.ry, rz: at.rz };
    const index = RegionIndex.parse(bytes, { expect });
    const c = { cx: 0, cy: 0, cz: 0 };
    for (let i = 0; i < index.size; i++) {
      index.coordOf(i, c);
      const r = index.read(i, bytes);
      plantMaterialReads.chunks++;
      const ids = r.kind === 'uniform' ? [valueMaterial(r.value)] : r.kind === 'stored' ? paletteMaterials(liftChunkBytes(r.raw ? r.bytes : zstdDecompress(r.bytes))) : [];
      for (const id of ids) {
        if (id === 0) continue;
        const b = out.get(id);
        if (b === undefined) out.set(id, [c.cx, c.cz, c.cx, c.cz]);
        else {
          b[0] = Math.min(b[0], c.cx);
          b[1] = Math.min(b[1], c.cz);
          b[2] = Math.max(b[2], c.cx);
          b[3] = Math.max(b[3], c.cz);
        }
      }
    }
  }
  plantMaterialReads.files++;
  if (held.size >= FILES_HELD) held.delete(held.keys().next().value!);
  held.set(path, { size: st.size, mtimeMs: st.mtimeMs, materials: out });
  return out;
}

/**
 * The plant tiles (tx, tz) where any of `materials` lies in the world at `worldDir` (its own files and its placed
 * grids'), each chunk box grown by `reach` metres, z then x.
 */
export function tilesOfMaterials(worldDir: string, grids: readonly GridPlacement[], materials: readonly number[], reach: number): Array<[number, number]> {
  const want = new Set(materials);
  const out = new Map<string, [number, number]>();
  if (want.size === 0) return [];
  const m = readVoxelWorldManifest(worldDir);
  const grid = chunkGrid(m.edge as ChunkEdge);
  const chunkM = grid.edge * VOXEL_SIZE_M;
  const add = (x0: number, z0: number, x1: number, z1: number): void => {
    for (const t of plantTilesOfRect(x0 * chunkM, z0 * chunkM, (x1 + 1) * chunkM, (z1 + 1) * chunkM, reach)) out.set(`${t[0]},${t[1]}`, t);
  };
  const dir = join(worldDir, gridFolder(WORLD_GRID_ID));
  for (const name of m.regions) {
    for (const [id, b] of fileMaterials(join(dir, name), m, grid, WORLD_GRID_ID, name)) if (want.has(id)) add(b[0], b[1], b[2], b[3]);
  }
  if (grids.length > 0) {
    for (const g of new FarWorldSource(worldDir, grids, false).placedGridBoxes()) {
      const listed = m.grids.find((e) => e.id === g.gridId);
      if (listed === undefined) continue;
      const gdir = join(worldDir, gridFolder(g.gridId));
      const holds = listed.regions.some((name) => [...fileMaterials(join(gdir, name), m, grid, g.gridId, name).keys()].some((id) => want.has(id)));
      if (holds) add(g.lo[0]!, g.lo[2]!, g.hi[0]!, g.hi[2]!);
    }
  }
  return [...out.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/**
 * Every material id the cells of a project's voxel worlds hold (`projectDir`'s worlds: the world grid's region files
 * and every listed structure grid's, by their chunk palettes), air left out. A world whose manifest does not read is
 * skipped. The prop overlays are left out: their cells hold the stamp materials their records name.
 */
export function heldMaterialIds(projectDir: string): Set<number> {
  const out = new Set<number>();
  const root = join(projectDir, VOXEL_WORLDS_FOLDER);
  if (!existsSync(root)) return out;
  for (const e of readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !VOXEL_WORLD_NAME_RE.test(e.name)) continue;
    const worldDir = join(root, e.name);
    let m: VoxelWorldManifest;
    try {
      m = readVoxelWorldManifest(worldDir);
    } catch {
      continue;
    }
    const grid = chunkGrid(m.edge as ChunkEdge);
    for (const g of [{ id: WORLD_GRID_ID, regions: m.regions }, ...m.grids]) {
      const dir = join(worldDir, gridFolder(g.id));
      for (const name of g.regions) for (const id of fileMaterials(join(dir, name), m, grid, g.id, name).keys()) out.add(id);
    }
  }
  return out;
}
