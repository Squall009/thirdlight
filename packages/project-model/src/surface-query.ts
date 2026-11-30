/**
 * One surface query over terrains: the ground at a world point — its height,
 * normal, slope and material layer weights — for footsteps, effects and
 * placement tools. Scripts ask it as `ctx.surface`, tools as the backend's
 * `querySurface`; both read through here, so they agree with each other and
 * with what the colliders hold.
 *
 * Which surface answers: each terrain's ground under the point
 * (`TerrainField`: the heightfield's triangles; none over a hole) when it
 * lies at or below the point (within {@link SURFACE_SINK_METRES}: feet sunk
 * a little into the ground still stand on it). Terrain over the point
 * answers only when nothing lies below it (a point inside the ground climbs
 * to the surface). The highest of these wins.
 *
 * Weights are what the ground shows there, strongest first, summing to 1:
 * its nearest sample's layers (baked rules under hand paint).
 *
 * Pure.
 */
import type { TerrainField } from './terrain-field';

/** A terrain as the surface query reads it (only its loaded tiles have ground). */
export interface SurfaceTerrainSource {
  readonly kind: 'terrain';
  /** The terrain's object id. */
  readonly id: string;
  readonly field: TerrainField;
}

export type SurfaceSource = SurfaceTerrainSource;

/** The ground at a point. */
export interface SurfaceAt {
  /** What answered (a terrain) and its object id. */
  source: 'terrain';
  object: string;
  /** World height (metres) and the point on the ground. */
  height: number;
  point: [number, number, number];
  /** Unit normal (world). */
  normal: [number, number, number];
  /** Degrees from level. */
  slope: number;
  /** The material layers showing, strongest first, and their weights (0–1, summing to 1). */
  layers: number[];
  weights: number[];
  /** Painted wetness 0–1 (0 on terrain). */
  wetness: number;
}

/**
 * How far terrain may stand over the asked point and still count as the
 * ground under it (a foot sunk into the slope, a sample's 16-bit rounding):
 * well under a storey, so ground over a cellar's ceiling never does.
 */
export const SURFACE_SINK_METRES = 0.25;

/**
 * The ground at or below world point (x, y, z) from the sources (see the
 * module comment); `y` +Infinity asks for the top surface there. Null: no
 * source has ground there.
 */
export function surfaceAt(sources: readonly SurfaceSource[], x: number, y: number, z: number): SurfaceAt | null {
  if (!Number.isFinite(x) || !Number.isFinite(z) || Number.isNaN(y)) return null;
  let best: { height: number; s: SurfaceTerrainSource; hit: NonNullable<ReturnType<TerrainField['sample']>> } | null = null;
  /** The lowest terrain over the point: the answer only when nothing lies at or below it. */
  let over: { s: SurfaceTerrainSource; hit: NonNullable<ReturnType<TerrainField['sample']>> } | null = null;
  for (const s of sources) {
    const smp = s.field.sample(x, z);
    if (smp === null) continue;
    if (smp.height > y + SURFACE_SINK_METRES) {
      if (over === null || smp.height < over.hit.height) over = { s, hit: smp };
      continue;
    }
    if (best === null || smp.height > best.height) best = { height: smp.height, s, hit: smp };
  }
  if (best === null && over !== null) best = { height: over.hit.height, s: over.s, hit: over.hit };
  if (best === null) return null;
  const smp = best.hit;
  return { source: 'terrain', object: best.s.id, height: smp.height, point: [x, smp.height, z], normal: smp.normal, slope: smp.slope, layers: smp.layers, weights: smp.weights.map((w) => w / 255), wetness: 0 };
}
