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
 * The import makes the grids with the ground they stand for (heightmap-write.ts),
 * from the same bilinear, snapped heights, so the fold's ground is the
 * import's cell for cell.
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { columnGridFileName, encodeColumnGrid, HEIGHTMAP_GRID, VOXEL_SIZE_M, type PlacedColumnTile } from '@thirdlight/voxel';
import type { HeightmapSpec } from './heightmap-source';
import type { HeightmapTileTask } from './heightmap-write';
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

/** Writes a column grid file an import made. */
export type HeightmapLevelsPut = (name: string, bytes: Uint8Array) => void;

/**
 * The column grid of layer `layerId` for one region column (`rx`, `rz`): its columns x0 … x1, z0 … z1 (the ones an
 * import covers there), each its surface in `HEIGHTMAP_STEP_M` from `steps` (by column of the whole footprint, z
 * fastest). Null when no column holds data.
 */
export function encodeHeightmapGrid(t: Pick<HeightmapTileTask, 'worldId' | 'edge' | 'footprint' | 'rx' | 'rz'>, layerId: number, steps: Int32Array, at: { x0: number; x1: number; z0: number; z1: number }): { name: string; bytes: Uint8Array } | null {
  const { edge: E, footprint, rx, rz } = t;
  const tiles: PlacedColumnTile[] = [];
  for (let tz = Math.floor((at.z0 - rz * footprint) / E); tz <= Math.floor((at.z1 - rz * footprint) / E); tz++) {
    for (let tx = Math.floor((at.x0 - rx * footprint) / E); tx <= Math.floor((at.x1 - rx * footprint) / E); tx++) {
      const level = new Int32Array(E * E);
      for (let z = 0; z < E; z++) for (let x = 0; x < E; x++) level[z * E + x] = steps[(tx * E + x) * footprint + tz * E + z]!;
      tiles.push({ tx, tz, tile: { kind: 'samples', channels: [level] } });
    }
  }
  const bytes = encodeColumnGrid({ worldId: t.worldId, layerId, rx, rz, edge: E, footprint, form: HEIGHTMAP_GRID }, tiles, zstdCompress);
  return bytes === null ? null : { name: columnGridFileName('c', rx, rz), bytes };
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
