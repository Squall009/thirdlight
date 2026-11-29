/**
 * The world map's camera poses, pure: the pose that shows a world's whole
 * extent from above, the near and far planes for wherever the map's camera
 * is, the bounds a pan and a zoom keep to, and the pose a jump lands in.
 *
 * The map looks down at {@link MAP_PITCH_DEG}, never straight down, so the
 * relief reads; screen up is −z (the camera stands south of what it looks
 * at). The planes follow the camera: the near plane half the camera's height
 * over the world's top (nothing is nearer), the far plane past the world's
 * farthest corner, so the depth buffer spans only what can be drawn.
 */
import { WORK_VIEW_SKY } from './view-framing';

type V3 = readonly [number, number, number];

/** A world's extent, world metres (its listed regions' box). */
export interface MapExtent {
  readonly min: V3;
  readonly max: V3;
}

/** Where the map's camera is, what it orbits, and its planes. */
export interface MapPose {
  readonly position: V3;
  readonly target: V3;
  readonly near: number;
  readonly far: number;
  /** Metres from the camera to its target. */
  readonly distance: number;
}

/** How far the map looks down from level (degrees): off vertical, so heights read as relief. */
export const MAP_PITCH_DEG = 60;
/** Room left round the extent when the whole of it is shown (a share of the distance). */
export const MAP_FIT_MARGIN = 1.08;
/** The nearest the map zooms in (metres from the camera to the ground it looks at). */
export const MAP_MIN_DISTANCE_M = 120;
/** The farthest it zooms out, as a multiple of the distance that shows the whole extent. */
export const MAP_MAX_DISTANCE_SCALE = 1.6;
/** The near plane's floor (metres). */
export const MAP_NEAR_MIN_M = 0.5;
/** Metres from the camera to the point a jump lands on: a working view, as an edit mode opens with. */
export const MAP_JUMP_DISTANCE_M = 40;

const RAD = Math.PI / 180;

/** The unit vector from a target to the map's camera (south of it, up at the map's pitch). */
export function mapDirection(pitchDeg = MAP_PITCH_DEG): V3 {
  return [0, Math.sin(pitchDeg * RAD), Math.cos(pitchDeg * RAD)];
}

/** The eight corners of an extent. */
function corners(e: MapExtent): V3[] {
  const out: V3[] = [];
  for (const x of [e.min[0], e.max[0]]) for (const y of [e.min[1], e.max[1]]) for (const z of [e.min[2], e.max[2]]) out.push([x, y, z]);
  return out;
}

/**
 * The near and far planes for a camera at `position` over `extent`: the near half its height over the extent's top
 * (or its floor when the camera is lower), the far past the extent's farthest corner.
 */
export function mapPlanes(position: V3, extent: MapExtent): { near: number; far: number } {
  const over = position[1] - extent.max[1];
  const near = Math.max(MAP_NEAR_MIN_M, over * 0.5);
  let farthest = 0;
  for (const c of corners(extent)) farthest = Math.max(farthest, Math.hypot(c[0] - position[0], c[1] - position[1], c[2] - position[2]));
  return { near, far: Math.max(near * 2, farthest * 1.1) };
}

/**
 * The pose that shows the whole `extent` from above at the map's pitch: aimed at its middle, as near as lets every
 * corner of the box inside the view (`fovYDeg` vertical, `aspect` width over height), with {@link MAP_FIT_MARGIN}.
 */
export function mapPose(extent: MapExtent, fovYDeg: number, aspect: number): MapPose {
  const c: V3 = [(extent.min[0] + extent.max[0]) / 2, (extent.min[1] + extent.max[1]) / 2, (extent.min[2] + extent.max[2]) / 2];
  const d = mapDirection();
  // The camera's right and up: right is +x; up is d turned a quarter about x, toward −z on the ground.
  const r: V3 = [1, 0, 0];
  const u: V3 = [0, d[2], -d[1]];
  const tanY = Math.tan((fovYDeg * RAD) / 2);
  const tanX = tanY * Math.max(1e-3, aspect);
  let distance = 0;
  for (const p of corners(extent)) {
    const rel = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const along = rel[0]! * d[0] + rel[1]! * d[1] + rel[2]! * d[2];
    const x = rel[0]! * r[0] + rel[1]! * r[1] + rel[2]! * r[2];
    const y = rel[0]! * u[0] + rel[1]! * u[1] + rel[2]! * u[2];
    // In the view the corner's depth is distance − along; it fits while |x| ≤ tanX · depth and |y| ≤ tanY · depth.
    distance = Math.max(distance, Math.abs(x) / tanX + along, Math.abs(y) / tanY + along);
  }
  distance = Math.max(MAP_MIN_DISTANCE_M, distance * MAP_FIT_MARGIN);
  const position: V3 = [c[0] + d[0] * distance, c[1] + d[1] * distance, c[2] + d[2] * distance];
  return { position, target: c, distance, ...mapPlanes(position, extent) };
}

/** The point a pan may move the map's target to: inside the extent's footprint (its height kept). */
export function clampToExtent(target: V3, extent: MapExtent): [number, number, number] {
  return [Math.min(extent.max[0], Math.max(extent.min[0], target[0])), target[1], Math.min(extent.max[2], Math.max(extent.min[2], target[2]))];
}

/** How near and how far the map's zoom may go for an extent shown whole at `fitDistance`. */
export function mapZoomRange(fitDistance: number): { min: number; max: number } {
  return { min: Math.min(MAP_MIN_DISTANCE_M, fitDistance), max: Math.max(MAP_MIN_DISTANCE_M, fitDistance * MAP_MAX_DISTANCE_SCALE) };
}

/**
 * Where a jump lands: the orbit target on the ground point `at`, the camera {@link MAP_JUMP_DISTANCE_M} from it on
 * the map's heading (south of it), looking down as a working view does (the horizon {@link WORK_VIEW_SKY} of the
 * view below its top), with the planes `planes` (the view's own, as it had them before the map).
 */
export function mapJumpPose(at: V3, fovYDeg: number, planes: { near: number; far: number }): MapPose {
  const half = Math.tan((fovYDeg * RAD) / 2);
  const pitch = Math.atan((1 - 2 * WORK_VIEW_SKY) * half) / RAD;
  const d = mapDirection(pitch);
  const distance = MAP_JUMP_DISTANCE_M;
  return { position: [at[0] + d[0] * distance, at[1] + d[1] * distance, at[2] + d[2] * distance], target: [at[0], at[1], at[2]], distance, near: planes.near, far: planes.far };
}

/** A typed place on the ground: `x, z` in metres (a comma or spaces between); null when it is not two numbers. */
export function parseMapPlace(text: string): [number, number] | null {
  const parts = text.trim().split(/[\s,;]+/).filter((p) => p !== '');
  if (parts.length !== 2) return null;
  const n = parts.map(Number);
  return n.every((v) => Number.isFinite(v)) ? [n[0]!, n[1]!] : null;
}
