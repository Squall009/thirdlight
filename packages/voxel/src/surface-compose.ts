/**
 * The surface under a world point composed over a world's lattices, as both
 * readers of it answer: a running game (`ctx.voxels.surfaceAt`) and the
 * backend's `queryVoxels`. A structure's surface under the point answers
 * before the world's, in the order the structures are given (ascending grid
 * id): a point on a house's floor reads the floor, in that grid's cells
 * alone, by the snap of the per-point form. Else the world's own cells
 * answer at the point's row. The arithmetic is the per-point form's
 * (surface-fields.ts); the readers differ only in how they read cells (a
 * game's loaded chunks, the backend's region files) and in their answer's
 * shape, so the order, the row snap and the mapping are made once here.
 */
import { cellInWorld, VOXEL_SIZE_M } from './coords';
import { SURFACE_NO_ROW, surfacePoint, surfaceRowUnder, type SurfacePoint, type SurfaceSource } from './surface-fields';

/** One grid's cells as the composition reads them. */
export interface SurfaceLattice {
  /** Its grid id (the world grid's for the world). */
  readonly grid: number;
  /** The cell holding a world point (metres), in the lattice's own cells. */
  cellAt(x: number, y: number, z: number): readonly [number, number, number];
  /** Whether a structure's cells reach the column of `cell` at all (absent: they may). */
  reaches?(cell: readonly [number, number, number]): boolean;
  /** Its cells as the per-point form reads them, for a point in cell row `y`. */
  source(y: number): SurfaceSource;
  /** A point of the lattice (metres) in world metres; absent: the world grid (the same). */
  toWorld?(x: number, y: number, z: number): readonly [number, number, number];
}

/** Which lattice answered and where: the surface cell's middle in world metres, and how far up its cells start. */
export interface SurfaceHit {
  readonly grid: number;
  readonly at: readonly [number, number, number];
  readonly dy: number;
}

/**
 * The surface under a world point (metres) over `structures` (in order) then
 * `world`, its fields written into `out`. Null: no surface within reach;
 * `unknown`: a cell needed is not known (not loaded, or damaged).
 */
export function composeSurface(structures: Iterable<SurfaceLattice>, world: SurfaceLattice, x: number, y: number, z: number, distances: boolean, out: SurfacePoint): SurfaceHit | null | 'unknown' {
  const s = VOXEL_SIZE_M;
  for (const g of structures) {
    const c = g.cellAt(x, y, z);
    if (g.reaches?.(c) === false) continue;
    const src = g.source(c[1]);
    const row = surfaceRowUnder(src, c[0], c[1], c[2]);
    if (row === null) return 'unknown';
    if (row === SURFACE_NO_ROW) continue;
    const got = surfacePoint(src, c[0], row, c[2], distances, out);
    if (got !== true) return got === null ? 'unknown' : null;
    const toWorld = g.toWorld ?? ((a: number, b: number, d: number) => [a, b, d] as const);
    return { grid: g.grid, at: toWorld((c[0] + 0.5) * s, (row + 0.5) * s, (c[2] + 0.5) * s), dy: toWorld(0, 0, 0)[1] };
  }
  const c = world.cellAt(x, y, z);
  if (!cellInWorld(c[0], c[1], c[2])) return null;
  const got = surfacePoint(world.source(c[1]), c[0], c[1], c[2], distances, out);
  if (got !== true) return got === null ? 'unknown' : null;
  return { grid: world.grid, at: [(c[0] + 0.5) * s, (out.row + 0.5) * s, (c[2] + 0.5) * s], dy: 0 };
}

/** A composed surface's fields in world metres (null distances: not asked for). */
export interface SurfaceAnswerFields {
  readonly grid: number;
  readonly at: [number, number, number];
  readonly height: number;
  readonly slope: number;
  readonly material: number;
  readonly role: number;
  readonly wetness: number;
  readonly sky: boolean;
  readonly water: { readonly top: number; readonly depth: number; readonly material: number } | null;
  readonly gas: { readonly bottom: number; readonly top: number; readonly density: number; readonly material: number } | null;
  readonly materialEdge: number | null;
  readonly construction: number | null;
}

/** The fields a reader answers for a hit, from the kernel's values in a lattice whose cells start `hit.dy` metres up. */
export function surfaceAnswerFields(hit: SurfaceHit, p: SurfacePoint, distances: boolean): SurfaceAnswerFields {
  const dy = hit.dy;
  return {
    grid: hit.grid,
    at: [hit.at[0], hit.at[1], hit.at[2]],
    height: p.height + dy,
    slope: p.slope,
    material: p.material,
    role: p.role,
    wetness: p.wetness,
    sky: p.sky === 1,
    water: p.waterMaterial === 0 ? null : { top: p.waterTop + dy, depth: p.waterDepth, material: p.waterMaterial },
    gas: p.gasMaterial === 0 ? null : { bottom: p.gasBottom + dy, top: p.gasTop + dy, density: p.gasDensity, material: p.gasMaterial },
    materialEdge: distances ? p.materialEdge : null,
    construction: distances ? p.construction : null,
  };
}
