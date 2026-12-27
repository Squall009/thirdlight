/**
 * The case finders: the passes that say which of a case table's cases a
 * cell owns, each keyed to the table's rows. A row of the case table
 * (kit-case-catalogue.ts) names its finder; a finder places only the cases
 * whose rows name it, so the slot list is open: a new slot is a row of the
 * table plus its finder here, and no kit file changes (a kit leaving the
 * slot out draws that place plain, as every unfilled slot does; a kit naming
 * a slot this engine has no row for keeps it and never draws it,
 * piece-table.ts `kitPieceList`).
 *
 * Finders run in this list's order, a cell's pieces listed in that order
 * (its edges and corners, its roof edges, its damage pieces, its seams), and a finder
 * may end the cell (a roof plane cell takes its roof edges and no other).
 * The order is part of what a derive writes: append a finder, never move one.
 */
import type { Neighbourhood } from './assembly';
import { FORM_BASE, FORM_HOLE, FORM_SHAPE, formBaseOf, formShapeOf } from './case-forms';
import { DAMAGE_PIECE_SLOTS } from './damage-stages';
import { INSTANCE_FLAG, INSTANCE_PLACE } from './derived-mesh';
import { EDGE_CASE_IDS, edgeCaseOf, edgeYawOf, PIECE_SLOTS, SELF_BLOCK, slotDressing, type EdgeMasks } from './edge-cases';
import type { CaseCatalogueDef } from './kit-cases';
import { cellDamageStages, damageLookOf, damageStageOf, type PieceTable } from './piece-table';
import { ROOF_EDGE_CASE_IDS, roofEdgesOf } from './roof-words';
import { SEAM_CASE_IDS, SEAM_YAWS, seamFaceOpen, seamSides } from './seam-cases';
import { isConstructionRole, MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT } from './record';

/** What a finder reads of a derive (derive-pieces.ts builds it once a cell). */
export interface CaseFinderInputs {
  readonly n: Neighbourhood;
  readonly forms: Uint8Array;
  readonly table: PieceTable;
  /** Roof plane words (roof-mesher.ts). */
  readonly roofs: Uint32Array;
  /** The edge pass's pieces of the derive unit's cells. */
  readonly edges: EdgeMasks;
}

/**
 * Places one piece of the case at `caseIndex` (the table's; −1: the table has no row for it, nothing placed) with
 * its yaw, placement, flags, mirror, dressing word (edge-cases.ts `slotDressing`; absent: its own cell) and scatter
 * index.
 */
export type PutPiece = (caseIndex: number, yaw: number, place: number, flags: number, mirror?: boolean, dressing?: number, scatter?: number) => void;

/** A finder: its id (what a row names), the cases it can find, and its pass over one cell. */
export interface CaseFinder {
  readonly id: string;
  /** The case ids it finds, in its own order: `cases[k]` is the table's index of `finds[k]` (−1: no row of this finder). */
  readonly finds: readonly string[];
  /** Places cell `i`'s cases; true: the cell takes no piece from the finders after it. */
  run(f: CaseFinderInputs, i: number, cases: Int32Array, put: PutPiece): boolean;
}

/** The edge pass's lattice edges and corners (edge-cases.ts): one piece each, in the kit of the cell that dresses it. */
const EDGES: CaseFinder = {
  id: 'edges',
  finds: EDGE_CASE_IDS,
  run(f, i, cases, put) {
    const mask = f.edges.pieces[i]!;
    if (mask === 0) return false;
    const inner = f.edges.inner[i]!;
    for (let k = 0; k < PIECE_SLOTS; k++) {
      if (((mask >>> k) & 1) === 0) continue;
      const isInner = ((inner >>> k) & 1) === 1;
      const dressing = slotDressing(f.n, i, k, isInner, f.table.materialKit);
      if (dressing >= 0) put(cases[edgeCaseOf(k, isInner)]!, edgeYawOf(k, isInner), INSTANCE_PLACE.upright, 0, false, dressing);
    }
    return false;
  },
};

/** A roof plane cell's ridge, eave, verge, hip and valley (roof-words.ts), none on one wearing a damaged look; such a cell takes no other piece. */
const ROOF_EDGES: CaseFinder = {
  id: 'roof-edges',
  finds: ROOF_EDGE_CASE_IDS,
  run(f, i, cases, put) {
    const roof = f.roofs[i]!;
    if (roof === 0) return false;
    if (damageLookOf(f.table, f.n.values[i]!) !== 0) return true;
    for (const e of roofEdgesOf(roof)) {
      const flags = (e.half === true ? INSTANCE_FLAG.half : 0) | (e.shallow === true ? INSTANCE_FLAG.shallow : 0) | (e.high === true ? INSTANCE_FLAG.high : 0);
      put(cases[ROOF_EDGE_CASE_IDS.indexOf(e.caseId)] ?? -1, e.yaw, e.centred === true ? INSTANCE_PLACE.centred : INSTANCE_PLACE.upright, flags, e.mirror === true);
    }
    return true;
  },
};

/** The six face directions: neighbourhood offset factors (x, y, z) and a damage piece's yaw and placement there. */
const FACE_DIRS: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 1, 0, INSTANCE_PLACE.upright],
  [-1, 0, 0, 1, INSTANCE_PLACE.upright],
  [0, 0, -1, 2, INSTANCE_PLACE.upright],
  [1, 0, 0, 3, INSTANCE_PLACE.upright],
  [0, 1, 0, 0, INSTANCE_PLACE.faceUp],
  [0, -1, 0, 0, INSTANCE_PLACE.faceDown],
];

/** Damage (damage-stages.ts): each intact body face toward a hole carries that stage's pieces from its own kit. */
const DAMAGE: CaseFinder = {
  id: 'damage',
  finds: [DAMAGE_PIECE_SLOTS[2], DAMAGE_PIECE_SLOTS[3]],
  run(f, i, cases, put) {
    const form = f.forms[i]!;
    if (formBaseOf(form) !== FORM_BASE.keep || formShapeOf(form) !== FORM_SHAPE.box) return false;
    const s = f.n.side;
    const v = f.n.values[i]!;
    for (let d = 0; d < FACE_DIRS.length; d++) {
      const dir = FACE_DIRS[d]!;
      const j = i + (dir[0] * s + dir[2]) * s + dir[1];
      if (f.forms[j] !== FORM_HOLE) continue;
      // The hole's stage is its own kit's; how many pieces the face carries is the face's kit's.
      const stage = damageStageOf(f.table, f.n.values[j]!);
      const caseIndex = stage >= 2 ? (cases[stage - 2] ?? -1) : -1;
      if (caseIndex < 0) continue;
      const count = cellDamageStages(f.table, v).pieces[stage]!;
      for (let k = 0; k < count; k++) put(caseIndex, dir[3], dir[4], 0, false, SELF_BLOCK, k);
    }
    return false;
  },
};

/** A seam's other cell as a 3³ block index round the anchor: above it (horizontal), and per yaw beside it along the face (vertical). */
const SEAM_UP_BLOCK = 16;
const SEAM_SIDE_BLOCKS = SEAM_YAWS.map(([, , tx, tz]) => (tx + 1) * 9 + 3 + (tz + 1));

/**
 * Material seams on flat walls (seam-cases.ts): the anchor places the seam once from each of the two materials'
 * kits (no winner: where both fill the slot both draw), once when both are one kit's. A hole or a roof plane cell on
 * the other side dresses no seam (they draw no flat face there), nor does a cell wearing a damaged look on either.
 */
const SEAMS: CaseFinder = {
  id: 'seams',
  finds: SEAM_CASE_IDS,
  run(f, i, cases, put) {
    const n = f.n;
    const vals = n.values;
    const shapes = n.shapes;
    const a = vals[i]!;
    if (!isConstructionRole((a >>> ROLE_SHIFT) & ROLE_MASK) || damageLookOf(f.table, a) !== 0) return false;
    const da = shapes[i]!;
    const s = n.side;
    const kit = f.table.materialKit;
    for (let yaw = 0; yaw < 4; yaw++) {
      const dir = SEAM_YAWS[yaw]!;
      const face = (dir[0] * s + dir[1]) * s;
      if (!seamFaceOpen(vals[i + face]!, shapes[i + face]!)) continue;
      for (let k = 0; k < 2; k++) {
        const caseIndex = cases[k]!;
        if (caseIndex < 0) continue;
        const j = i + (k === 0 ? 1 : (dir[2] * s + dir[3]) * s);
        const b = vals[j]!;
        if (!seamSides(a, da, b, shapes[j]!) || f.forms[j] === FORM_HOLE || f.roofs[j] !== 0 || damageLookOf(f.table, b) !== 0) continue;
        if (!seamFaceOpen(vals[j + face]!, shapes[j + face]!)) continue;
        put(caseIndex, yaw, INSTANCE_PLACE.upright, 0, false, SELF_BLOCK);
        if (kit[a & MATERIAL_ID_MAX] !== kit[b & MATERIAL_ID_MAX]) put(caseIndex, yaw, INSTANCE_PLACE.upright, 0, false, k === 0 ? SEAM_UP_BLOCK : SEAM_SIDE_BLOCKS[yaw]!);
      }
    }
    return false;
  },
};

/** Every finder, in the order a cell's pieces are listed (append only). */
export const CASE_FINDERS: readonly CaseFinder[] = Object.freeze([EDGES, ROOF_EDGES, DAMAGE, SEAMS]);

/** A table's finders that have rows, each with the table's index of every case it finds (−1: no row). */
export type TableFinders = readonly { readonly finder: CaseFinder; readonly cases: Int32Array }[];

const tableFinderCache = new WeakMap<CaseCatalogueDef, TableFinders>();

/** The finders `cat`'s rows name, keyed to its rows (a row's case placed only by the finder it names). */
export function tableFinders(cat: CaseCatalogueDef): TableFinders {
  let out = tableFinderCache.get(cat);
  if (out === undefined) {
    out = CASE_FINDERS.flatMap((finder) => {
      const at = new Map<string, number>();
      cat.cases.forEach((c, k) => {
        if (c.finder === finder.id) at.set(c.id, k);
      });
      return at.size === 0 ? [] : [{ finder, cases: Int32Array.from(finder.finds, (id) => at.get(id) ?? -1) }];
    });
    tableFinderCache.set(cat, out);
  }
  return out;
}
