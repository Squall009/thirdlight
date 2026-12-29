/**
 * Which layers above a stroke's layer hold something where the stroke landed:
 * the editor says so on its status line, since a layer higher in the stack
 * wins where it writes, and a stroke under it may not show.
 *
 * Read from the layers' own files at the grain they are stored in: a sculpt or
 * city layer's chunks (its region files' tables, never their cells), a height or
 * paint layer's tiles (one a chunk column), the spline layer's splines' boxes.
 * A mask only thins what its layer does, so it is not read. The props row is
 * composed at read over everything and is never named.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chunkGrid, LAYER_KIND_FORMS, parseColumnGridFileName, parseRegionFileName, RegionIndex, SPLINE_WRITER, WORLD_GRID_ID, type CellBox } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { compiledLayers, type StackSplines } from './voxel-layer-keys';
import { readColumnGridFile } from './voxel-layer-files';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import type { VoxelWorldManifest } from './voxel-world-manifest';

/** Whether two cell boxes share a cell (y ignored with `flat`). */
function meets(a: CellBox, b: CellBox, flat = false): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ && (flat || (a.minY <= b.maxY && b.minY <= a.maxY));
}

/** Whether a sculpt or city layer stores a chunk (written or dug) that meets one of the boxes. */
function storeMeets(worldDir: string, m: VoxelWorldManifest, l: VoxelLayer, boxes: readonly CellBox[]): boolean {
  const grid = chunkGrid(m.edge);
  const e = m.edge;
  const f = m.footprint;
  const worldId = hexToBytes(m.worldId);
  for (const name of l.files) {
    const at = parseRegionFileName(m.layout, name) ?? parseRegionFileName(m.layout, name, 'd');
    if (at === null) continue;
    const region: CellBox = { minX: at.rx * f, maxX: at.rx * f + f - 1, minZ: at.rz * f, maxZ: at.rz * f + f - 1, minY: 0, maxY: 0 };
    if (!boxes.some((b) => meets(region, b, true))) continue;
    const bytes = new Uint8Array(readFileSync(join(worldDir, layerFolder(l.id), name)));
    const index = RegionIndex.parse(bytes, { expect: { worldId, gridId: WORLD_GRID_ID, layout: m.layout, grid, footprint: m.footprint, rx: at.rx, ry: at.ry, rz: at.rz } });
    for (let i = 0; i < index.size; i++) {
      const c = index.coordOf(i);
      const chunk: CellBox = { minX: c.cx * e, maxX: c.cx * e + e - 1, minY: c.cy * e, maxY: c.cy * e + e - 1, minZ: c.cz * e, maxZ: c.cz * e + e - 1 };
      if (boxes.some((b) => meets(chunk, b))) return true;
    }
  }
  return false;
}

/** Whether a height or paint layer holds a tile (a chunk column of samples) that meets one of the boxes. */
function columnsMeet(worldDir: string, m: VoxelWorldManifest, l: VoxelLayer, boxes: readonly CellBox[]): boolean {
  const e = m.edge;
  for (const name of l.files) {
    const at = parseColumnGridFileName(name);
    if (at === null || at.file !== 'c') continue;
    const grid = readColumnGridFile(worldDir, m, l.id, name);
    if (grid === null) continue;
    const side = grid.header.sideTiles;
    for (const t of grid.tiles()) {
      const cx = at.rx * side + t.tx;
      const cz = at.rz * side + t.tz;
      const column: CellBox = { minX: cx * e, maxX: cx * e + e - 1, minZ: cz * e, maxZ: cz * e + e - 1, minY: 0, maxY: 0 };
      if (boxes.some((b) => meets(column, b, true))) return true;
    }
  }
  return false;
}

/**
 * The ids of the layers that are on above layer `layerId` (bottom to top) and hold something meeting `boxes`. A
 * layer whose sources are not files of its own (a stamp, a heightmap layer) is not named.
 */
export function layersOver(worldDir: string, m: VoxelWorldManifest, layerId: number, boxes: readonly CellBox[], splines: StackSplines): number[] {
  const stack = compiledLayers(m.layers ?? []);
  const at = stack.findIndex((l) => l.id === layerId);
  if (at < 0 || boxes.length === 0) return [];
  const out: number[] = [];
  for (const l of stack.slice(at + 1)) {
    if (!l.on) continue;
    let hit = false;
    if (l.kind === 'spline') {
      hit = splines.some((s) => {
        const b = SPLINE_WRITER.box(s.definition);
        return b !== null && boxes.some((x) => meets(b, x));
      });
    } else if (l.kind === 'sculpt' || l.kind === 'city') hit = storeMeets(worldDir, m, l, boxes);
    else if (LAYER_KIND_FORMS[l.kind].files === 'columns') hit = columnsMeet(worldDir, m, l, boxes);
    if (hit) out.push(l.id);
  }
  return out;
}
