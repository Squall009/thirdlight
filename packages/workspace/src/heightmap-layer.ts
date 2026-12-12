/**
 * A heightmap as a layer of a world's stack: the image read once at the
 * world's columns into the layer's column grids (`c.<x>.<z>.vxc`, one per
 * region column, `HEIGHTMAP_GRID`: each 0.5 m column's surface in the
 * snapped height step), which the fold reads on any thread as it reads any
 * 2D layer's grid. The image stays the layer's source: its digest is in the
 * layer's settings, and setting the layer again (a new image, placement or
 * mapping) reads it again; the grid is what the fold needs of it, so a fold
 * never decodes an image and a clone compiles without the image readers.
 *
 * The image is read as an import reads it (heightmap-source.ts): a region
 * tile row's image rows at a time (`RowWindow`), each column's surface the
 * same bilinear, snapped height, so the fold's ground is the import's cell
 * for cell.
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { columnGridFileName, encodeColumnGrid, HEIGHTMAP_GRID, HEIGHTMAP_NO_LEVEL, HEIGHTMAP_STEP_M, VOXEL_SIZE_M, type CellBox, type PlacedColumnTile } from '@thirdlight/voxel';
import { heightAt, noDataOf, rowSpan, RowWindow, type HeightmapSpec, type HeightSource } from './heightmap-source';
import type { HeightmapGrid, HeightmapWriteCounts } from './heightmap-write';
import { zstdCompress } from './voxel-world-files';
import type { HeightmapLayerSettings, VoxelLayer } from './voxel-world-layers';

/** A heightmap layer's name when an import makes it. */
export const HEIGHTMAP_LAYER_NAME = 'Heightmap';

/** The SHA-256 of a file (hex), read a block at a time (an image may be large). */
export function fileSha256(path: string): string {
  const h = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buf = new Uint8Array(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

/** A column grid file the levels write made (null bytes: none there now). */
export type HeightmapLevelsPut = (name: string, bytes: Uint8Array | null) => void;

/**
 * Writes the image's surfaces over `box`'s columns into column grids of layer `layerId`: one file a region column
 * the box meets (none where no column holds data), each handed to `put`. Returns the names written.
 */
export async function writeHeightmapLevels(g: HeightmapGrid, layerId: number, source: HeightSource, spec: HeightmapSpec, box: CellBox, put: HeightmapLevelsPut, counts: HeightmapWriteCounts): Promise<Set<string>> {
  const E = g.grid.edge;
  const tileCells = g.footprint;
  const noData = noDataOf(spec, source);
  const window = new RowWindow(source, counts.rows);
  const names = new Set<string>();
  const [rx0, rx1, rz0, rz1] = [Math.floor(box.minX / tileCells), Math.floor(box.maxX / tileCells), Math.floor(box.minZ / tileCells), Math.floor(box.maxZ / tileCells)];
  for (let rz = rz0; rz <= rz1; rz++) {
    const z0 = Math.max(box.minZ, rz * tileCells);
    const z1 = Math.min(box.maxZ, rz * tileCells + tileCells - 1);
    const [lo, hi] = rowSpan(spec, z0, z1);
    await window.need(lo, hi);
    for (let rx = rx0; rx <= rx1; rx++) {
      const x0 = Math.max(box.minX, rx * tileCells);
      const x1 = Math.min(box.maxX, rx * tileCells + tileCells - 1);
      const tiles: PlacedColumnTile[] = [];
      for (let tz = Math.floor((z0 - rz * tileCells) / E); tz <= Math.floor((z1 - rz * tileCells) / E); tz++) {
        for (let tx = Math.floor((x0 - rx * tileCells) / E); tx <= Math.floor((x1 - rx * tileCells) / E); tx++) {
          const level = new Int32Array(E * E).fill(HEIGHTMAP_NO_LEVEL);
          const cx0 = rx * tileCells + tx * E;
          const cz0 = rz * tileCells + tz * E;
          for (let z = Math.max(z0, cz0); z <= Math.min(z1, cz0 + E - 1); z++) {
            for (let x = Math.max(x0, cx0); x <= Math.min(x1, cx0 + E - 1); x++) {
              const m = heightAt(window, source, spec, noData, x, z);
              if (!Number.isNaN(m)) level[(z - cz0) * E + (x - cx0)] = Math.round(m / HEIGHTMAP_STEP_M);
            }
          }
          tiles.push({ tx, tz, tile: { kind: 'samples', channels: [level] } });
        }
      }
      const bytes = encodeColumnGrid({ worldId: g.worldId, layerId, rx, rz, edge: E, footprint: g.footprint, form: HEIGHTMAP_GRID }, tiles, zstdCompress);
      counts.tiles++;
      if (bytes === null) continue;
      const name = columnGridFileName('c', rx, rz);
      put(name, bytes);
      names.add(name);
    }
  }
  window.release();
  return names;
}

/** A heightmap layer's settings: the import's spec, the image's digest and the ground's bottom row (as metres). */
export function heightmapSettings(spec: HeightmapSpec, digest: string, bottomRow: number): HeightmapLayerSettings {
  // Field by field: a spec read from a start carries the start's own fields beside it.
  return {
    image: spec.image,
    metresPerPixel: spec.metresPerPixel,
    heights: spec.heights,
    origin: spec.origin,
    ...(spec.noData !== undefined ? { noData: spec.noData } : {}),
    material: spec.material,
    ...(spec.size !== undefined ? { size: spec.size } : {}),
    digest,
    bottom: bottomRow * VOXEL_SIZE_M,
  };
}

/** A heightmap layer entry. */
export function heightmapLayerEntry(id: number, name: string, files: readonly string[], settings: HeightmapLayerSettings, was?: VoxelLayer): VoxelLayer {
  return { id, kind: 'heightmap', name, on: was?.on ?? true, files: [...files].sort(), ...(was?.mask !== undefined ? { mask: was.mask } : {}), settings } as VoxelLayer;
}

/** The path of a heightmap spec's image in a game folder. */
export const imagePath = (gameDir: string, spec: Pick<HeightmapSpec, 'image'>): string => join(gameDir, ...spec.image.split('/'));
