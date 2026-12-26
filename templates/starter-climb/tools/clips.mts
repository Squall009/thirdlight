/**
 * The climbing clips of the starter character, as an animator would set them:
 * where hips, hands and feet are at a few times, in the space of what it
 * holds. The engine moves the character's object; each clip leaves that way
 * out, so a hand that is still here is still on its edge in the game.
 *
 * +Z is the way it faces, into the wall, +X its left. In the hang's and the
 * pull-up's space the edge is at height 0 and the wall's face at z = 0; in
 * the wall's space its object's origin is at height 0; in the vault's the
 * obstacle's near edge is where the hang's is.
 */
import type { Body, Foot, Hand } from './body.mts';
import { numbers, places, still, type Track } from './keys.mts';
import { mix, type Vec3 } from '../../starter-motion/tools/math.mts';

export interface ClimbClip {
  readonly name: string;
  readonly seconds: number;
  readonly loop: boolean;
  /** Where the character's object is. */
  readonly origin: Track<Vec3>;
  readonly body: Track<Body>;
}

/** What the engine keeps of a body this size: its origin under an edge it hangs from, and before a wall. */
export const HANG: Vec3 = [0, -1.15, -0.33];
export const BESIDE: Vec3 = [0, 0, -0.33];

interface Rig {
  readonly hips: Track<Vec3>;
  readonly pelvis?: Track<Vec3>;
  readonly back?: Track<Vec3>;
  readonly head?: Track<Vec3>;
  readonly hands: readonly [Track<Hand>, Track<Hand>];
  readonly feet: readonly [Track<Foot>, Track<Foot>];
}

const NONE: Track<Vec3> = still([0, 0, 0]);
const bodyOf = (r: Rig): Track<Body> => (t) => ({
  hips: r.hips(t),
  pelvis: (r.pelvis ?? NONE)(t),
  back: (r.back ?? NONE)(t),
  head: (r.head ?? NONE)(t),
  hands: [r.hands[0](t), r.hands[1](t)],
  feet: [r.feet[0](t), r.feet[1](t)],
});

const mirrored = ([x, y, z]: Vec3): Vec3 => [-x, y, z];
/** The same clip with left and right changed. */
export function flipped(c: ClimbClip, name: string): ClimbClip {
  const turn = ([nod, yaw, lean]: Vec3): Vec3 => [nod, -yaw, -lean];
  const hand = (h: Hand): Hand => ({ at: mirrored(h.at), fingers: mirrored(h.fingers), palm: mirrored(h.palm), elbow: mirrored(h.elbow) });
  const foot = (f: Foot): Foot => ({ at: mirrored(f.at), turn: turn(f.turn), toes: f.toes, knee: mirrored(f.knee) });
  return {
    ...c,
    name,
    origin: (t) => mirrored(c.origin(t)),
    body: (t) => {
      const b = c.body(t);
      return { hips: mirrored(b.hips), pelvis: turn(b.pelvis), back: turn(b.back), head: turn(b.head), hands: [hand(b.hands[1]), hand(b.hands[0])], feet: [foot(b.feet[1]), foot(b.feet[0])] };
    },
  };
}

const wave = (t: number, by = 0): number => Math.sin(2 * Math.PI * (t + by));
const eased = (u: number): number => u * u * (3 - 2 * u);
const wrap = (t: number): number => t - Math.floor(t);

/** Fingers over an edge, the palm on its front. */
const OVER_EDGE = { fingers: [0, 0.62, 0.78] as Vec3, palm: [0, -0.78, 0.62] as Vec3 };
const HANG_ELBOW: Vec3 = [0.75, -0.55, -0.35];
const HOLD_X = 0.25;
const HOLD: Vec3 = [HOLD_X, -0.055, -0.05];
const side = (s: 0 | 1, v: Vec3): Vec3 => (s === 0 ? v : mirrored(v));

// ---- hanging -----------------------------------------------------------------------------

const onEdge = (s: 0 | 1, x: number, up = 0, off = 0): Hand => ({ at: [x, HOLD[1] + up, HOLD[2] - off], fingers: OVER_EDGE.fingers, palm: OVER_EDGE.palm, elbow: side(s, HANG_ELBOW) });

const hang: ClimbClip = {
  name: 'Hang',
  seconds: 2.6,
  loop: true,
  origin: still(HANG),
  body: bodyOf({
    hips: (t) => [0.012 * wave(t), -1.075 + 0.01 * wave(2 * t, 0.1), -0.24],
    pelvis: (t) => [-8, 0, 1.5 * wave(t, 0.05)],
    back: (t) => [6, 0, -1.5 * wave(t, 0.05)],
    head: (t) => [-14 + 2 * wave(t, 0.3), 4 * wave(t, 0.55), 0],
    hands: [still(onEdge(0, HOLD_X)), still(onEdge(1, -HOLD_X))],
    feet: [
      (t) => ({ at: [0.11 + 0.02 * wave(t, -0.08), -1.86 + 0.008 * wave(2 * t), -0.36 + 0.01 * wave(t, 0.2)], turn: [42, 6, 0], toes: 10, knee: [0.3, 0, 1] }),
      (t) => ({ at: [-0.1 + 0.02 * wave(t, -0.08), -1.8 + 0.008 * wave(2 * t, 0.1), -0.4 + 0.012 * wave(t, 0.1)], turn: [48, -8, 0], toes: 10, knee: [-0.35, 0, 1] }),
    ],
  }),
};

/** How far a turn of the hands takes it along an edge (m), and how fast it goes there as the clip is played (m/s). */
const SHIMMY_M = 0.5;
export const LEDGE_SPEED = 1;

/**
 * A hand or a foot that holds while the body goes past it and then reaches
 * for the next hold: how far from its middle it is (−½ to ½ of the way of a
 * whole round), and how much it is in the air (0–1). `holds`: the part of
 * the round it holds for.
 */
function hold(t: number, holds: number): { along: number; air: number } {
  const u = wrap(t);
  if (u < holds) return { along: holds / 2 - u, air: 0 };
  const k = (u - holds) / (1 - holds);
  return { along: -holds / 2 + holds * eased(k), air: Math.sin(Math.PI * k) };
}

const shimmyLeft: ClimbClip = {
  name: 'Shimmy left',
  seconds: SHIMMY_M / LEDGE_SPEED,
  loop: true,
  origin: still(HANG),
  body: (t) => {
    const lead = hold(t, 0.62);
    const trail = hold(t + 0.5, 0.62);
    // The weight goes over to the hand that holds.
    const sway = wave(t, 0.06);
    return {
      hips: [0.02 * sway, -1.05 + 0.014 * wave(2 * t, 0.2), -0.235],
      pelvis: [-8, 0, -5 * sway],
      back: [6, 8 * wave(t, -0.1), 7 * sway],
      head: [-10, 26, -4],
      hands: [onEdge(0, HOLD_X + 0.03 + SHIMMY_M * lead.along, 0.07 * lead.air, 0.03 * lead.air), onEdge(1, -HOLD_X + 0.05 + SHIMMY_M * trail.along, 0.07 * trail.air, 0.03 * trail.air)],
      feet: [
        { at: [0.12 - 0.05 * sway, -1.84 + 0.012 * wave(2 * t), -0.36 + 0.02 * wave(t, 0.3)], turn: [42, 6, 6 * sway], toes: 10, knee: [0.35, 0, 1] },
        { at: [-0.1 - 0.06 * sway, -1.79 + 0.012 * wave(2 * t, 0.2), -0.39 + 0.02 * wave(t, 0.8)], turn: [48, -8, 6 * sway], toes: 10, knee: [-0.35, 0, 1] },
      ],
    };
  },
};

// ---- climbing a wall ---------------------------------------------------------------------

/** A palm on a wall, the fingers up and a little out. */
const onWall = (s: 0 | 1, x: number, y: number, off = 0, out = 0.2): Hand => ({ at: [x, y, -0.035 - off], fingers: side(s, [out, 1, 0.12 - off]), palm: [0, 0.1 - off, 1], elbow: side(s, [0.8, -0.75, -0.35]) });
/** The ball of a foot on a wall: how far its ankle is behind it (m). */
const SOLE = 0.17;
const footOnWall = (s: 0 | 1, x: number, y: number, off = 0): Foot => ({ at: [x, y, -SOLE - off], turn: [14 + 60 * off, s === 0 ? 22 : -22, 0], toes: 12, knee: side(s, [0.75, 0.25, 0.9]) });

const wall: ClimbClip = {
  name: 'Wall',
  seconds: 2.8,
  loop: true,
  origin: still(BESIDE),
  body: bodyOf({
    hips: (t) => [0.01 * wave(t), 0.01 * wave(2 * t), -0.3],
    pelvis: (t) => [4, 0, 2 * wave(t)],
    back: (t) => [2, 0, -2 * wave(t)],
    head: (t) => [-12 + 2 * wave(t, 0.4), 6 * wave(t, 0.3), 0],
    hands: [still(onWall(0, 0.29, 0.78)), still(onWall(1, -0.27, 0.62))],
    feet: [still(footOnWall(0, 0.17, -0.7)), still(footOnWall(1, -0.18, -0.5))],
  }),
};

const CLIMB_M = 1;
export const WALL_SPEED = 2;
const HOLDS = 0.6;

/** A round of climbing toward (`dx`, `dy`): opposite hand and foot go together. */
function wallClimb(name: string, dx: number, dy: number, metres: number): ClimbClip {
  return {
    name,
    seconds: metres / WALL_SPEED,
    loop: true,
    origin: still(BESIDE),
    body: (t) => {
      const a = hold(t, HOLDS);
      const b = hold(t + 0.5, HOLDS);
      const handL = a;
      const handR = b;
      const footR = hold(t + 0.06, HOLDS);
      const footL = hold(t + 0.56, HOLDS);
      const sway = wave(t, -0.05);
      const go = (h: { along: number }): readonly [number, number] => [dx * metres * h.along, dy * metres * h.along];
      const [lx, ly] = go(handL);
      const [rx, ry] = go(handR);
      const [flx, fly] = go(footL);
      const [frx, fry] = go(footR);
      return {
        hips: [-0.03 * sway + 0.02 * dx, 0.012 * wave(2 * t), -0.3],
        pelvis: [5, -8 * sway, 6 * sway],
        back: [2, 12 * sway + 4 * dx, -9 * sway],
        head: [dy < 0 ? 12 : -14, dx * 30 - 6 * sway + (dy < 0 ? 30 : 0), 0],
        hands: [onWall(0, 0.27 + lx, 0.68 + ly, 0.07 * handL.air), onWall(1, -0.27 + rx, 0.68 + ry, 0.07 * handR.air)],
        feet: [footOnWall(0, 0.17 + flx, -0.53 + fly, 0.09 * footL.air), footOnWall(1, -0.17 + frx, -0.53 + fry, 0.09 * footR.air)],
      };
    },
  };
}

// ---- onto a top --------------------------------------------------------------------------

/** Its lower end goes round the edge at this distance (m): the engine's, for a body of 0.3 m radius. */
const ROUND = 0.325;
const FEET = 0.9;
const LOW = FEET - 0.3;
/** The way of a pull-up from a hang to straight over the edge (m), and from there to where it stands. */
const RISE = LOW - HANG[1] + (ROUND * Math.PI) / 2;
export const OVER_AT = 0.85;
const STAND: Vec3 = [0, 0.91, 0.35];

/** Where the engine has the character's object in a pull-up. */
export function pullUpWay(t: number): Vec3 {
  if (t >= OVER_AT) return mix([0, LOW + ROUND, 0], STAND, (t - OVER_AT) / (1 - OVER_AT));
  const s = (t / OVER_AT) * RISE;
  const straight = LOW - HANG[1];
  if (s <= straight) return [0, HANG[1] + s, HANG[2]];
  const a = (s - straight) / ROUND;
  return [0, LOW + ROUND * Math.sin(a), -ROUND * Math.cos(a)];
}

const pullUp: ClimbClip = {
  name: 'Pull up',
  seconds: 0.9,
  loop: false,
  origin: pullUpWay,
  body: bodyOf({
    hips: places([
      [0, [0, -1.075, -0.24]],
      [0.15, [0, -0.86, -0.27]],
      [0.3, [0, -0.52, -0.31]],
      [0.45, [0.01, -0.19, -0.3]],
      [0.58, [0.02, 0.06, -0.22]],
      [0.7, [0.02, 0.26, -0.08]],
      [0.85, [0, 0.5, 0.12]],
      [1, [0, 0.72, 0.29]],
    ]),
    pelvis: places([
      [0, [-8, 0, 0]],
      [0.3, [4, 0, 0]],
      [0.5, [22, 4, 3]],
      [0.66, [48, 6, 5]],
      [0.8, [46, 3, 2]],
      [1, [24, 0, 0]],
    ]),
    back: places([
      [0, [6, 0, 0]],
      [0.3, [4, 0, 0]],
      [0.55, [14, -4, 0]],
      [0.75, [20, -4, 0]],
      [1, [14, 0, 0]],
    ]),
    head: places([
      [0, [-14, 0, 0]],
      [0.3, [-16, 0, 0]],
      [0.6, [-28, 0, 0]],
      [0.8, [-34, 0, 0]],
      [1, [-20, 0, 0]],
    ]),
    hands: [
      (t) => ({
        at: places([
          [0, HOLD],
          [0.3, HOLD],
          [0.42, [0.25, 0.015, -0.02]],
          [0.55, [0.25, 0.045, 0.02]],
          [0.8, [0.25, 0.045, 0.02]],
          [0.9, [0.28, 0.2, 0.1]],
          [1, [0.3, 0.52, 0.32]],
        ])(t),
        fingers: places([
          [0, OVER_EDGE.fingers],
          [0.3, OVER_EDGE.fingers],
          [0.5, [-0.25, -0.05, 1]],
          [0.8, [-0.25, -0.1, 1]],
          [1, [0.1, -0.7, 0.6]],
        ])(t),
        palm: places([
          [0, OVER_EDGE.palm],
          [0.3, OVER_EDGE.palm],
          [0.5, [0, -1, -0.05]],
          [0.8, [0, -1, -0.1]],
          [1, [-0.9, -0.3, 0]],
        ])(t),
        elbow: places([
          [0, HANG_ELBOW],
          [0.25, [0.6, -0.8, -0.4]],
          [0.45, [0.7, 0.35, -0.6]],
          [0.7, [0.7, 0.4, -0.7]],
          [1, [0.6, -0.2, -0.8]],
        ])(t),
      }),
      (t) => ({
        at: places([
          [0, mirrored(HOLD)],
          [0.3, mirrored(HOLD)],
          [0.42, [-0.25, 0.015, -0.02]],
          [0.55, [-0.25, 0.045, 0.02]],
          [0.72, [-0.25, 0.045, 0.02]],
          [0.84, [-0.3, 0.2, 0.12]],
          [1, [-0.3, 0.5, 0.38]],
        ])(t),
        fingers: places([
          [0, OVER_EDGE.fingers],
          [0.3, OVER_EDGE.fingers],
          [0.5, [0.25, -0.05, 1]],
          [0.72, [0.25, -0.1, 1]],
          [1, [-0.1, -0.6, 0.7]],
        ])(t),
        palm: places([
          [0, OVER_EDGE.palm],
          [0.3, OVER_EDGE.palm],
          [0.5, [0, -1, -0.05]],
          [0.72, [0, -1, -0.1]],
          [1, [0.9, -0.3, 0]],
        ])(t),
        elbow: places([
          [0, mirrored(HANG_ELBOW)],
          [0.25, [-0.6, -0.8, -0.4]],
          [0.45, [-0.7, 0.35, -0.6]],
          [0.7, [-0.7, 0.4, -0.7]],
          [1, [-0.6, -0.2, -0.8]],
        ])(t),
      }),
    ],
    feet: [
      // The left foot pushes on the wall longer and comes over last.
      (t) => ({
        at: places([
          [0, [0.11, -1.86, -0.36]],
          [0.16, [0.12, -1.42, -0.2]],
          [0.42, [0.12, -0.98, -0.19]],
          [0.58, [0.13, -0.72, -0.24]],
          [0.72, [0.14, -0.3, -0.3]],
          [0.84, [0.13, 0.16, -0.12]],
          [0.92, [0.12, 0.2, 0.14]],
          [1, [0.11, 0.087, 0.36]],
        ])(t),
        turn: places([
          [0, [42, 6, 0]],
          [0.16, [-8, 6, 0]],
          [0.42, [10, 6, 0]],
          [0.6, [45, 4, 0]],
          [0.75, [60, 0, 0]],
          [0.9, [25, 0, 0]],
          [1, [0, 6, 0]],
        ])(t),
        toes: numbers([
          [0, 10],
          [0.4, 25],
          [0.6, 10],
          [1, 0],
        ])(t),
        knee: places([
          [0, [0.3, 0, 1]],
          [0.3, [0.7, 0.3, 0.9]],
          [0.7, [0.7, 0, 1]],
          [1, [0.25, 0, 1]],
        ])(t),
      }),
      // The right foot steps up onto the top.
      (t) => ({
        at: places([
          [0, [-0.1, -1.8, -0.4]],
          [0.14, [-0.12, -1.25, -0.22]],
          [0.3, [-0.13, -0.95, -0.2]],
          [0.42, [-0.15, -0.62, -0.26]],
          [0.54, [-0.17, -0.08, -0.22]],
          [0.62, [-0.17, 0.17, -0.02]],
          [0.7, [-0.15, 0.087, 0.2]],
          [1, [-0.13, 0.087, 0.2]],
        ])(t),
        turn: places([
          [0, [48, -8, 0]],
          [0.14, [-8, -8, 0]],
          [0.3, [10, -8, 0]],
          [0.46, [35, -8, 0]],
          [0.6, [15, -10, 0]],
          [0.7, [0, -12, 0]],
          [1, [0, -12, 0]],
        ])(t),
        toes: numbers([
          [0, 10],
          [0.3, 25],
          [0.5, 0],
          [1, 0],
        ])(t),
        knee: places([
          [0, [-0.35, 0, 1]],
          [0.3, [-0.7, 0.3, 0.9]],
          [0.55, [-0.6, 0.5, 0.8]],
          [0.75, [-0.35, 0.3, 1]],
          [1, [-0.25, 0, 1]],
        ])(t),
      }),
    ],
  }),
};

// ---- over an obstacle --------------------------------------------------------------------

/** The obstacle the clip is made for (m), and how far before it the character's object is at the start. */
const VAULT_HIGH = 1;
const VAULT_DEEP = 0.5;
/** The way before it is straight over the near edge that the first third of the move stands for, and how far behind the obstacle it lands. */
export const VAULT_RISE = 1.2;
const VAULT_LAND = 0.4;

/** Where the engine has the character's object in a vault: a third of the move up to over the near edge, a third over the top, a third down behind it. */
export function vaultWay(t: number): Vec3 {
  const over = LOW + ROUND;
  const ground = FEET - VAULT_HIGH + 0.01;
  if (t >= 1 / 3 && t <= 2 / 3) return [0, over, VAULT_DEEP * (3 * t - 1)];
  // Round an edge from straight over it, then straight on: up from the ground before it, or down to it.
  const low = ground - LOW;
  const round = (metres: number, p: number): readonly [number, number] => {
    const angle = Math.atan2(low, p) + Math.acos(ROUND / Math.hypot(p, low));
    const arc = (Math.PI / 2 - angle) * ROUND;
    if (metres <= arc) return [ROUND * Math.sin(metres / ROUND), LOW + ROUND * Math.cos(metres / ROUND)];
    const from: readonly [number, number] = [ROUND * Math.cos(angle), ROUND * Math.sin(angle)];
    const all = Math.hypot(p - from[0], low - from[1]);
    const k = Math.min(1, (metres - arc) / all);
    return [from[0] + (p - from[0]) * k, LOW + from[1] + (low - from[1]) * k];
  };
  if (t < 1 / 3) {
    const [p, y] = round(VAULT_RISE * (1 - 3 * t), 1);
    return [0, y, -p];
  }
  const p = ROUND + VAULT_LAND;
  const angle = Math.atan2(low, p) + Math.acos(ROUND / Math.hypot(p, low));
  const all = (Math.PI / 2 - angle) * ROUND + Math.hypot(p - ROUND * Math.cos(angle), low - ROUND * Math.sin(angle));
  const [z, y] = round(all * (3 * t - 2), p);
  return [0, y, VAULT_DEEP + z];
}

const VAULT_HAND: Vec3 = [0.23, 0.04, 0.1];
const vaultHand = (s: 0 | 1): Track<Hand> => {
  const at = places([
    [0, [0.32, 0, -0.75]],
    [0.12, [0.3, 0.12, -0.42]],
    [0.22, [0.24, 0.14, 0.02]],
    [0.27, VAULT_HAND],
    [0.56, VAULT_HAND],
    [0.68, [0.36, 0.3, 0.38]],
    [0.85, [0.42, 0.12, 0.98]],
    [1, [0.36, -0.12, 1.32]],
  ]);
  const fingers = places([
    [0, [0, -0.6, 0.8]],
    [0.22, [-0.1, 0.1, 1]],
    [0.27, [-0.15, 0, 1]],
    [0.52, [-0.15, 0, 1]],
    [0.7, [0.5, -0.6, 0.5]],
    [1, [0.1, -0.6, 0.8]],
  ]);
  const palm = places([
    [0, [-0.9, -0.3, 0]],
    [0.22, [-0.1, -1, 0]],
    [0.27, [0, -1, 0]],
    [0.52, [0, -1, 0]],
    [0.7, [-0.5, -0.8, 0]],
    [1, [-0.9, -0.3, 0]],
  ]);
  const elbow = places([
    [0, [0.6, -0.3, -0.9]],
    [0.3, [0.9, 0.2, -0.4]],
    [0.6, [0.9, 0.2, -0.4]],
    [1, [0.7, -0.3, -0.8]],
  ]);
  return (t) => ({ at: side(s, at(t)), fingers: side(s, fingers(t)), palm: side(s, palm(t)), elbow: side(s, elbow(t)) });
};

const vault: ClimbClip = {
  name: 'Vault',
  seconds: 0.6,
  loop: false,
  origin: vaultWay,
  body: bodyOf({
    hips: places([
      [0, [0, -0.08, -0.98]],
      [0.12, [0, 0.12, -0.66]],
      [0.24, [0, 0.42, -0.26]],
      [1 / 3, [0, 0.52, 0]],
      [0.5, [0, 0.54, 0.3]],
      [2 / 3, [0, 0.47, 0.58]],
      [0.84, [0, 0.12, 0.96]],
      [1, [0, -0.2, 1.24]],
    ]),
    pelvis: places([
      [0, [14, 0, 0]],
      [0.2, [42, 0, 0]],
      [0.34, [60, 0, 0]],
      [0.5, [30, 0, 0]],
      [0.68, [-8, 0, 0]],
      [0.85, [2, 0, 0]],
      [1, [20, 0, 0]],
    ]),
    back: places([
      [0, [8, 0, 0]],
      [0.3, [16, 0, 0]],
      [0.5, [26, 0, 0]],
      [0.7, [22, 0, 0]],
      [1, [14, 0, 0]],
    ]),
    head: places([
      [0, [-10, 0, 0]],
      [0.33, [-48, 0, 0]],
      [0.6, [-20, 0, 0]],
      [1, [-14, 0, 0]],
    ]),
    hands: [vaultHand(0), vaultHand(1)],
    feet: [
      // The left foot pushes off the ground, the right swings up first.
      (t) => ({
        at: places([
          [0, [0.1, -0.9, -1.0]],
          [0.1, [0.1, -0.86, -0.95]],
          [0.2, [0.11, -0.4, -0.72]],
          [1 / 3, [0.12, 0.16, -0.24]],
          [0.5, [0.1, 0.17, 0.24]],
          [2 / 3, [0.1, 0.13, 0.86]],
          [0.86, [0.1, -0.62, 1.12]],
          [1, [0.1, -0.91, 1.06]],
        ])(t),
        turn: places([
          [0, [10, 0, 0]],
          [0.1, [45, 0, 0]],
          [0.3, [70, 0, 0]],
          [0.5, [10, 0, 0]],
          [0.7, [-20, 0, 0]],
          [0.88, [5, 0, 0]],
          [1, [6, 0, 0]],
        ])(t),
        toes: numbers([
          [0, 10],
          [0.1, 40],
          [0.25, 0],
          [1, 6],
        ])(t),
        knee: places([
          [0, [0.1, 0, 1]],
          [0.35, [0.5, -0.1, 1]],
          [0.6, [0.4, 0.8, 0.6]],
          [1, [0.2, 0, 1]],
        ])(t),
      }),
      (t) => ({
        at: places([
          [0, [-0.1, -0.7, -1.2]],
          [0.1, [-0.1, -0.5, -0.82]],
          [0.2, [-0.11, -0.12, -0.5]],
          [0.3, [-0.12, 0.2, -0.16]],
          [0.5, [-0.1, 0.17, 0.36]],
          [2 / 3, [-0.1, 0.1, 0.98]],
          [0.86, [-0.1, -0.7, 1.34]],
          [1, [-0.1, -0.91, 1.4]],
        ])(t),
        turn: places([
          [0, [60, 0, 0]],
          [0.15, [40, 0, 0]],
          [0.3, [55, 0, 0]],
          [0.5, [5, 0, 0]],
          [0.7, [-20, 0, 0]],
          [0.88, [-8, 0, 0]],
          [1, [0, 0, 0]],
        ])(t),
        toes: numbers([
          [0, 10],
          [1, 0],
        ])(t),
        knee: places([
          [0, [-0.1, 0, 1]],
          [0.35, [-0.5, -0.1, 1]],
          [0.6, [-0.4, 0.8, 0.6]],
          [1, [-0.2, 0, 1]],
        ])(t),
      }),
    ],
  }),
};

// ---- through the air to a hold -----------------------------------------------------------

/** The hang's places from the character's own origin. */
const held = (v: Vec3): Vec3 => [v[0] - HANG[0], v[1] - HANG[1], v[2] - HANG[2]];
const HUNG = hang.body(0);
const HUNG_HAND = held(HOLD);
const HUNG_HIPS = held(HUNG.hips);
const HUNG_FEET = [held(HUNG.feet[0].at), held(HUNG.feet[1].at)] as const;

/** From the ground up to an edge or a wall: a crouch, the push off, the arms up. */
const jumpHand = (s: 0 | 1): Track<Hand> => {
  const at = places([
    [0, [0.34, -0.2, -0.22]],
    [0.12, [0.36, 0.05, 0.12]],
    [0.35, [0.3, 0.85, 0.3]],
    [0.6, [0.25, 1.06, 0.2]],
    [1, HUNG_HAND],
  ]);
  const fingers = places([
    [0, [0, -0.9, -0.3]],
    [0.15, [0, -0.3, 1]],
    [0.4, [0, 1, 0.3]],
    [1, OVER_EDGE.fingers],
  ]);
  const palm = places([
    [0, [-0.9, 0, 0.3]],
    [0.4, [-0.3, -0.3, 1]],
    [1, OVER_EDGE.palm],
  ]);
  const elbow = places([
    [0, [0.6, 0, -1]],
    [0.4, [0.9, -0.4, 0]],
    [1, HANG_ELBOW],
  ]);
  return (t) => ({ at: side(s, at(t)), fingers: side(s, fingers(t)), palm: side(s, palm(t)), elbow: side(s, elbow(t)) });
};
const jumpFoot = (s: 0 | 1): Track<Foot> => {
  const at = places([
    [0, [0.12, -0.815, 0]],
    [0.12, [0.12, -0.83, -0.02]],
    [0.4, [0.1, -0.84, -0.14]],
    [1, side(s, HUNG_FEET[s])],
  ]);
  const turn = places([
    [0, [0, 6, 0]],
    [0.12, [35, 6, 0]],
    [0.4, [62, 6, 0]],
    [1, side(s, HUNG.feet[s].turn)],
  ]);
  return (t) => ({ at: side(s, at(t)), turn: [turn(t)[0], s === 0 ? 6 : -6, 0], toes: t < 0.2 ? 30 * (1 - Math.abs(t - 0.1) / 0.1) : 10 * Math.min(1, (t - 0.2) / 0.3), knee: side(s, [0.3, 0, 1]) });
};
const jumpUp: ClimbClip = {
  name: 'Jump up',
  seconds: 0.4,
  loop: false,
  origin: NONE,
  body: bodyOf({
    hips: places([
      [0, [0, -0.2, -0.06]],
      [0.14, [0, 0.03, 0]],
      [0.4, [0, 0.07, 0.02]],
      [1, HUNG_HIPS],
    ]),
    pelvis: places([
      [0, [34, 0, 0]],
      [0.2, [4, 0, 0]],
      [0.5, [-8, 0, 0]],
      [1, HUNG.pelvis],
    ]),
    back: places([
      [0, [16, 0, 0]],
      [0.25, [0, 0, 0]],
      [1, HUNG.back],
    ]),
    head: places([
      [0, [-34, 0, 0]],
      [0.3, [-26, 0, 0]],
      [1, HUNG.head],
    ]),
    hands: [jumpHand(0), jumpHand(1)],
    feet: [jumpFoot(0), jumpFoot(1)],
  }),
};

/** From one hold to the next: a pull, the flight, the hands on the new edge. `left`: how far that way it reaches (0: straight up). */
function leap(name: string, left: number): ClimbClip {
  const hand = (s: 0 | 1): Track<Hand> => {
    const out = s === 0 ? 1 : -1;
    const lead = left * out > 0 || left === 0;
    const at = places([
      [0, side(s, HUNG_HAND)],
      [0.2, [out * 0.25, 0.86, 0.27]],
      [0.5, [out * 0.24 + left * (lead ? 0.26 : 0.16), lead ? 1.0 : 0.9, 0.2]],
      [0.8, [out * 0.25 + left * (lead ? 0.1 : 0.02), 1.1, 0.24]],
      [1, side(s, HUNG_HAND)],
    ]);
    const fingers = places([
      [0, OVER_EDGE.fingers],
      [0.2, OVER_EDGE.fingers],
      [0.5, [left * 0.4, 1, 0.3]],
      [1, OVER_EDGE.fingers],
    ]);
    const palm = places([
      [0, OVER_EDGE.palm],
      [0.2, OVER_EDGE.palm],
      [0.5, [0, -0.3, 1]],
      [1, OVER_EDGE.palm],
    ]);
    return (t) => ({ at: at(t), fingers: fingers(t), palm: palm(t), elbow: side(s, HANG_ELBOW) });
  };
  const foot = (s: 0 | 1): Track<Foot> => {
    const out = s === 0 ? 1 : -1;
    const at = places([
      [0, HUNG_FEET[s]],
      [0.2, [out * 0.12 - left * 0.06, -0.5 + 0.06 * s, 0.02]],
      [0.5, [out * 0.11 - left * 0.34, -0.72 + 0.1 * s, -0.2]],
      [0.8, [out * 0.1 - left * 0.16, -0.72 + 0.06 * s, -0.12]],
      [1, HUNG_FEET[s]],
    ]);
    const turn = places([
      [0, HUNG.feet[s].turn],
      [0.2, [0, 6 * out, 0]],
      [0.5, [60, 6 * out, 0]],
      [1, HUNG.feet[s].turn],
    ]);
    return (t) => ({ at: at(t), turn: turn(t), toes: 10, knee: side(s, [0.4, 0, 1]) });
  };
  return {
    name,
    seconds: 0.4,
    loop: false,
    origin: NONE,
    body: bodyOf({
      hips: places([
        [0, HUNG_HIPS],
        [0.2, [-0.03 * left, 0.2, 0.05]],
        [0.5, [0, 0.09, 0]],
        [0.8, [0, 0.07, 0.06]],
        [1, HUNG_HIPS],
      ]),
      pelvis: places([
        [0, HUNG.pelvis],
        [0.2, [10, 0, 4 * left]],
        [0.5, [-6, 8 * left, -26 * left]],
        [0.8, [-10, 0, -12 * left]],
        [1, HUNG.pelvis],
      ]),
      back: places([
        [0, HUNG.back],
        [0.5, [4, 6 * left, 8 * left]],
        [1, HUNG.back],
      ]),
      head: places([
        [0, HUNG.head],
        [0.3, [-18, 34 * left, 0]],
        [0.7, [-20, 24 * left, 0]],
        [1, HUNG.head],
      ]),
      hands: [hand(0), hand(1)],
      feet: [foot(0), foot(1)],
    }),
  };
}

export const CLIPS: readonly ClimbClip[] = [
  hang,
  shimmyLeft,
  flipped(shimmyLeft, 'Shimmy right'),
  pullUp,
  jumpUp,
  leap('Leap up', 0),
  leap('Leap left', 1),
  flipped(leap('Leap left', 1), 'Leap right'),
  wall,
  wallClimb('Wall up', 0, 1, CLIMB_M),
  wallClimb('Wall down', 0, -1, CLIMB_M),
  wallClimb('Wall left', 1, 0, 0.6),
  flipped(wallClimb('Wall left', 1, 0, 0.6), 'Wall right'),
  vault,
];
