/**
 * Relief patches: every face a level-0 derive unit's bodies draw
 * (base-surface.ts), one record a cell face, for the GPU to split and move
 * inward by its material's heights. The bodies' own surface merges faces and
 * stays what collides, casts and is drawn far off; the patches cover exactly
 * the same faces, so a draw may take either.
 *
 * **What a record says.** Where the face is, the way it looks, and what its
 * four edges and four corners may do, so that two faces meeting at an edge
 * move its points alike without seeing each other:
 *
 * - an edge is **flat** where the surface goes on in one plane, a **crease**
 *   where two bodies' faces meet at a right angle (a building's corner, the
 *   line a floor meets a wall along): its points move by both faces' normals
 *   at once, so the corner is carved as one; the record names the other
 *   face's side;
 * - an edge **stays** where the bodies end at something that does not move
 *   with them: terrain, a liquid, a roof's planes or the slab closing down
 *   under them, a beam or a hole's debris, a cell a break cuts, two bodies
 *   touching only along the edge. One that carries a kit piece stays too, and
 *   is told apart: its piece reaches over the faces beside it;
 * - a corner is **free** where the surface runs straight through it (one
 *   plane, or one crease). Where surfaces looking along all three axes meet,
 *   each along one way only (a wall's top at a building's corner, a step's
 *   end), it is **carved**: it moves by all three at once; the record says
 *   which way those look that the face does not see. Else it stays: what a
 *   crease ends in, bodies touching at a corner, one with a kit piece,
 *   anything beside what does not move.
 *
 * All of it is read from the cells round the edge or corner alone (one cell
 * round the unit, the consumers' reach), so every face at it, in this unit or
 * the next, says the same.
 *
 * A face against something that does not move with it (a cell partly filled
 * with terrain, a roof's cell, a beam's end) is **still**: it is drawn as it
 * is.
 */
import { ASSEMBLY_CLASS, CLASS_MASK, type Neighbourhood } from './assembly';
import { groundCovers, type CrackOf } from './base-surface';
import { tableFinders } from './case-finders';
import { FORM_BASE, FORM_SHAPE, formBaseOf, formShapeOf } from './case-forms';
import { SURFACE_ISO } from './derived-mesh';
import { blockNeighbour, DRESSING_FLUSH_SHIFT, edgeCaseOf, slotDressing } from './edge-cases';
import type { CaseCatalogueDef } from './kit-cases';
import { brokenCell, NO_PIECE, tablePiece, type PieceTable } from './piece-table';
import { isConstructionRole, MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT } from './record';
import { ROOF_WORD } from './roof-words';

/** Words (u32) a patch takes. */
export const RELIEF_PATCH_WORDS = 2;

/** What an edge's points may do: move with their one plane, with it and a neighbour looking along + or − of the axis across the edge, or stay (bare, or under a kit piece). */
export const RELIEF_EDGE = Object.freeze({ flat: 0, creaseUp: 1, creaseDown: 2, stays: 3, piece: 4 });

/**
 * What a corner does: nothing of its own, stay, or move with the three ways the surface looks there: then `carved`,
 * + 1 where it looks toward + along the face's first in-plane axis, + 2 where it does along the second.
 */
export const RELIEF_CORNER = Object.freeze({ free: 0, stays: 1, carved: 2 });

/**
 * A patch's first word: its cell (x, y, z), the direction its face looks (axis · 2, + 1 toward +), whether it is
 * still, whether it shows its own cell's material alone. The second: its edges ({@link RELIEF_EDGE}) at the low and the
 * high end of its first in-plane axis, then of its second; its corners ({@link RELIEF_CORNER}) at the low ends of both,
 * the first axis's high end, the second's, both; its crack overlay's strength.
 *
 * The in-plane axes of a face on axis a are a + 1 and a + 2 (mod 3) looking toward +, the other way round toward −:
 * the first × the second looks out.
 */
export const RELIEF_PATCH_BITS = Object.freeze({ cell: 5, direction: 15, still: 18, owned: 19, edge: 3, corners: 12, corner: 3, crack: 24 });

/** Kinds of a cell: a body the base surface draws, which hides the face of a body beside it; ground, which may; what a body meets there does not move with it. */
const BODY = 1;
const GROUND = 2;
const STAYS = 4;

const AXIS = [0, 0, 1, 1, 2, 2] as const;
const SIGN = [-1, 1, -1, 1, -1, 1] as const;

/**
 * By the pattern of bodies round a lattice corner (bit o: the cell at octant o; octant bit 0 +x, bit 1 +y, bit 2 +z):
 * 0 it stays; {@link FLAT_CORNER} one plane runs through it; below that, 1 + the axis one crease runs through it along;
 * from {@link CARVED_CORNER} on it is one of three ways, + 1, 2 and 4 where the surface looks toward + along x, y, z.
 */
const FLAT_CORNER = 4;
const CARVED_CORNER = 5;
const CORNER_RUN: Uint8Array = Uint8Array.from({ length: 256 }, (_, p) => {
  let run = 0;
  for (let k = 0; k < 3; k++) {
    const across: number[] = [];
    let same = true;
    for (let o = 0; o < 8; o++) {
      if ((o >> k) & 1) continue;
      const here = (p >> o) & 1;
      if (here !== ((p >> (o | (1 << k))) & 1)) same = false;
      if (here === 1) across.push(o);
    }
    if (!same) continue;
    if (across.length === 1 || across.length === 3) run = 1 + k;
    // Two side by side differ in one axis; two that touch along the edge alone, in both.
    else if (across.length === 2 && [1, 2, 4].includes(across[0]! ^ across[1]!)) return FLAT_CORNER;
  }
  if (run !== 0) return run;
  // The surface looks one way along an axis where no body has an open cell on one side of it and another on the other.
  let looks = 0;
  for (let k = 0; k < 3; k++) {
    let ways = 0;
    for (let o = 0; o < 8; o++) {
      if ((o >> k) & 1) continue;
      const [below, above] = [(p >> o) & 1, (p >> (o | (1 << k))) & 1];
      if (below !== above) ways |= below === 1 ? 2 : 1;
    }
    if (ways !== 1 && ways !== 2) return 0;
    looks |= (ways >> 1) << k;
  }
  return CARVED_CORNER + looks;
});

/** What a lattice corner was found to do (0: not looked at yet); from {@link CORNER_CARVED} on, + which ways it looks (as {@link CORNER_RUN}). */
const CORNER_FREE = 1;
const CORNER_STAYS = 2;
const CORNER_CARVED = 3;

/** Per-thread working arrays, grown to the largest unit seen: the cells' kinds (one round the unit), and what was found of each lattice corner and edge. */
let kinds = new Uint8Array(0);
let corners = new Uint8Array(0);
let pieces = new Uint8Array(0);
let out = new Uint32Array(RELIEF_PATCH_WORDS * 1024);

/** A level-0 unit's (or a joined chunk's) bodies as patches: {@link RELIEF_PATCH_WORDS} words each, and how many of its base surface's indices draw the same faces. */
export interface ReliefPart {
  readonly patches: Uint32Array;
  readonly bodyIndices: number;
}

/** Where the unit's kit pieces come from (null: none is drawn). */
export interface ReliefPieces {
  readonly table: PieceTable;
  readonly catalogue: CaseCatalogueDef;
}

/** Fills {@link kinds} (cells −1 … edge a side, x then z then y); false when the unit holds no body. */
function findKinds(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array, roofs: Uint32Array): boolean {
  const { edge: e, pad: p, side: s, shapes } = n;
  const m = e + 2;
  if (kinds.length < m * m * m) kinds = new Uint8Array(m * m * m);
  let any = false;
  let k = 0;
  for (let x = 0; x < m; x++) for (let z = 0; z < m; z++) {
    let i = ((x + p - 1) * s + (z + p - 1)) * s + (p - 1);
    for (let y = 0; y < m; y++, i++, k++) {
      if (roofs[i] !== 0) {
        kinds[k] = STAYS;
        continue;
      }
      let kind = (roofs[i + 1]! & ROOF_WORD.gap) !== 0 ? STAYS : 0;
      const form = forms[i]!;
      const base = formBaseOf(form);
      if (base === FORM_BASE.keep && formShapeOf(form) === FORM_SHAPE.box) {
        kind |= BODY;
        any = true;
      } else if (base === FORM_BASE.suppress) kind |= STAYS;
      const c = classes[i]! & CLASS_MASK;
      if (c === ASSEMBLY_CLASS.ground) {
        if (shapes[i]! > 0) kind |= STAYS;
        if (shapes[i]! >= SURFACE_ISO) kind |= GROUND;
      } else if (c === ASSEMBLY_CLASS.liquid) kind |= STAYS;
      kinds[k] = kind;
    }
  }
  return any;
}

/**
 * The relief patches of a unit from its neighbourhood, resolved classes, forms and roof words, {@link
 * RELIEF_PATCH_WORDS} words each, cell by cell. `crackOf` as the base surface's.
 */
export function reliefPatches(n: Neighbourhood, classes: Uint8Array, forms: Uint8Array, roofs: Uint32Array, crackOf: CrackOf | null, kits: ReliefPieces | null): Uint32Array {
  if (n.edge > 1 << RELIEF_PATCH_BITS.cell) throw new RangeError(`relief patches: a unit of ${n.edge} cells`);
  if (!findKinds(n, classes, forms, roofs)) return new Uint32Array(0);
  const { edge: e, pad: p, side: s, values } = n;
  const m = e + 2;
  const g = e + 1;
  /** Steps of {@link kinds} and of the neighbourhood along x, y, z. */
  const step = [m * m, 1, m];
  const pad = [s * s, 1, s];
  if (corners.length < g * g * g) {
    corners = new Uint8Array(g * g * g);
    pieces = new Uint8Array(m * m * m * 3);
  }
  corners.fill(0, 0, g * g * g);
  if (kits !== null) pieces.fill(0, 0, m * m * m * 3);
  const edgeCases = kits === null ? null : (tableFinders(kits.catalogue).find((f) => f.finder.id === 'edges')?.cases ?? null);

  /**
   * Whether a kit piece is drawn on the lattice edge along axis `along` that the four cells `k0`, `k0 + across`,
   * `k0 + up` and both share ({@link kinds} indices, `k0` the lowest), a crease: `i0` is k0 in the neighbourhood.
   */
  const pieceOn = (along: number, k0: number, i0: number): boolean => {
    if (kits === null || edgeCases === null) return false;
    const at = k0 * 3 + along;
    if (pieces[at] !== 0) return pieces[at] === 1;
    const a = along === 0 ? 1 : 0;
    const b = along === 2 ? 1 : 2;
    let bodies = 0;
    let broken = false;
    for (let o = 0; o < 4; o++) {
      if ((kinds[k0 + (o & 1) * step[a]! + (o >> 1) * step[b]!]! & BODY) === 0) continue;
      bodies |= 1 << o;
      broken ||= brokenCell(kits.table, values[i0 + (o & 1) * pad[a]! + (o >> 1) * pad[b]!]!);
    }
    let found = false;
    const single = [1, 2, 4, 8].indexOf(bodies);
    const open = [14, 13, 11, 7].indexOf(bodies);
    // The trim round a broken cell is broken off.
    if (!broken && (single >= 0 || open >= 0)) {
      const inner = open >= 0;
      // The piece stands on the one body, or on the one across from the one open cell; its slot is the other way.
      const o = inner ? open ^ 3 : single;
      const cell = i0 + (o & 1) * pad[a]! + (o >> 1) * pad[b]!;
      const slot = along * 4 + (o ^ 3);
      if (isConstructionRole((values[cell]! >>> ROLE_SHIFT) & ROLE_MASK)) {
        const dressing = slotDressing(n, cell, slot, inner, kits.table.materialKit);
        const caseIndex = edgeCases[edgeCaseOf(slot, inner)]!;
        if (dressing >= 0 && caseIndex >= 0) {
          const material = values[blockNeighbour(n, cell, dressing & ((1 << DRESSING_FLUSH_SHIFT) - 1))]! & MATERIAL_ID_MAX;
          found = tablePiece(kits.table, material, caseIndex) !== NO_PIECE;
        }
      }
    }
    pieces[at] = found ? 1 : 2;
    return found;
  };

  /** What the lattice corner (0 … edge a side) does. */
  const cornerAt = (x: number, y: number, z: number): number => {
    const at = (x * g + z) * g + y;
    if (corners[at] !== 0) return corners[at]!;
    // The lowest of its eight cells.
    const k0 = x * step[0]! + y + z * step[2]!;
    const i0 = ((x + p - 1) * s + (z + p - 1)) * s + (y + p - 1);
    let pattern = 0;
    let stays = false;
    for (let o = 0; o < 8; o++) {
      const kind = kinds[k0 + (o & 1) * step[0]! + ((o >> 1) & 1) + (o >> 2) * step[2]!]!;
      if ((kind & STAYS) !== 0) stays = true;
      if ((kind & BODY) !== 0) pattern |= 1 << o;
    }
    const run = CORNER_RUN[pattern]!;
    /** Whether the crease along `along` carries a piece below the corner, and above it (no crease: none does). */
    const below = (along: number): boolean => pieceOn(along, k0, i0);
    const above = (along: number): boolean => pieceOn(along, k0 + step[along]!, i0 + pad[along]!);
    if (run === 0) stays = true;
    else if (!stays && run >= CARVED_CORNER) stays = below(0) || above(0) || below(1) || above(1) || below(2) || above(2);
    // A crease goes on through it only where both halves are bare, or both carry a piece.
    else if (!stays && run !== FLAT_CORNER) stays = below(run - 1) !== above(run - 1);
    return (corners[at] = stays ? CORNER_STAYS : run >= CARVED_CORNER ? CORNER_CARVED + run - CARVED_CORNER : CORNER_FREE);
  };

  /** Whether a roof's plane cell lies where the face's shader could read it (its own layer and the one in front, 3 × 3 across). */
  const besideRoof = (i: number, axis: number, sign: number): boolean => {
    const su = pad[(axis + 1) % 3]!;
    const sv = pad[(axis + 2) % 3]!;
    for (let t = 0; t < 2; t++) for (let du = -1; du <= 1; du++) for (let dv = -1; dv <= 1; dv++) if (roofs[i + t * sign * pad[axis]! + du * su + dv * sv] !== 0) return true;
    return false;
  };

  let count = 0;
  const at = [0, 0, 0];
  for (let x = 0; x < e; x++) for (let y = 0; y < e; y++) for (let z = 0; z < e; z++) {
    const k = (x + 1) * step[0]! + (y + 1) + (z + 1) * step[2]!;
    if ((kinds[k]! & BODY) === 0) continue;
    const i = ((x + p) * s + (z + p)) * s + (y + p);
    let crack = -1;
    for (let d = 0; d < 6; d++) {
      const axis = AXIS[d]!;
      const sign = SIGN[d]!;
      const front = k + sign * step[axis]!;
      if ((kinds[front]! & BODY) !== 0 || ((kinds[front]! & GROUND) !== 0 && groundCovers(n, i + sign * pad[axis]!, d))) continue;
      if (crack < 0) crack = crackOf === null ? 0 : crackOf(values[i]!);
      const u = (axis + (sign > 0 ? 1 : 2)) % 3;
      const v = (axis + (sign > 0 ? 2 : 1)) % 3;
      const still = ((kinds[front]! | kinds[k]!) & STAYS) !== 0;
      let word = crack << RELIEF_PATCH_BITS.crack;
      for (let side = 0; side < 4; side++) {
        const across = side < 2 ? u : v;
        const way = side & 1 ? 1 : -1;
        const beside = kinds[k + way * step[across]!]!;
        const over = kinds[front + way * step[across]!]!;
        let code: number;
        if (still || ((beside | over) & STAYS) !== 0 || ((beside & BODY) === 0 && (over & BODY) !== 0)) code = RELIEF_EDGE.stays;
        else if ((beside & BODY) !== 0 && (over & BODY) === 0) code = RELIEF_EDGE.flat;
        else {
          // The four cells' lowest: this one, less a step across toward the low side, less one toward a front below it.
          const back = (way < 0 ? step[across]! : 0) + (sign < 0 ? step[axis]! : 0);
          const backI = (way < 0 ? pad[across]! : 0) + (sign < 0 ? pad[axis]! : 0);
          const looks = (beside & BODY) === 0 ? way : -way;
          code = pieceOn(3 - axis - across, k - back, i - backI) ? RELIEF_EDGE.piece : looks > 0 ? RELIEF_EDGE.creaseUp : RELIEF_EDGE.creaseDown;
        }
        word |= code << (side * RELIEF_PATCH_BITS.edge);
      }
      at[0] = x;
      at[1] = y;
      at[2] = z;
      if (sign > 0) at[axis]!++;
      const [cx, cy, cz] = [at[0]!, at[1]!, at[2]!];
      for (let c = 0; c < 4; c++) {
        at[0] = cx;
        at[1] = cy;
        at[2] = cz;
        at[u]! += c & 1;
        at[v]! += c >> 1;
        const found = cornerAt(at[0]!, at[1]!, at[2]!);
        const looks = found - CORNER_CARVED;
        const code = found === CORNER_FREE ? RELIEF_CORNER.free : found === CORNER_STAYS ? RELIEF_CORNER.stays : RELIEF_CORNER.carved + ((looks >> u) & 1) + 2 * ((looks >> v) & 1);
        word |= code << (RELIEF_PATCH_BITS.corners + c * RELIEF_PATCH_BITS.corner);
      }
      if ((count + 1) * RELIEF_PATCH_WORDS > out.length) {
        const more = new Uint32Array(out.length * 2);
        more.set(out);
        out = more;
      }
      const w = count * RELIEF_PATCH_WORDS;
      out[w] = x | (y << RELIEF_PATCH_BITS.cell) | (z << (2 * RELIEF_PATCH_BITS.cell)) | (d << RELIEF_PATCH_BITS.direction) | (still ? 1 << RELIEF_PATCH_BITS.still : 0) | (besideRoof(i, axis, sign) ? 1 << RELIEF_PATCH_BITS.owned : 0);
      out[w + 1] = word;
      count++;
    }
  }
  return out.slice(0, count * RELIEF_PATCH_WORDS);
}

/** The sections' patches joined in section order, each moved to its corner in the chunk (`originOf`, cells; null: a section without any). */
export function joinReliefPatches(parts: ReadonlyArray<Uint32Array | null>, originOf: (id: number) => readonly [number, number, number]): Uint32Array {
  const joined = new Uint32Array(parts.reduce((n, p) => n + (p?.length ?? 0), 0));
  let at = 0;
  parts.forEach((p, id) => {
    if (p === null || p.length === 0) return;
    joined.set(p, at);
    const [x, y, z] = originOf(id);
    const move = x | (y << RELIEF_PATCH_BITS.cell) | (z << (2 * RELIEF_PATCH_BITS.cell));
    if (move !== 0) for (let w = at; w < at + p.length; w += RELIEF_PATCH_WORDS) joined[w]! += move;
    at += p.length;
  });
  return joined;
}
