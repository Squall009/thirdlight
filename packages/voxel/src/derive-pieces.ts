/**
 * Which detail pieces a derive places, cell by cell. Walls, floors, stairs,
 * pillars, foundations and flat roofs are plain voxel faces: the base
 * surface draws every flat face, and no piece ever stands on one. A cell
 * owns pieces only where faces meet or where it is broken:
 *
 * - **edges and corners** (edge-cases.ts): one piece a lattice edge or
 *   corner the edge pass gave the cell, by its case and yaw, in the kit of
 *   the cell that dresses it (`slotDressing`: where roles meet, the higher
 *   role's), cut flush at faces toward an opening;
 * - **roof edges** (roof-mesher.ts): the ridge, eave, verge, hip and valley
 *   pieces of a roof plane cell (a verge rising toward its own −x
 *   mirrored, so one verge mesh follows both slopes of a gable);
 * - **damage** (damage-stages.ts): a hole (case-forms.ts `isHoleCell`, a
 *   damaged cell at stage 2 or 3) draws nothing itself; every intact body
 *   face opening toward it carries that stage's damage pieces from its own
 *   kit (the `damage-stage-2` or `-3` slot, as many as its kit's stage
 *   says), each with its scatter index, so the renderer spreads them over
 *   the face. Edges round a hole take no piece; a cracked cell (stage 1)
 *   is an ordinary body with its edges. A cell a break took something of
 *   (case-forms.ts `FORM_CUT`) takes no piece and dresses none.
 *
 * Each pass is a finder (case-finders.ts) keyed to the case table's rows: a
 * row names its finder, and a finder places only the cases whose rows name
 * it, in the finders' order.
 *
 * A piece is drawn only where its dressing cell's material has a kit and the kit
 * fills the case's slot: no kit, or an empty slot, draws nothing (the
 * edge stays a plain voxel edge). Every piece is its own instance (no
 * merged runs); its mesh pick is hashed from its world cell, the project's
 * piece seed and which of the cell's pieces it is, so the edges of one cell
 * vary on their own and an edit elsewhere never moves them.
 */
import type { Neighbourhood } from './assembly';
import { FORM_CUT, FORM_HOLE } from './case-forms';
import { tableFinders, type CaseFinderInputs } from './case-finders';
import { dressingWord, type CellPiece } from './derived-mesh';
import { blockNeighbour, DRESSING_FLUSH_SHIFT, SELF_BLOCK, type EdgeMasks } from './edge-cases';
import type { CaseCatalogueDef } from './kit-cases';
import { NO_PIECE, PIECE_VARIANT_MIRROR, pieceVariant, tablePiece, type PieceTable } from './piece-table';
import { MATERIAL_ID_MAX } from './record';

/**
 * The kit pieces a derive chooses from: the world's piece table (null: no
 * kit, no cell draws a piece) and the
 * derive unit's first cell in world cells of its level (what a variant's
 * hash reads, so a cell keeps its variant whichever chunk, section or job
 * derives it).
 */
export interface DerivePieces {
  readonly table: PieceTable | null;
  readonly origin: readonly [number, number, number];
  /** Passing boxes (collision-pass.ts) that reach the unit: the whole prop cells in them give no collision. */
  readonly pass?: Float32Array;
}

export const NO_PIECES: DerivePieces = Object.freeze({ table: null, origin: [0, 0, 0] as const });

/** What one derive's piece choice reads (built once a derive). */
export interface PieceInputs {
  readonly n: Neighbourhood;
  readonly forms: Uint8Array;
  readonly pieces: DerivePieces;
  readonly level: number;
  /** Roof plane words (roof-mesher.ts): a plane cell takes its roof-edge pieces and no other. */
  readonly roofs: Uint32Array;
  /** The edge pass's pieces of the derive unit's cells. */
  readonly edges: EdgeMasks;
  /** The rule set's catalogue (what the table numbers cases by), if any. */
  readonly catalogue: CaseCatalogueDef | undefined;
}

/**
 * Returns a per-cell callback for `detailInstances` with finders, inputs, and
 * the piece emitter hoisted once per derive unit.
 */
export function cellPiecesRunner(p: PieceInputs): (i: number, x: number, y: number, z: number, cell: CellPiece, emit: () => void) => void {
  const table = p.pieces.table;
  const catalogue = p.catalogue;
  if (table === null || catalogue === undefined) return () => {};
  const finders = tableFinders(catalogue);
  const f: CaseFinderInputs = { n: p.n, forms: p.forms, table, roofs: p.roofs, edges: p.edges };
  const vals = p.n.values;
  const forms = p.forms;
  const ox = p.pieces.origin[0];
  const oy = p.pieces.origin[1];
  const oz = p.pieces.origin[2];
  const lvl = p.level;
  let curI = 0;
  let curX = 0;
  let curY = 0;
  let curZ = 0;
  let curCell!: CellPiece;
  let curEmit!: () => void;
  const put = (caseIndex: number, yaw: number, place: number, flags: number, mirror = false, dressing = SELF_BLOCK, scatter = 0): void => {
    if (caseIndex < 0) return;
    const block = dressing & ((1 << DRESSING_FLUSH_SHIFT) - 1);
    const by = block === SELF_BLOCK ? curI : blockNeighbour(p.n, curI, block);
    // What a break took something of has lost its trim, whichever cell the piece is counted to.
    if (forms[by] === FORM_CUT) return;
    const m = vals[by]! & MATERIAL_ID_MAX;
    const piece = tablePiece(table, m, caseIndex);
    if (piece === NO_PIECE) return;
    curCell.piece = piece;
    curCell.turns = yaw;
    curCell.place = place;
    curCell.flags = flags;
    curCell.variant = pieceVariant(table, m, piece, lvl, ox + curX, oy + curY, oz + curZ, ((caseIndex << 4) | (place << 2) | yaw) + (scatter << 20)) | (mirror ? PIECE_VARIANT_MIRROR : 0);
    curCell.dressing = dressingWord(block, dressing >>> DRESSING_FLUSH_SHIFT, scatter);
    curEmit();
  };
  return (i, x, y, z, cell, emit) => {
    const v = vals[i]!;
    const mat = v & MATERIAL_ID_MAX;
    if (mat === 0 || forms[i] === FORM_HOLE || forms[i] === FORM_CUT) return;
    curI = i;
    curX = x;
    curY = y;
    curZ = z;
    curCell = cell;
    curEmit = emit;
    for (let k = 0; k < finders.length; k++) {
      const entry = finders[k]!;
      if (entry.finder.run(f, i, entry.cases, put)) return;
    }
  };
}

/**
 * Every piece padded cell `i` (local x, y, z) owns, each written into
 * `cell` and listed by `emit` (see the file comment for which and in what
 * order: its edges and corners in slot order, its roof edges, its damage
 * pieces face by face).
 */
export function cellPieces(p: PieceInputs, i: number, x: number, y: number, z: number, cell: CellPiece, emit: () => void): void {
  const table = p.pieces.table;
  if (table === null || p.catalogue === undefined) return;
  const v = p.n.values[i]!;
  const mat = v & MATERIAL_ID_MAX;
  if (mat === 0) return;
  const o = p.pieces.origin;
  // `dressing`: the slotDressing word (the cell whose kit draws it, the faces it is cut at); its own cell's by default.
  const put = (caseIndex: number, yaw: number, place: number, flags: number, mirror = false, dressing = SELF_BLOCK, scatter = 0): void => {
    if (caseIndex < 0) return;
    const block = dressing & ((1 << DRESSING_FLUSH_SHIFT) - 1);
    const by = block === SELF_BLOCK ? i : blockNeighbour(p.n, i, block);
    if (p.forms[by] === FORM_CUT) return;
    const m = p.n.values[by]! & MATERIAL_ID_MAX;
    const piece = tablePiece(table, m, caseIndex);
    if (piece === NO_PIECE) return;
    cell.piece = piece;
    cell.turns = yaw;
    cell.place = place;
    cell.flags = flags;
    cell.variant = pieceVariant(table, m, piece, p.level, o[0] + x, o[1] + y, o[2] + z, ((caseIndex << 4) | (place << 2) | yaw) + (scatter << 20)) | (mirror ? PIECE_VARIANT_MIRROR : 0);
    cell.dressing = dressingWord(block, dressing >>> DRESSING_FLUSH_SHIFT, scatter);
    emit();
  };
  if (p.forms[i] === FORM_HOLE || p.forms[i] === FORM_CUT) return;
  const f: CaseFinderInputs = { n: p.n, forms: p.forms, table, roofs: p.roofs, edges: p.edges };
  for (const { finder, cases } of tableFinders(p.catalogue)) if (finder.run(f, i, cases, put)) return;
}
