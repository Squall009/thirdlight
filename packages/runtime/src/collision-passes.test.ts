/**
 * A turned deck whose cells do not collide, through the runtime's path: its model's bounds at a 30° turn
 * (`modelBoundsBox`), put into a lattice's cells (`latticePassBox`: the world grid's, and a structure grid's yawed
 * and moved frame) and read by the collision derive's forms (`collisionForms`) over a unit of whole prop cells.
 * The cells that give no collision box must be exactly those whose cube meets the deck's turned bounds, judged
 * here in world metres from each cell's eight corners (the cell taken back through the grid's frame) projected
 * on the deck's own axes: a cell the stamp can write is always among them, and a cell clear of the deck never is.
 */
import { FORM_NONE, FORM_PROP_WHOLE, GridFrame, recordValue, VOXEL_ROLE, VOXEL_SIZE_M, collisionForms, type Neighbourhood } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { latticePassBox } from './collision-passes';
import { modelBoundsBox } from './prop-light-shape';

const EDGE = 16;
const PAD = 1;
const SIDE = EDGE + 2 * PAD;
/** The deck model's bounds (metres, its own frame): 4 m by 2.5 m, 0.6 m high. */
const BOUNDS = { min: [0, 0, -1.25] as const, max: [4, 0.6, 1.25] as const };
const TURN = Math.PI / 6;

type V3 = [number, number, number];

/** `v` turned by the unit quaternion (x, y, z, w). */
function turn(q: readonly number[], v: V3): V3 {
  const [x, y, z, w] = q as [number, number, number, number];
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0]! + (y * t[2]! - z * t[1]!), v[1] + w * t[1]! + (z * t[0]! - x * t[2]!), v[2] + w * t[2]! + (x * t[1]! - y * t[0]!)];
}

/** A unit of whole prop cells from lattice cell `origin`, every cell a stone prop. */
function propUnit(): { n: Neighbourhood; forms: Uint8Array } {
  const values = new Uint32Array(SIDE ** 3).fill(recordValue(1, VOXEL_ROLE.prop, 15, 0));
  return { n: { edge: EDGE, pad: PAD, side: SIDE, level: 0, values, shapes: new Uint8Array(SIDE ** 3).fill(255) }, forms: new Uint8Array(SIDE ** 3).fill(FORM_PROP_WHOLE) };
}

/**
 * Lattice cells of the unit at `origin` sorted by what the deck does to them: `meets` (the cell's cube meets the
 * deck's box, by its corners in world metres on the deck's axes), `clear` (it does not) and `edge` (within float
 * rounding of the box's face: left out of both).
 */
function judge(origin: V3, toWorld: (x: number, y: number, z: number) => V3, deck: { readonly centre: readonly number[]; readonly rotation: readonly number[]; readonly half: readonly number[] }): { meets: Set<string>; clear: Set<string>; edge: number } {
  const axes = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map((a) => turn(deck.rotation, a));
  const out = { meets: new Set<string>(), clear: new Set<string>(), edge: 0 };
  for (let x = 0; x < EDGE; x++) for (let y = 0; y < EDGE; y++) for (let z = 0; z < EDGE; z++) {
    const c = [origin[0] + x, origin[1] + y, origin[2] + z];
    let gap = -Infinity;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < 8; k++) {
        const w = toWorld((c[0]! + (k & 1)) * VOXEL_SIZE_M, (c[1]! + ((k >> 1) & 1)) * VOXEL_SIZE_M, (c[2]! + ((k >> 2) & 1)) * VOXEL_SIZE_M);
        const d = axes[a]!.reduce((s, v, i) => s + v * (w[i]! - deck.centre[i]!), 0);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
      // How far the cell's span stays off the box's along this axis (negative: they overlap).
      gap = Math.max(gap, lo - deck.half[a]!, -deck.half[a]! - hi);
    }
    if (Math.abs(gap) < 1e-4) out.edge++;
    else (gap < 0 ? out.meets : out.clear).add(`${x},${y},${z}`);
  }
  return out;
}

/** The unit's cells that give no collision box once the deck's lattice box is handed to the derive. */
function passed(origin: V3, box: Float32Array): Set<string> {
  const { n, forms } = propUnit();
  const out = collisionForms(n, forms, origin, box);
  const cells = new Set<string>();
  for (let x = 0; x < EDGE; x++) for (let y = 0; y < EDGE; y++) for (let z = 0; z < EDGE; z++) {
    const i = ((x + PAD) * SIDE + (z + PAD)) * SIDE + (y + PAD);
    if (out[i] === FORM_NONE) cells.add(`${x},${y},${z}`);
    else expect(out[i]).toBe(FORM_PROP_WHOLE);
  }
  return cells;
}

/** The deck stood at `position` turned 30° about +y (scaled by `scale`), as the runtime makes its box. */
function deckAt(position: V3, scale: V3 = [1, 1, 1]) {
  const rotation = [0, Math.sin(TURN / 2), 0, Math.cos(TURN / 2)] as const;
  const box = modelBoundsBox({ model: { asset: { assetId: 'deck' } } }, { position, rotation, scale }, { deck: BOUNDS });
  expect(box).not.toBeNull();
  return box!;
}

function expectExact(origin: V3, box: Float32Array, j: ReturnType<typeof judge>): void {
  const got = passed(origin, box);
  for (const c of j.meets) expect(got.has(c), `cell ${c} meets the deck but collides`).toBe(true);
  for (const c of j.clear) expect(got.has(c), `cell ${c} is clear of the deck but passes`).toBe(false);
  // The deck is large against a cell: dozens pass, dozens beside it still collide, and rounding decides almost none.
  expect(j.meets.size).toBeGreaterThan(80);
  expect(j.clear.size).toBeGreaterThan(j.meets.size);
  expect(j.edge).toBeLessThan(j.meets.size / 20);
}

describe('a turned deck whose cells do not collide', () => {
  it('in the world grid: exactly the cells whose cube meets its 30° bounds give no collision box', () => {
    const origin: V3 = [-4, -2, -14];
    const deck = deckAt([0.3, 0.1, -1.7]);
    expectExact(origin, latticePassBox(deck, null), judge(origin, (x, y, z) => [x, y, z], deck));
  });

  it('in a structure grid yawed 20° and moved: the cells of that grid meeting the deck, and none of the world grid\'s', () => {
    const frame = new GridFrame({ gridId: 3, position: [5.2, 1.5, -3.1], yawRad: (20 * Math.PI) / 180 });
    const deck = deckAt([6.1, 1.7, -2.4], [1.25, 1, 0.8]);
    // The deck's middle in the grid's cells, so the unit holds the whole deck.
    const mid = frame.toGrid(...deck.centre).map((v) => Math.floor(v / VOXEL_SIZE_M) - EDGE / 2) as V3;
    const box = latticePassBox(deck, frame);
    const j = judge(mid, (x, y, z) => frame.toWorld(x, y, z), deck);
    expectExact(mid, box, j);
    // The grid's turn and shift matter: the same deck read as if the grid were the world's passes other cells.
    const unturned = passed(mid, latticePassBox(deck, null));
    expect([...j.meets].filter((c) => unturned.has(c)).length).toBeLessThan(j.meets.size / 2);
  });
});
