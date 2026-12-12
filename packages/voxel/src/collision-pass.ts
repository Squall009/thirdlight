/**
 * Prop cells that do not collide: a stamped object whose model component
 * says its cells do not collide (it brings its own collider) is still
 * stamped for light, the walk graph, the far colour and cover, but the
 * collision derive leaves its whole prop cells out, so a body walks its
 * collider (a deck at its own height) instead of the cells' 0.5 m steps.
 *
 * The cells carry no mark of whose they are (the overlay and an export's
 * flattened regions hold plain prop values), so the run time names the
 * objects by where they stand: one turned box a passing object (its model's
 * bounds at its world transform), grown by half a cell along each of its
 * axes so every cell its stamp can touch is inside it. A whole prop cell
 * whose middle lies in such a box gives no collision box; every other cell,
 * and every other consumer, reads it as before. Run-time state only: the
 * boxes are made from the scene's records each time a world opens.
 */
import type { Neighbourhood } from './assembly';
import { FORM_NONE, FORM_PROP_WHOLE } from './case-forms';
import { valueRole } from './record';
import { isCoverRole, isFarBodyRole } from './role-traits';
import type { CellBox } from './stroke';

/** Floats a passing box takes: the rows that map a lattice cell's middle into the box's unit cube (9), its shift (3), then its cell bounds (min x y z, max x y z). */
export const PASS_BOX_FLOATS = 18;

/**
 * A passing box in a lattice of `cellM`-metre cells: its middle (metres in
 * the lattice's frame), its turn there (a unit quaternion x, y, z, w) and its
 * half extents along its own axes (metres).
 */
export function collisionPassBox(centre: readonly [number, number, number], rotation: readonly [number, number, number, number], half: readonly [number, number, number], cellM: number): Float32Array {
  const [x, y, z, w] = rotation;
  // The box's axes in the lattice's frame (the rotation matrix's columns).
  const axes = [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
  const c = centre.map((v) => v / cellM);
  const out = new Float32Array(PASS_BOX_FLOATS);
  for (let a = 0; a < 3; a++) {
    const ax = axes[a]!;
    // A cell meets the box where its middle is within the box grown by the cell's half extent along that axis.
    const h = Math.abs(half[a]!) / cellM + 0.5 * (Math.abs(ax[0]!) + Math.abs(ax[1]!) + Math.abs(ax[2]!));
    for (let k = 0; k < 3; k++) out[a * 3 + k] = ax[k]! / h;
    out[9 + a] = -(ax[0]! * c[0]! + ax[1]! * c[1]! + ax[2]! * c[2]!) / h;
    for (let k = 0; k < 3; k++) {
      const reach = Math.abs(ax[k]!) * h;
      out[12 + k] = (a === 0 ? c[k]! : out[12 + k]!) - reach;
      out[15 + k] = (a === 0 ? c[k]! : out[15 + k]!) + reach;
    }
  }
  return out;
}

/** Whether the middle of lattice cell (x, y, z) lies in passing box `b` of `boxes`. */
function inPassBox(boxes: Float32Array, b: number, x: number, y: number, z: number): boolean {
  const o = b * PASS_BOX_FLOATS;
  const px = x + 0.5;
  const py = y + 0.5;
  const pz = z + 0.5;
  if (px < boxes[o + 12]! || px > boxes[o + 15]! || py < boxes[o + 13]! || py > boxes[o + 16]! || pz < boxes[o + 14]! || pz > boxes[o + 17]!) return false;
  for (let a = 0; a < 3; a++) {
    const u = boxes[o + a * 3]! * px + boxes[o + a * 3 + 1]! * py + boxes[o + a * 3 + 2]! * pz + boxes[o + 9 + a]!;
    if (u < -1 || u > 1) return false;
  }
  return true;
}

/** Whether a passing box's cell bounds meet a cell box (inclusive cells). */
function boxMeets(boxes: Float32Array, b: number, box: CellBox): boolean {
  const o = b * PASS_BOX_FLOATS;
  return boxes[o + 15]! >= box.minX && boxes[o + 12]! <= box.maxX + 1 && boxes[o + 16]! >= box.minY && boxes[o + 13]! <= box.maxY + 1 && boxes[o + 17]! >= box.minZ && boxes[o + 14]! <= box.maxZ + 1;
}

/** The cells a passing box can reach (inclusive), for what must be derived again when it comes or goes. */
export function passBoxCells(box: Float32Array): CellBox {
  return { minX: Math.floor(box[12]!), minY: Math.floor(box[13]!), minZ: Math.floor(box[14]!), maxX: Math.ceil(box[15]!) - 1, maxY: Math.ceil(box[16]!) - 1, maxZ: Math.ceil(box[17]!) - 1 };
}

/**
 * The forms collision reads for a derive unit whose first cell is `origin`
 * (lattice cells): `forms` itself where no passing box reaches its cells,
 * else a copy in which each whole prop cell inside a box has no form.
 */
export function collisionForms(n: Neighbourhood, forms: Uint8Array, origin: readonly [number, number, number], boxes: Float32Array | undefined): Uint8Array {
  if (boxes === undefined || boxes.length === 0) return forms;
  const e = n.edge;
  const unit: CellBox = { minX: origin[0], minY: origin[1], minZ: origin[2], maxX: origin[0] + e - 1, maxY: origin[1] + e - 1, maxZ: origin[2] + e - 1 };
  const count = boxes.length / PASS_BOX_FLOATS;
  const near: number[] = [];
  for (let b = 0; b < count; b++) if (boxMeets(boxes, b, unit)) near.push(b);
  if (near.length === 0) return forms;
  const p = n.pad;
  const s = n.side;
  let out: Uint8Array | null = null;
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
    const i = ((x + p) * s + (z + p)) * s + (y + p);
    // An object's cells only (drawn far by its model): a barrier inside the box still blocks.
    const role = valueRole(n.values[i]!);
    if (forms[i] !== FORM_PROP_WHOLE || !isCoverRole(role) || !isFarBodyRole(role)) continue;
    if (!near.some((b) => inPassBox(boxes, b, origin[0] + x, origin[1] + y, origin[2] + z))) continue;
    out ??= forms.slice();
    out[i] = FORM_NONE;
  }
  return out ?? forms;
}

/**
 * A world's passing boxes by the object they stand for, as the streamer
 * holds them: what a chunk's derive is handed ({@link near}) and the cells
 * a change reaches ({@link set}).
 */
export class CollisionPasses {
  private readonly byId = new Map<string, Float32Array>();
  private all: Float32Array | null = null;

  /** How many objects' boxes are held. */
  get size(): number {
    return this.byId.size;
  }

  /** Sets (null: removes) an object's box; the cells the old and the new box reach (empty: nothing changed). */
  set(id: string, box: Float32Array | null): CellBox[] {
    const had = this.byId.get(id);
    if (box === null ? had === undefined : had !== undefined && had.length === box.length && had.every((v, i) => v === box[i])) return [];
    if (box === null) this.byId.delete(id);
    else this.byId.set(id, box);
    this.all = null;
    return [had, box].flatMap((b) => (b == null ? [] : [passBoxCells(b)]));
  }

  /** The boxes that reach a cell box (inclusive cells), packed; undefined when none does. */
  near(box: CellBox): Float32Array | undefined {
    if (this.byId.size === 0) return undefined;
    if (this.all === null) {
      this.all = new Float32Array(this.byId.size * PASS_BOX_FLOATS);
      let k = 0;
      for (const b of this.byId.values()) this.all.set(b, (k++) * PASS_BOX_FLOATS);
    }
    const all = this.all;
    const picked: number[] = [];
    for (let b = 0; b < all.length / PASS_BOX_FLOATS; b++) if (boxMeets(all, b, box)) picked.push(b);
    if (picked.length === 0) return undefined;
    const out = new Float32Array(picked.length * PASS_BOX_FLOATS);
    picked.forEach((b, k) => out.set(all.subarray(b * PASS_BOX_FLOATS, (b + 1) * PASS_BOX_FLOATS), k * PASS_BOX_FLOATS));
    return out;
  }
}
