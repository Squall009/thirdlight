/**
 * Material seams on flat walls: where two construction materials of the
 * same role meet on one flat plane (a dado rail between a wainscot and the
 * wall above it, a plinth, a splashback's edge), so a kit can dress the line
 * where one material stops and the other starts. Two slots: the
 * **horizontal** seam (one material over the other) and the **vertical**
 * seam (one beside the other), each a 0.5 m piece along one cell's edge, as
 * every slot is.
 *
 * **Where.** A seam lies on a wall face: two solid construction cells of
 * one role and two materials side by side (one above the other, or beside
 * it along the face), both faces toward one horizontal direction open (air,
 * a liquid; never an opening, where a portal prop stands, nor ground). One
 * material running on makes no seam; a floor's faces are not walls (the
 * seam slots are about walls). Its edge is a flat face's (two solid cells
 * side by side), so the edge pass puts no piece there and the two never meet.
 *
 * **Whose piece it is.** There is no winner (owner): each of the two
 * materials whose kit fills the slot dresses the seam from its own kit, so
 * where both kits fill it both draw (the backend names the place in Problems
 * until the author leaves the slot in one kit). Two materials of one kit draw
 * that kit's piece once.
 *
 * **Anchor and orientation.** Each seam has one anchor, so a derive lists it
 * once whichever chunk holds which cell: the lower cell of a horizontal seam,
 * and of a vertical one the cell whose case +x side the other lies on. In its
 * case's own orientation (as every case: the open side toward +z, up +y) a
 * horizontal seam runs along x on the anchor's top front edge and a vertical
 * one up y on its +x front edge; the yaw (0–3, each taking +x to +z) turns it
 * onto the face.
 *
 * Reads one cell round a cell; pure and per thread.
 */
import { OPEN_ROLE, roleLookup } from './role-traits';
import { SURFACE_ISO } from './derived-mesh';
import { isConstructionRole, MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, valueDensity } from './record';

/** The seam slots, in the case table's order. */
export const SEAM_CASE_IDS = Object.freeze(['seam-horizontal', 'seam-vertical'] as const);
export type SeamCaseId = (typeof SEAM_CASE_IDS)[number];

/** A seam's kind: its index in {@link SEAM_CASE_IDS}. */
export const SEAM_KIND = Object.freeze({ horizontal: 0, vertical: 1 });

/**
 * Per yaw (0–3): the face's direction out of the wall (x, z), and the case's +x along the face (x, z): where a
 * vertical seam's other cell lies.
 */
export const SEAM_YAWS: readonly (readonly [fx: number, fz: number, tx: number, tz: number])[] = Object.freeze([
  [0, 1, 1, 0],
  [-1, 0, 0, 1],
  [0, -1, -1, 0],
  [1, 0, 0, -1],
]);

const FILL_ROLE = roleLookup((t) => t.shape === 'fill');
const PORTAL_ROLE = roleLookup((t) => t.portal);

const roleOf = (v: number): number => (v >>> ROLE_SHIFT) & ROLE_MASK;

/** Whether two cells (values, densities) are two construction materials of the same role, both solid: a seam's two sides. */
export function seamSides(a: number, da: number, b: number, db: number): boolean {
  const ra = roleOf(a);
  const rb = roleOf(b);
  if (!isConstructionRole(ra) || ra !== rb || da < SURFACE_ISO || db < SURFACE_ISO) return false;
  const ma = a & MATERIAL_ID_MAX;
  const mb = b & MATERIAL_ID_MAX;
  return ma !== 0 && mb !== 0 && ma !== mb;
}

/** Whether a cell (value, density) leaves the wall face before it open for a seam: open space, not an opening and not ground. */
export function seamFaceOpen(v: number, d: number): boolean {
  const r = roleOf(v);
  if (PORTAL_ROLE[r] === 1 || (FILL_ROLE[r] === 1 && d > 0)) return false;
  return OPEN_ROLE[r] === 1 || d < SURFACE_ISO;
}

/** One seam found in a box of cells (the backend's Problems scan). */
export interface SeamPlace {
  /** The anchor cell (the box's cells). */
  readonly cell: readonly [number, number, number];
  readonly kind: SeamCaseId;
  readonly yaw: number;
  /** The anchor's material, then the other side's. */
  readonly materials: readonly [number, number];
}

/**
 * Calls `found` for every seam anchored in the box [lo, hi) (inclusive lo, exclusive hi, cells), reading cells
 * through `at` (0 outside what it holds: air), each anchor's seams in yaw order, horizontal before vertical; stops
 * when `found` returns true. The derive's finder (case-finders.ts) asks the same two predicates, so both name the
 * same seams; a damaged hole or a roof plane cell (which the derive does not dress) is not told apart here.
 */
export function forEachSeam(at: (x: number, y: number, z: number) => number, lo: readonly number[], hi: readonly number[], found: (p: SeamPlace) => boolean): void {
  for (let x = lo[0]!; x < hi[0]!; x++) for (let z = lo[2]!; z < hi[2]!; z++) for (let y = lo[1]!; y < hi[1]!; y++) {
    const a = at(x, y, z);
    if (a === 0 || !isConstructionRole(roleOf(a))) continue;
    const da = valueDensity(a);
    for (let yaw = 0; yaw < 4; yaw++) {
      const [fx, fz, tx, tz] = SEAM_YAWS[yaw]!;
      const fa = at(x + fx, y, z + fz);
      if (!seamFaceOpen(fa, valueDensity(fa))) continue;
      const others: readonly (readonly [SeamCaseId, number, number, number])[] = [[SEAM_CASE_IDS[0], 0, 1, 0], [SEAM_CASE_IDS[1], tx, 0, tz]];
      for (const [kind, ox, oy, oz] of others) {
        const b = at(x + ox, y + oy, z + oz);
        if (!seamSides(a, da, b, valueDensity(b))) continue;
        const fb = at(x + ox + fx, y + oy, z + oz + fz);
        if (!seamFaceOpen(fb, valueDensity(fb))) continue;
        if (found({ cell: [x, y, z], kind, yaw, materials: [a & MATERIAL_ID_MAX, b & MATERIAL_ID_MAX] })) return;
      }
    }
  }
}
