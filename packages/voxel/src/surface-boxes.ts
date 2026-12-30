/**
 * Where in a chunk the surfaces of its materials lie: of every material and eighth of the chunk, the box of its cells
 * that lie beside an open one. How near a material is seen goes by it (the page's texture pool): the chunk alone says
 * 16 m of all it holds, and an eighth of it 8, where most of what a street's eighth holds is a wall or a pavement.
 *
 * A cell with an open one across a face, an edge or a corner has a surface or lends its material to one beside it; what
 * lies deeper is never seen, so a material that only lies there has no box. The cells of the grid's border count as the
 * chunk's own beside them: a ground that ends where the next chunk begins is drawn by that one.
 */
import { OPEN_ROW_WORDS, SHADER_BORDER_CELLS, shaderGridSide } from './derived-shader';
import { MATERIAL_BITS } from './record';

/** What a box takes: its material's place in the chunk's list (two bytes, the low one first), then its first cell along x, y and z and the one past its last. */
export const SURFACE_BOX_BYTES = 8;

const EIGHTHS = 8;
const AXES = 3;
const MATERIAL = (1 << MATERIAL_BITS) - 1;

/** Each material's place in the list asked about; put back after each use. */
const placeOf = new Int16Array(MATERIAL + 1).fill(-1);
/** The cells with an open one at, above or below them, as {@link openRows} gives the open ones. */
let beside = new Uint32Array(0);
/** How far each material's box in each eighth reaches: from the chunk's far sides down to its first cells, then from the near ones up to its last (0: there is none). */
let reach = new Uint8Array(0);

/**
 * The boxes of a chunk of `edge` cells whose shader grid's entries are `cells` (with its border, grid order) and whose
 * open cells are `open` (`openRows`), of its `materials` (`shaderMaterials`).
 */
export function surfaceBoxes(cells: Uint16Array, open: Uint32Array, edge: number, materials: Uint16Array): Uint8Array {
  const side = shaderGridSide(edge);
  besideOpen(open, side);
  const size = materials.length * EIGHTHS * AXES * 2;
  if (reach.length < size) reach = new Uint8Array(size);
  reach.fill(0, 0, size);
  materials.forEach((m, i) => (placeOf[m] = i));
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) {
    const row = x * side + z;
    for (let word = 0; word < OPEN_ROW_WORDS; word++) {
      // Beside an open cell, and none itself.
      let near = 0;
      for (let a = Math.max(x - 1, 0); a <= x + 1 && a < side; a++) for (let b = Math.max(z - 1, 0); b <= z + 1 && b < side; b++) near |= beside[(a * side + b) * OPEN_ROW_WORDS + word]!;
      near &= ~open[row * OPEN_ROW_WORDS + word]!;
      while (near !== 0) {
        const y = word * 32 + 31 - Math.clz32(near & -near);
        near &= near - 1;
        if (y >= side) break;
        const place = placeOf[cells[row * side + y]! & MATERIAL]!;
        if (place >= 0) stretch(place * EIGHTHS, inside(x, edge), inside(y, edge), inside(z, edge), edge);
      }
    }
  }
  for (const m of materials) placeOf[m] = -1;
  return boxesOf(size, edge);
}

/** The chunk's own cell a cell of its grid is, or lies beside. */
function inside(at: number, edge: number): number {
  return Math.min(Math.max(at - SHADER_BORDER_CELLS, 0), edge - 1);
}

/** Has the box in the cell's eighth (a material's are eight from `boxes` on) hold the cell. */
function stretch(boxes: number, x: number, y: number, z: number, edge: number): void {
  const half = edge / 2;
  const at = (boxes + (x < half ? 0 : 4) + (y < half ? 0 : 2) + (z < half ? 0 : 1)) * AXES * 2;
  reach[at] = Math.max(reach[at]!, edge - x);
  reach[at + 1] = Math.max(reach[at + 1]!, edge - y);
  reach[at + 2] = Math.max(reach[at + 2]!, edge - z);
  reach[at + 3] = Math.max(reach[at + 3]!, x + 1);
  reach[at + 4] = Math.max(reach[at + 4]!, y + 1);
  reach[at + 5] = Math.max(reach[at + 5]!, z + 1);
}

/** The boxes {@link reach} holds in its first `size`. */
function boxesOf(size: number, edge: number): Uint8Array {
  let found = 0;
  for (let at = 0; at < size; at += AXES * 2) if (reach[at] !== 0) found++;
  const out = new Uint8Array(found * SURFACE_BOX_BYTES);
  for (let at = 0, k = 0, o = 0; at < size; at += AXES * 2, k++) {
    if (reach[at] === 0) continue;
    const place = Math.floor(k / EIGHTHS);
    out[o++] = place & 0xff;
    out[o++] = place >> 8;
    for (let a = 0; a < AXES; a++) out[o++] = edge - reach[at + a]!;
    for (let a = 0; a < AXES; a++) out[o++] = reach[at + AXES + a]!;
  }
  return out;
}

/** Fills {@link beside}. */
function besideOpen(open: Uint32Array, side: number): void {
  const words = side * side * OPEN_ROW_WORDS;
  if (beside.length < words) beside = new Uint32Array(words);
  for (let w = 0; w < words; w += OPEN_ROW_WORDS) {
    const low = open[w]!;
    const high = open[w + 1]!;
    beside[w] = low | (low << 1) | (low >>> 1) | (high << 31);
    beside[w + 1] = high | (high << 1) | (high >>> 1) | (low >>> 31);
  }
}
