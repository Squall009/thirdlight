/**
 * Goldens of the hard-case world (features.ts) per case, measured by the
 * harness (mesh-cases.ts) on the reference surface nets: the "before" a
 * terrain mesher is held to. Errors are rounded up to the micrometre;
 * triangles are those in each case's measuring box. The reference keeps
 * every probe, so no case lists a lost one.
 */
import type { CaseGolden } from './mesh-cases';

export const REFERENCE_GOLDENS: Readonly<Record<string, CaseGolden>> = {
  'slope-1:20': { triangles: 5768, maxErrorM: 0.049505, meanErrorM: 0.026723, lost: [] },
  'slope-1:5': { triangles: 6885, maxErrorM: 0.043671, meanErrorM: 0.018402, lost: [] },
  'bank-1:1': { triangles: 8052, maxErrorM: 0.119939, meanErrorM: 0.017362, lost: [] },
  'cliff-20m': { triangles: 9568, maxErrorM: 0.172787, meanErrorM: 0.028068, lost: [] },
  'terraces-1': { triangles: 6344, maxErrorM: 0.150001, meanErrorM: 0.038817, lost: [] },
  'terraces-2': { triangles: 6864, maxErrorM: 0.150001, meanErrorM: 0.043159, lost: [] },
  'overhang': { triangles: 9568, maxErrorM: 0.150001, meanErrorM: 0.026284, lost: [] },
  'arch': { triangles: 7544, maxErrorM: 0.233334, meanErrorM: 0.026629, lost: [] },
  'cave': { triangles: 12316, maxErrorM: 0.233334, meanErrorM: 0.026617, lost: [] },
  'wall-1': { triangles: 6332, maxErrorM: 0.166504, meanErrorM: 0.026917, lost: [] },
  'spike-1': { triangles: 5488, maxErrorM: 0.166504, meanErrorM: 0.026369, lost: [] },
  'pit-1': { triangles: 5432, maxErrorM: 0.166504, meanErrorM: 0.025548, lost: [] },
  'hole-1': { triangles: 7052, maxErrorM: 0.166504, meanErrorM: 0.025022, lost: [] },
  'bumps': { triangles: 6384, maxErrorM: 0.132553, meanErrorM: 0.026261, lost: [] },
};

/** A case's shading-normal bounds (degrees from the analytic solid's normal, harness `measureNormals`). */
export interface NormalGolden {
  readonly p50Deg: number;
  readonly p95Deg: number;
  readonly maxDeg: number;
}

/**
 * The terrain mesher's normals per case, rounded up to 0.1°: smooth lattice
 * normals over 4 × 4 columns, every other vertex the blurred fill's gradient,
 * no vertex split. Natural ground is drawn soft, so where a case's analytic
 * solid has a sharp edge (a cliff's top, a terrace's lip, a wall's foot, a
 * spike's tip) the drawn normal leans between its faces and the p95/max there
 * measure that rounding; the slopes stay within a couple of degrees. Ground
 * steeper than about 39° is the soft fit's too (a steep wall's columns drew
 * a comb on the lattice): the 1:1 bank's p50 0.3° → 0.5°, the terraces' 2-cell
 * risers and the bumps' flanks lean more (p95 36.1° → 46.0°, 15.0° → 20.2°).
 */
export const TERRAIN_NORMAL_GOLDENS: Readonly<Record<string, NormalGolden>> = {
  'slope-1:20': { p50Deg: 0.3, p95Deg: 1.3, maxDeg: 1.5 },
  'slope-1:5': { p50Deg: 0.8, p95Deg: 1.2, maxDeg: 1.6 },
  'bank-1:1': { p50Deg: 0.5, p95Deg: 5.9, maxDeg: 27.2 },
  'cliff-20m': { p50Deg: 0.0, p95Deg: 10.5, maxDeg: 38.6 },
  'terraces-1': { p50Deg: 0.0, p95Deg: 63.5, maxDeg: 63.5 },
  'terraces-2': { p50Deg: 0.0, p95Deg: 46.0, maxDeg: 46.0 },
  'overhang': { p50Deg: 0.0, p95Deg: 30.9, maxDeg: 38.6 },
  'arch': { p50Deg: 0.0, p95Deg: 36.7, maxDeg: 68.0 },
  'cave': { p50Deg: 0.0, p95Deg: 36.7, maxDeg: 64.3 },
  'wall-1': { p50Deg: 0.0, p95Deg: 56.6, maxDeg: 83.7 },
  'spike-1': { p50Deg: 0.0, p95Deg: 0.0, maxDeg: 86.4 },
  'pit-1': { p50Deg: 0.0, p95Deg: 0.0, maxDeg: 84.6 },
  'hole-1': { p50Deg: 0.0, p95Deg: 34.7, maxDeg: 83.7 },
  'bumps': { p50Deg: 0.0, p95Deg: 20.2, maxDeg: 36.9 },
};
