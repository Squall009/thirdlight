/**
 * How surfaces near the eye are drawn with relief: carved to their
 * material's heights by the GPU from the world builder's patches
 * (relief-patches.ts). What a quality level and a world ask for, and where
 * it ends; nothing here moves with the eye, so nothing is derived or sent
 * again as it does.
 */
import { VOXEL_RING_SCALES } from './stream-ring';

/**
 * A quality level's relief (`voxelRelief`): how many points a near surface gets along 16 pixels of the picture (2: one
 * every 8 pixels), or 0: none, its heights shade it through its normal only.
 */
export const RELIEF_STEPS: readonly number[] = Object.freeze([0, 2, 4, 8]);

/** The page's word over every quality level's relief (`?voxelRelief=4`: one of {@link RELIEF_STEPS}, to compare). */
export const VOXEL_RELIEF_URL_PARAM = 'voxelRelief';

/** Pixels of the picture {@link RELIEF_STEPS} counts points along. */
export const RELIEF_STEP_PIXELS = 16;

/** Relief by quality tier: none on any until the owner has seen what it costs on real graphics cards; a level asks for it with its own `voxelRelief`. */
export const RELIEF_STEPS_BY_TIER: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({ low: 0, medium: 0, high: 0 });

/**
 * How a tier scales the relief distance: its own, not the ring scale, because the distance follows what is
 * seen (medium 16 m, high 24 m), not the memory budget's area. A level's own ring scale, `voxelRings`, moves it by the
 * same factor against the tier's ring scale.
 */
export const RELIEF_RING_SCALES: Readonly<Record<'low' | 'medium' | 'high', number>> = Object.freeze({ low: VOXEL_RING_SCALES.low, medium: 1, high: 1.5 });

/** Where relief ends by default (cells from the eye): 16 m, scaled per quality level (by {@link RELIEF_RING_SCALES}). */
export const DEFAULT_RELIEF_RADIUS_CELLS = 32;

/** Cells over which the carving fades to none before it ends (4 m). */
export const RELIEF_FADE_CELLS = 8;

/** A world's relief at a quality level: its points ({@link RELIEF_STEPS}; 0: none) and where it ends (cells from the eye). */
export interface ReliefSettings {
  readonly n: number;
  readonly radius: number;
}

/** No relief. */
export const NO_RELIEF: ReliefSettings = Object.freeze({ n: 0, radius: 0 });

/** The fade of a relief ending at `radius` cells: none from `end` on, full up to `start` (cells). */
export function reliefFade(radius: number): { readonly start: number; readonly end: number } {
  const end = Math.max(0, radius);
  return { start: Math.max(0, end - RELIEF_FADE_CELLS), end };
}

/** Throws unless a world's relief is usable. */
export function checkReliefSettings(s: ReliefSettings): void {
  if (!RELIEF_STEPS.includes(s.n)) throw new RangeError(`relief: n ${s.n} (one of ${RELIEF_STEPS.join(', ')})`);
  if (!Number.isFinite(s.radius) || s.radius < 0) throw new RangeError(`relief: radius ${s.radius} cells`);
}
