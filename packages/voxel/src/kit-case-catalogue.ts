/**
 * The edge case catalogue: the role spec's v1, approved by the owner
 * (docs/architecture/voxel-role-spec.md; its id is a label, no stored
 * format names it). A new case only adds a slot. Walls,
 * floors, stairs, pillars, foundations and flat roofs are plain voxel faces
 * and get no case of their own; a detail piece goes only where faces meet.
 * Its 19 cases come from four passes:
 *
 * - **edges and corners** (edge-cases.ts): per 0.5 m lattice edge and lattice
 *   corner, from the 4 or 8 cells round it, 10 cases with a yaw;
 * - **roof edges**: ridge, eave, gable edge (verge), hip and valley of a
 *   sloped roof's planes, written by the roof mesher;
 * - **damage** (damage-stages.ts): a construction cell shown as a hole
 *   (damage stage 2 or 3 of its kit) dresses each intact face opening toward
 *   it with several pieces of that stage's slot (`damage-stage-2`,
 *   `damage-stage-3`), from the face's own kit. A cracked cell (stage 1) is
 *   drawn by the surface shader's overlay and takes no piece of its own;
 * - **seams** (seam-cases.ts): where two construction materials of one role
 *   meet on a flat wall, one over the other (`seam-horizontal`) or one
 *   beside the other (`seam-vertical`), dressed from the kit of each of the
 *   two materials that fills the slot (no winner).
 *
 * Every case is a kit's slot: its id is the slot's stable name, and a kit
 * fills it with meshes or leaves it empty (nothing drawn). The catalogue is
 * the **case table**, open and versioned: each row names the finder that
 * places it (case-finders.ts), every slot is optional, and a kit naming a
 * slot the table lacks keeps it and is told so (the kit check), never
 * refused. A slot is added as a row appended at the end (so no case index
 * and no kit's piece numbers move) with its finder, and the version goes
 * up; no kit file is rewritten. Every case is
 * written in its own orientation: the open side toward +z (a vertical edge
 * or a corner: +x and +z), a run along x, up +y. The catalogue has no
 * window rules (beams and banisters, the cases a window inferred, are not
 * part of the voxel world: their cells are plain voxels) and no role has a
 * fallback case, so no cell carries a window case. Nothing stores a case.
 */
import { EDGE_CASE_IDS } from './edge-cases';
import { CASE_ROLES, type CaseCatalogueDef, type CaseDef } from './kit-cases';
import { DAMAGE_PIECE_SLOTS } from './damage-stages';
import { CONSTRUCTION_ROLES, VOXEL_ROLE } from './record';
import { SEAM_CASE_IDS } from './seam-cases';

const R = VOXEL_ROLE;

/** Cases a finder places (case-finders.ts): whole cells keep their base and the box. */
const kept = (id: string, roles: readonly number[], finder: string, note: string): CaseDef => ({ id, roles, base: 'keep', shape: 'box', note, finder });

/** The edge pass's cases, one line each (in {@link EDGE_CASE_IDS} order). */
const EDGE_NOTES: Readonly<Record<(typeof EDGE_CASE_IDS)[number], string>> = {
  'edge-out-top': 'outer edge, the solid cell below it: a wall top, a stair nosing, a floor edge',
  'edge-out-vertical': 'outer vertical edge: an outside wall corner, a jamb',
  'edge-out-bottom': 'outer edge, the solid cell above it: a lintel underside, an overhang',
  'edge-in-top': 'inner edge, the open cell below it: wall meets ceiling',
  'edge-in-vertical': 'inner vertical edge: an inside wall corner',
  'edge-in-bottom': 'inner edge, the open cell above it: wall meets floor, a riser foot',
  'corner-out-top': 'outer corner, the solid cell below it: a box top corner',
  'corner-out-bottom': 'outer corner, the solid cell above it: a box bottom corner',
  'corner-in-top': 'inner corner, the open cell below it',
  'corner-in-bottom': 'inner corner, the open cell above it',
};

const cases: CaseDef[] = [
  ...EDGE_CASE_IDS.map((id) => kept(id, CONSTRUCTION_ROLES, 'edges', EDGE_NOTES[id])),
  kept('roof-ridge', [R.roof], 'roof-edges', 'the top line of two roof planes meeting'),
  kept('roof-eave', [R.roof], 'roof-edges', 'the lowest edge of a roof plane'),
  kept('roof-gable', [R.roof], 'roof-edges', 'the sloped end of a roof plane at a gable: the verge'),
  kept('roof-hip', [R.roof], 'roof-edges', 'an outside corner line of two roof planes'),
  kept('roof-valley', [R.roof], 'roof-edges', 'an inside corner line of two roof planes'),
  kept(DAMAGE_PIECE_SLOTS[2], CONSTRUCTION_ROLES, 'damage', 'an intact face opening toward a hole at damage stage 2: many pieces scattered over it'),
  kept(DAMAGE_PIECE_SLOTS[3], CONSTRUCTION_ROLES, 'damage', 'an intact face opening toward a hole at damage stage 3: fewer pieces scattered over it'),
  // Version 4: the seam rows, appended (no case index and no kit's piece numbers move).
  kept(SEAM_CASE_IDS[0], CONSTRUCTION_ROLES, 'seams', 'two materials of one role meeting on a flat wall, one over the other: a dado rail, a plinth, a splashback\'s top'),
  kept(SEAM_CASE_IDS[1], CONSTRUCTION_ROLES, 'seams', 'two materials of one role meeting on a flat wall, one beside the other: a splashback\'s end, a panel\'s side'),
];

/** No role has a fallback case: a cell no window rule matches carries none. */
const NO_FALLBACK = Object.freeze(Object.fromEntries(CASE_ROLES.map((r) => [r, null])));

/** The edge catalogue (see the file comment: the role spec's v1). */
export const EDGE_CASE_CATALOGUE: CaseCatalogueDef = Object.freeze({
  id: 'edges-draft',
  version: 4,
  draft: false,
  cases,
  rules: [],
  fallback: NO_FALLBACK,
});
