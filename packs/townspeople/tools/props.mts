/**
 * What stands about in a town and what people have in their hands: a bench, a
 * street lamp, a front door, a broom and a lamplighter's pole. All but the
 * lamp's glass and the pole's flame are painted from one picture.
 */
import { Model, PAINTED, rings, type Paint, type Row } from '../../../templates/starter-street/tools/mesh.mts';
import { drawn, hash, lit, noise, wood, type Rgb } from '../../../templates/starter-street/tools/paint.mts';
import type { Vec3 } from '../../../templates/starter-motion/tools/math.mts';
import { SEAT } from './clips.mts';

const MADE_BY = 'packs/townspeople/tools/build-townspeople.mts';

// ---- the picture -------------------------------------------------------------------------

const SIDE = 512;
const HALF = SIDE / 2;
/** A part of the picture in its pixels, a little inside its borders. */
const field = (x: number, y: number, wide: number, high: number): Paint => ({ from: [(x + 4) / SIDE, (y + 4) / SIDE], to: [(x + wide - 4) / SIDE, (y + high - 4) / SIDE] });
/** Four boards one over the other, a door of upright ones, iron, and straw. */
const board = (i: number): Paint => field(0, 64 * (i % 4), HALF, 64);
const DOOR = field(HALF, 0, HALF, SIDE);
const IRON = field(0, HALF, 128, 128);
const STRAW = field(128, HALF, 128, 128);

const OAK: Rgb = [156, 112, 72];
const PAINTED_WOOD: Rgb = [92, 118, 104];
const picture = (x: number, y: number): Rgb => {
  if (x < HALF) {
    if (y < HALF) return wood(x, y, OAK, 100 + Math.floor(y / 64));
    if (y >= HALF + 128) return OAK;
    if (x < 128) return lit([52, 58, 60], 0.85 + 0.25 * noise(x / 5, y / 5, 4096) + 0.12 * hash(x, y));
    // Straw, tied together at its upper end.
    const down = (y - HALF) / 128;
    return down < 0.16 ? lit([126, 76, 48], 0.8 + 0.3 * hash(1, y >> 1)) : lit([206, 170, 98], 0.6 + 0.3 * noise(x * 0.8, y / 40, 4096) + 0.25 * hash(x >> 1, 3));
  }
  // The door: six boards behind two rails and a brace of iron, and a ring to pull it by.
  const [u, v] = [(x - HALF) / HALF, y / SIDE];
  if (Math.hypot(u - 0.86, (v - 0.54) * 2.1) < 0.045 && Math.hypot(u - 0.86, (v - 0.54) * 2.1) > 0.02) return [196, 164, 92];
  for (const rail of [0.12, 0.86]) if (Math.abs(v - rail) < 0.022 && u < 0.9) return lit([60, 64, 68], Math.abs(v - rail) > 0.018 ? 0.6 : 0.9 + 0.3 * hash(x >> 1, y));
  const plank = HALF / 6;
  const across = (x - HALF) % plank;
  return lit(wood(y, x, PAINTED_WOOD, 120 + Math.floor((x - HALF) / plank)), across < 2.5 ? 0.45 : 1);
};
export const thingsPicture = (): Promise<Uint8Array> => drawn(SIDE, picture);

// ---- models ------------------------------------------------------------------------------

/** What a stick or a post is: radii at heights over its origin. */
const stick = (m: Model, rows: readonly (readonly [up: number, radius: number])[], paint: Paint, around = 10): Model => m.tube(rings(rows.map(([up, r]): Row => [0, up, 0, r, r])), { paint, around });
const box = (m: Model, at: Vec3, [x, y, z]: Vec3, paint: Paint): Model => m.block(at, [x / 2, 0, 0], [0, y / 2, 0], [0, 0, z / 2], paint);

/** m: how long the bench is, and how far apart the two on it sit. */
export const BENCH = { long: 1.8, apart: 0.8 };
/** A bench whose seat has its middle over the origin; one sits on it looking along +Z. */
export function bench(): Uint8Array {
  const m = new Model('Bench');
  const top = SEAT.high - 0.02;
  [-0.14, 0, 0.14].forEach((z, i) => box(m, [0, top, z], [BENCH.long, 0.04, 0.125], board(i)));
  [0.68, 0.85].forEach((y, i) => box(m, [0, y, -0.25 - 0.1 * (y - 0.68)], [BENCH.long, 0.12, 0.03], board(i + 2)));
  for (const s of [-1, 1]) {
    const x = s * (BENCH.long / 2 - 0.18);
    box(m, [x, top / 2 - 0.01, 0.17], [0.05, top - 0.02, 0.05], IRON);
    box(m, [x, 0.46, -0.225], [0.05, 0.92, 0.035], IRON);
    box(m, [x, top - 0.045, -0.03], [0.05, 0.05, 0.4], IRON);
  }
  return m.glb(PAINTED, MADE_BY);
}
/** Its collider leaves room for the feet of who stands before it to sit down. */
export const BENCH_SHAPE = { type: 'compound', shapes: [{ type: 'box', hx: BENCH.long / 2, hy: SEAT.high / 2, hz: 0.1, center: [0, SEAT.high / 2, -0.12] }, { type: 'box', hx: BENCH.long / 2, hy: 0.46, hz: 0.03, center: [0, 0.46, -0.24] }] };

/** m: how high the lamp's flame is. */
export const LAMP = { flame: 2.78, radius: 0.09 };
/** A street lamp: a post with a lantern on it, open for the glass. */
export function lamp(): Uint8Array {
  const m = stick(new Model('Lamp'), [[0, 0.12], [0.1, 0.12], [0.14, 0.085], [0.42, 0.075], [0.46, 0.055], [1.2, 0.042], [2.42, 0.036], [2.46, 0.06], [2.5, 0.06], [2.54, 0.1], [2.58, 0.12]], IRON, 12);
  for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) m.block([x * 0.13, 2.77, z * 0.13], [0.01, 0, 0], [x * 0.03, 0.2, z * 0.03], [0, 0, 0.01], IRON);
  m.tube(rings([[0, 2.96, 0, 0.23, 0.23], [0, 3.0, 0, 0.21, 0.21], [0, 3.12, 0, 0.07, 0.07], [0, 3.15, 0, 0.045, 0.045], [0, 3.22, 0, 0.02, 0.02]]), { paint: IRON, around: 12 });
  return m.glb(PAINTED, MADE_BY);
}
/** Its four panes, which widen upward; the origin is the lamp's. */
export function lampGlass(): Uint8Array {
  const m = new Model('Lamp glass');
  const [low, high] = [[0.105, 2.58], [0.155, 2.96]] as const;
  const corner = ([out, y]: readonly [number, number], x: number, z: number): Vec3 => [x * out, y, z * out];
  for (const [ax, az, bx, bz] of [[-1, 1, 1, 1], [1, 1, 1, -1], [1, -1, -1, -1], [-1, -1, -1, 1]] as const) m.flat([corner(low, ax, az), corner(low, bx, bz), corner(high, bx, bz), corner(high, ax, az)], IRON);
  return m.glb(PAINTED, MADE_BY);
}

/** m: the doorway a front door fits. */
export const DOORWAY = { wide: 1, high: 2.1, thick: 0.05 };
/** The leaf of a door, its hinge at the origin and the leaf to the right of it seen from outside (+Z). */
export function doorLeaf(): Uint8Array {
  const { wide, high, thick } = DOORWAY;
  const m = new Model('Door');
  const [z, w, h] = [thick / 2, wide - 0.02, high - 0.02];
  m.flat([[0, 0, z], [w, 0, z], [w, h, z], [0, h, z]], DOOR);
  m.flat([[w, 0, -z], [0, 0, -z], [0, h, -z], [w, h, -z]], { from: [DOOR.to[0], DOOR.from[1]], to: [DOOR.from[0], DOOR.to[1]] });
  m.flat([[w, 0, z], [w, 0, -z], [w, h, -z], [w, h, z]], board(0));
  m.flat([[0, 0, -z], [0, 0, z], [0, h, z], [0, h, -z]], board(1));
  m.flat([[0, h, z], [w, h, z], [w, h, -z], [0, h, -z]], board(2));
  return m.glb(PAINTED, MADE_BY);
}

/** m: from where the right hand holds a broom down to its end, and a pole up to its flame. */
export const HELD = { broom: 1.02, pole: 1.42 };
/** A broom, held at the origin, its straw below. */
export function broom(): Uint8Array {
  const m = stick(new Model('Broom'), [[-HELD.broom + 0.2, 0.014], [0.5, 0.013]], board(1), 8);
  const straw = (up: number, wide: number, high: number): Row => [0, up - HELD.broom, 0, wide, high];
  m.tube(rings([straw(0.26, 0.02, 0.02), straw(0.21, 0.07, 0.03), straw(0.1, 0.13, 0.035), straw(0, 0.17, 0.045)]), { paint: STRAW, around: 12 });
  return m.glb(PAINTED, MADE_BY);
}
/** A pole with a holder at its upper end. */
export function pole(): Uint8Array {
  const m = stick(new Model('Pole'), [[-0.45, 0.014], [HELD.pole - 0.1, 0.012]], board(3), 8);
  stick(m, [[HELD.pole - 0.14, 0.018], [HELD.pole - 0.08, 0.026], [HELD.pole - 0.05, 0.022]], IRON, 8);
  return m.glb(PAINTED, MADE_BY);
}
/** The flame at the end of the pole; the origin is the pole's. */
export const flame = (): Uint8Array => stick(new Model('Flame'), [[HELD.pole - 0.05, 0.012], [HELD.pole - 0.02, 0.02], [HELD.pole + 0.05, 0.002]], IRON, 8).glb(PAINTED, MADE_BY);
