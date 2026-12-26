/**
 * An image's ground written into a world's files: the image opened, its
 * height range read in one pass, the box it makes checked against the
 * world's cells, then the tiles written (heightmap-write.ts). A new world's
 * folder and an import over an existing one are both written here; what is
 * kept of the files before, and the manifest after, is the caller's.
 */
import { resolvedVoxelParts, type MaterialDef } from '@thirdlight/project-model';
import { MATERIAL_ID_MAX, WORLD_CELL_MAX_XZ, WORLD_CELL_MAX_Y, WORLD_CELL_MIN_XZ, WORLD_CELL_MIN_Y, type CellBox } from '@thirdlight/voxel';
import { coveredCells, HEIGHTMAP_MATERIALS_FORMATS, heightRange, HeightmapUnreadable, RowCount, type HeightmapOpen, type HeightmapSpec, type HeightSource } from './heightmap-source';
import { heightmapBox, newWriteCounts, writeHeightmapTiles, type HeightmapGrid, type HeightmapMaterialsRead, type HeightmapOutputs, type HeightmapTileThreads } from './heightmap-write';
import { refuse, type VoxelCommandApplied, type VoxelWorldError } from './voxel-world-answers';

/** What reads the images, and the threads the tiles may be made on (absent: the one that asks). */
export interface LandscapeMeans {
  readonly open: HeightmapOpen;
  readonly tiles?: HeightmapTileThreads;
}

/** A heightmap's write: what it wrote and what it held. */
export interface HeightmapWritten {
  readonly box: CellBox;
  readonly cells: number;
  /** The world grid's region files after it, by name. */
  readonly regions: readonly string[];
  /** The heightmap layer's grids it wrote, by name. */
  readonly levels: readonly string[];
  /** Its counts, as a command answers them. */
  readonly heightmap: NonNullable<VoxelCommandApplied['heightmap']>;
  /** With a materials image: the columns written by material id. */
  readonly materials?: Readonly<Record<string, number>>;
}

/** Refused unless the project has a terrain voxel material of that id. */
export function terrainMaterialRefusal(materials: readonly MaterialDef[], material: number, path: string): { ok: false; error: VoxelWorldError } | null {
  const uses = [...resolvedVoxelParts(materials).values()].filter((v) => v.id === material).map((v) => v.use);
  if (uses.length === 0) return refuse('material_not_found', 'validation', `no material of the project has voxel id ${material}`, path);
  if (!uses.includes('terrain')) return refuse('material_not_terrain', 'validation', `voxel material ${material} is for ${uses.join(', ')}, not terrain: the ground takes a material whose voxel use is terrain`, path);
  return null;
}

/** What a heightmap's write takes: the image as asked for, and where its ground goes. */
export interface HeightmapGroundWrite {
  readonly gameDir: string;
  readonly spec: HeightmapSpec;
  /** Where the spec sits in the command's arguments (a refusal's path). */
  readonly at: string;
  readonly grid: HeightmapGrid;
  readonly out: HeightmapOutputs;
  /** The project's materials: a materials image's values are ids of its terrain ones. */
  readonly materials: readonly MaterialDef[];
}

/**
 * Reads the image and writes its ground. A materials image (`spec.materials`, not into a heightmap layer) is opened
 * beside it and its distinct values collected in the range pass, each checked before any write. Nothing is written
 * when it is refused.
 */
export async function writeHeightmapGround(w: HeightmapGroundWrite, means: LandscapeMeans): Promise<{ ok: true; written: HeightmapWritten } | { ok: false; error: VoxelWorldError }> {
  const { gameDir, spec, at, grid, out } = w;
  let source: HeightSource;
  try {
    source = await means.open(gameDir, spec);
  } catch (e) {
    if (e instanceof HeightmapUnreadable) return refuse('heightmap_unreadable', 'validation', e.message, `${at}/image`);
    throw e;
  }
  let matSource: HeightSource | null = null;
  try {
    const counts = newWriteCounts();
    let mats: HeightmapMaterialsRead | undefined;
    const seen = new Set<number>();
    if (spec.materials !== undefined) {
      if (out.levels !== undefined) throw new Error('a materials image is written into a world grid only');
      const path = `${at}/materials/image`;
      try {
        matSource = await means.open(gameDir, { image: spec.materials.image, ...(spec.size !== undefined ? { size: spec.size } : {}) });
      } catch (e) {
        if (e instanceof HeightmapUnreadable) return refuse('materials_unreadable', 'validation', e.message, path);
        throw e;
      }
      if (!HEIGHTMAP_MATERIALS_FORMATS.includes(matSource.format) || matSource.unitMax === 1) return refuse('materials_unreadable', 'validation', `${spec.materials.image} is ${matSource.unitMax === 1 ? 'a float' : `a ${matSource.format}`} image: a materials image is an integer lossless format (PNG 8 or 16 bit, integer TIFF, BMP, PGM, raw 16-bit), each sample a material id`, path);
      if (matSource.width !== source.width || matSource.height !== source.height) return refuse('materials_size', 'validation', `${spec.materials.image} is ${matSource.width} × ${matSource.height} pixels, the heights ${source.width} × ${source.height}: a materials image has the heights' pixel size (and their origin and metres per pixel)`, path);
      mats = { source: matSource, rows: new RowCount(), columns: new Float64Array(MATERIAL_ID_MAX + 1) };
    }
    const range = await heightRange(source, spec, counts.rows, matSource === null ? undefined : { source: matSource, seen });
    // Every value a column takes is checked before any write: 0 is the import's own material.
    for (const v of [...seen].sort((a, b) => a - b)) {
      if (v === 0) continue;
      const path = `${at}/materials/image`;
      const r = Number.isInteger(v) && v >= 1 && v <= MATERIAL_ID_MAX ? terrainMaterialRefusal(w.materials, v, path) : refuse('material_not_found', 'validation', `no voxel material has id ${v} (ids are 1 … ${MATERIAL_ID_MAX})`, path);
      if (r !== null) return refuse(r.error.code, r.error.cls, `${spec.materials!.image} holds the value ${v}: ${r.error.message}`, path);
    }
    if (range === null) return refuse('no_change', 'validation', `every sample of ${spec.image} is the no-data value: nothing to write`, `${at}/noData`);
    const box = heightmapBox(coveredCells(spec, source.width, source.height), range, grid.grid.edge);
    if (box.minX < WORLD_CELL_MIN_XZ || box.minZ < WORLD_CELL_MIN_XZ || box.maxX > WORLD_CELL_MAX_XZ || box.maxZ > WORLD_CELL_MAX_XZ) return refuse('invalid_request', 'validation', `the image's ${source.width} × ${source.height} pixels at ${spec.metresPerPixel} m from [${spec.origin.join(', ')}] leave the world's cells (x and z ${WORLD_CELL_MIN_XZ * 0.5} … ${(WORLD_CELL_MAX_XZ + 1) * 0.5} m)`, `${at}/origin`);
    if (box.minY < WORLD_CELL_MIN_Y || box.maxY > WORLD_CELL_MAX_Y) return refuse('invalid_request', 'validation', `the heights ${range.min.toFixed(2)} … ${range.max.toFixed(2)} m (with the ground under them) leave the world's cells (y ${WORLD_CELL_MIN_Y * 0.5} … ${(WORLD_CELL_MAX_Y + 1) * 0.5} m)`, `${at}/heights`);
    if (box.minX > box.maxX || box.minZ > box.maxZ) return refuse('no_change', 'validation', 'the image covers no cell centre: nothing to write', `${at}/metresPerPixel`);
    const t = await writeHeightmapTiles(grid, source, spec, box, out, counts, mats, means.tiles);
    return {
      ok: true,
      written: {
        // A layer's grids hold a surface a column; the ground its cells, up to the highest it wrote over.
        box: { ...box, maxY: t.top },
        cells: out.ground === undefined ? (box.maxX - box.minX + 1) * (box.maxZ - box.minZ + 1) : t.cells,
        regions: [...t.regions].sort(),
        levels: [...t.levels].sort(),
        heightmap: { format: source.format, rows: counts.rows.most, regions: counts.regionsMost, tiles: counts.tiles, built: counts.built, uniform: counts.uniform },
        ...(mats !== undefined ? { materials: columnsByMaterial(mats.columns) } : {}),
      },
    };
  } finally {
    await source.close();
    await matSource?.close();
  }
}

/** The columns a materials import wrote, by material id (those it wrote any of). */
function columnsByMaterial(columns: Float64Array): Record<string, number> {
  const out: Record<string, number> = {};
  for (let id = 1; id < columns.length; id++) if (columns[id]! > 0) out[String(id)] = columns[id]!;
  return out;
}
