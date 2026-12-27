/**
 * What people in a town do besides walking: how they sit, work, look about
 * and are afraid, and what their arms do over it. How they stand about and
 * talk is the street's (`templates/starter-street/tools/clips.mts`).
 *
 * The ground is at height 0, +Z is the way they face and +X their left. The
 * game leaves their object where it is: who sits down does so behind it.
 */
import { CLIPS as STREET, HIPS, ORIGIN, foot, hand, stands, type SideOf } from '../../../templates/starter-street/tools/clips.mts';
import type { Bone, Foot, Hand } from '../../../templates/starter-climb/tools/body.mts';
import type { BodyClip } from '../../../templates/starter-climb/tools/clip-file.mts';
import { places, still, type Keys, type Track } from '../../../templates/starter-climb/tools/keys.mts';
import { bodyOf, side, wave } from '../../../templates/starter-climb/tools/poses.mts';
import { add, cross, scale, unit, type Vec3 } from '../../../templates/starter-motion/tools/math.mts';

type Hands = readonly [Track<Hand>, Track<Hand>];
type Feet = readonly [Track<Foot>, Track<Foot>];
const both = (of: (s: SideOf) => Track<Hand>): Hands => [of(0), of(1)];
/** Both feet flat, where they are at rest. */
const PLANTED: Feet = [foot(0, [[0, [0, 0, 0]]]), foot(1, [[0, [0, 0, 0]]])];
const hips = (keys: Keys<Vec3>): Track<Vec3> => places(keys);

// ---- on a bench --------------------------------------------------------------------------

/** m: how high a seat is, and how far behind where they stand its middle. */
export const SEAT = { high: 0.45, behind: 0.42 };
const SAT: Vec3 = [0, SEAT.high + 0.1, -SEAT.behind];
/** A hand on the thigh: on the left side. */
const ON_THIGH = { to: [0.155, 0.64, -0.15] as Vec3, fingers: [-0.25, -0.22, 0.95] as Vec3, palm: [-0.15, -1, -0.15] as Vec3, elbow: [0.75, -0.2, -0.65] as Vec3 };

const sits: BodyClip = {
  name: 'Sit',
  seconds: 6,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    hips: (t) => add(SAT, [0.006 * wave(t), 0, 0]),
    pelvis: (t) => [-11, 0, 0.8 * wave(t)],
    back: (t) => [7 + 0.9 * wave(2 * t), 2 * wave(t, 0.3), -0.8 * wave(t)],
    head: places([[0, [4, 0, 0]], [0.3, [2, 7, 0]], [0.55, [6, -6, 0]], [0.8, [3, -3, 1]], [1, [4, 0, 0]]], true),
    hands: both((s) => hand(s, [{ at: 0, ...ON_THIGH }])),
    feet: PLANTED,
  }),
};

const sitsDown: BodyClip = {
  name: 'Sit down',
  seconds: 1.25,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, HIPS], [0.22, [0, 0.915, -0.05]], [0.55, [0, 0.72, -0.28]], [0.8, [0, 0.565, -0.41]], [1, SAT]]),
    pelvis: places([[0, [0, 0, 0]], [0.3, [16, 0, 0]], [0.56, [27, 0, 0]], [0.8, [8, 0, 0]], [1, [-11, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.4, [14, 0, 0]], [0.7, [12, 0, 0]], [1, [7, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.35, [6, 0, 0]], [0.6, [-14, 0, 0]], [1, [4, 0, 0]]]),
    hands: both((s) => hand(s, [{ at: 0 }, { at: 0.45, to: [0.24, 0.79, 0.06], fingers: [0, -0.7, 0.7], palm: [-0.6, -0.6, -0.4] }, { at: 0.78, ...ON_THIGH }, { at: 1, ...ON_THIGH }])),
    feet: PLANTED,
  }),
};

const getsUp: BodyClip = {
  name: 'Get up',
  seconds: 1.1,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, SAT], [0.22, [0, 0.555, -0.38]], [0.45, [0, 0.64, -0.24]], [0.75, [0, 0.88, -0.04]], [1, HIPS]]),
    pelvis: places([[0, [-11, 0, 0]], [0.24, [18, 0, 0]], [0.45, [30, 0, 0]], [0.75, [10, 0, 0]], [1, [0, 0, 0]]]),
    back: places([[0, [7, 0, 0]], [0.3, [16, 0, 0]], [0.6, [10, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [4, 0, 0]], [0.35, [-16, 0, 0]], [0.7, [-4, 0, 0]], [1, [0, 0, 0]]]),
    hands: both((s) => hand(s, [{ at: 0, ...ON_THIGH }, { at: 0.36, ...ON_THIGH, to: [0.17, 0.655, -0.06] }, { at: 0.62, to: [0.25, 0.82, 0.05], fingers: [0, -0.8, 0.5], palm: [-0.7, -0.5, -0.3] }, { at: 1 }])),
    feet: PLANTED,
  }),
};

// ---- at work, and at a counter -----------------------------------------------------------

/** Over a counter 0.9 m high: they take something from one side of it and put it to the other. */
const works: BodyClip = {
  name: 'Work',
  seconds: 5.6,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    hips: (t) => add(HIPS, [0.02 * wave(t), -0.012, 0.01]),
    pelvis: (t) => [5, 3 * wave(t), 1.2 * wave(t)],
    back: places([[0, [10, -10, 0]], [0.15, [17, -14, 0]], [0.35, [9, 2, 0]], [0.5, [17, 12, 0]], [0.68, [8, 4, 0]], [1, [10, -10, 0]]], true),
    head: places([[0, [10, -8, 0]], [0.15, [16, -10, 0]], [0.38, [6, 2, 0]], [0.5, [16, 10, 0]], [0.72, [-4, 0, 0]], [0.85, [-4, 4, 0]], [1, [10, -8, 0]]], true),
    hands: [
      hand(0, [{ at: 0, to: [0.24, 1.03, 0.4] }, { at: 0.35, to: [0.18, 1.05, 0.42] }, { at: 0.5, to: [0.32, 1.02, 0.44] }, { at: 0.75, to: [0.3, 1.04, 0.36] }, { at: 1, to: [0.24, 1.03, 0.4] }].map((k) => ({ ...k, fingers: [-0.25, -0.25, 0.95], palm: [-0.35, -0.95, -0.1], elbow: [0.8, -0.3, -0.7] })), true),
      hand(1, [{ at: 0, to: [0.3, 1.05, 0.38] }, { at: 0.15, to: [0.34, 1.02, 0.47] }, { at: 0.33, to: [0.16, 1.17, 0.42] }, { at: 0.5, to: [-0.06, 1.03, 0.47] }, { at: 0.64, to: [0.1, 1.15, 0.38] }, { at: 0.82, to: [0.26, 1.06, 0.34] }, { at: 1, to: [0.3, 1.05, 0.38] }].map((k) => ({ ...k, fingers: [0.05, -0.3, 0.95], palm: [-0.35, -0.95, -0.1], elbow: [0.8, -0.3, -0.7] })), true),
    ],
    feet: PLANTED,
  }),
};

/** Before the wares: a hand at the chin, then it points at one of them. */
const shops: BodyClip = {
  name: 'Shop',
  seconds: 6.4,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    ...stands(-1),
    back: places([[0, [7, 0, 4]], [0.42, [9, 5, 4]], [0.55, [16, 8, 4]], [0.7, [15, 6, 4]], [0.85, [7, 0, 4]], [1, [7, 0, 4]]], true),
    head: places([[0, [14, 0, 0]], [0.2, [15, 14, 0]], [0.4, [14, -10, 0]], [0.55, [12, 4, 0]], [0.7, [4, 0, 0]], [0.85, [12, -6, 0]], [1, [14, 0, 0]]], true),
    hands: [
      () => ({ at: [-0.06, 1.13, 0.27], fingers: [-1, 0.1, 0], palm: [0, 0.1, -1], elbow: [0.9, -0.5, 0.1] }),
      hand(1, [
        ...[0, 0.42].map((at) => ({ at, to: [0.075, 1.36, 0.27] as Vec3, fingers: [-0.35, 0.9, 0.1] as Vec3, palm: [-0.2, 0.1, -1] as Vec3, elbow: [0.5, -1, 0.1] as Vec3 })),
        ...[0.56, 0.62, 0.7].map((at, i) => ({ at, to: [0.12, i === 1 ? 1.06 : 1.09, i === 1 ? 0.55 : 0.52] as Vec3, fingers: [-0.1, -0.35, 0.95] as Vec3, palm: [-0.2, -1, -0.2] as Vec3, elbow: [0.8, -0.6, -0.3] as Vec3 })),
        ...[0.86, 1].map((at) => ({ at, to: [0.075, 1.36, 0.27] as Vec3, fingers: [-0.35, 0.9, 0.1] as Vec3, palm: [-0.2, 0.1, -1] as Vec3, elbow: [0.5, -1, 0.1] as Vec3 })),
      ], true),
    ],
  }),
};

/** At a shop window: hands behind the back, the head goes along the things in it. */
const looks: BodyClip = {
  name: 'Look',
  seconds: 7,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    ...stands(1),
    back: places([[0, [6, 0, -4]], [0.3, [13, 8, -4]], [0.5, [12, 8, -4]], [0.7, [8, -8, -4]], [0.9, [5, -4, -4]], [1, [6, 0, -4]]], true),
    head: places([[0, [6, 0, 0]], [0.25, [14, 22, 0]], [0.45, [10, 26, 0]], [0.65, [15, -20, 0]], [0.85, [6, -24, 0]], [1, [6, 0, 0]]], true),
    hands: [
      () => ({ at: [0.03, 0.99, -0.17], fingers: [-0.95, -0.25, -0.1], palm: [0, 0.1, -1], elbow: [0.8, 0, -0.7] }),
      () => ({ at: [-0.05, 0.965, -0.195], fingers: [0.95, -0.25, -0.1], palm: [0, 0.1, -1], elbow: [-0.8, 0, -0.7] }),
    ],
  }),
};

// ---- with something long in the hands ----------------------------------------------------

/** m: from the wrist to the middle of what the hand is closed round. */
const GRIP = { along: 0.085, in: 0.03 };

/** A hand round a stick at `at`, its thumb along `up`, its knuckles toward `fingers`. */
function round(s: SideOf, at: Vec3, up: Vec3, fingers: Vec3, elbow: Vec3): Hand {
  const u = unit(up);
  const palm = unit(s === 1 ? cross(u, fingers) : cross(fingers, u));
  const f = s === 1 ? cross(palm, u) : cross(u, palm);
  return { at: add(add(at, scale(f, -GRIP.along)), scale(palm, -GRIP.in)), fingers: f, palm, elbow };
}
/**
 * What is held so in the right hand, seen from the bone of that hand: the
 * bone's +Y goes to the knuckles, and `palm` is the way the palm faces.
 */
export const heldBy = (palm: Vec3): { at: Vec3; up: Vec3 } => ({ at: add([0, GRIP.along, 0], scale(palm, GRIP.in)), up: cross([0, 1, 0], palm) });

/** That way: the elbow bends about an axis, and the right palm faces against it. */
export function rightPalm(bones: readonly Bone[]): Vec3 {
  const [x, , z, w] = bones.find((b) => b.name === 'lowerarm_R')!.rotation;
  return unit([-x * Math.sign(w), 0, -z * Math.sign(w)]);
}

/** The broom goes across from the right to the left, and comes back over the ground. */
const sweeps: BodyClip = {
  name: 'Sweep',
  seconds: 1.9,
  loop: true,
  origin: ORIGIN,
  body: (t) => {
    // Along the ground for most of the time.
    const across = places([[0, [-0.62, 0, 0.62]], [0.5, [0.02, 0, 0.74]], [0.62, [0.06, 0.06, 0.72]], [0.88, [-0.6, 0.05, 0.6]], [1, [-0.62, 0, 0.62]]], true)(t);
    const top = places([[0, [0.07, 1.27, 0.27]], [0.5, [0.12, 1.25, 0.25]], [1, [0.07, 1.27, 0.27]]], true)(t);
    const up = unit(add(top, scale(across, -1)));
    const long = Math.hypot(top[0] - across[0], top[1] - across[1], top[2] - across[2]);
    const turn = 4 - 15 * Math.cos(2 * Math.PI * (t - 0.02));
    return {
      hips: add(HIPS, [0.015 * wave(t), -0.03, 0]),
      pelvis: [9, turn * 0.5, 0],
      back: [15, turn, 0],
      head: [15, -turn * 0.6, 0],
      hands: [round(0, add(top, scale(up, -0.1)), up, [-0.55, 0, 0.8], [0.9, -0.3, -0.3]), round(1, add(across, scale(up, long * 0.73)), up, [0.35, -0.2, 0.9], [-0.7, -0.4, -0.6])],
      feet: [foot(0, [[0, [0.02, 0, 0.1]]])(t), foot(1, [[0, [0.04, 0, -0.1]]], [[0, 0]], 22)(t)],
    };
  },
};

/** A pole goes up to a lamp and holds its flame there. */
const lights: BodyClip = {
  name: 'Light',
  seconds: 2,
  loop: false,
  origin: ORIGIN,
  body: (t) => {
    const k = places([[0, [0, 0, 0]], [0.32, [1, 0, 0]], [0.78, [1, 0, 0]], [1, [0, 0, 0]]])(t)[0];
    const up = unit([-0.12 + 0.12 * k, 0.8 + 0.18 * k, 0.5 - 0.33 * k]);
    const at: Vec3 = [-0.08, 1.12 + 0.2 * k, 0.27 + 0.05 * k + 0.008 * wave(5 * t) * k];
    return {
      hips: add(HIPS, [0, -0.01 + 0.012 * k, 0.03 * k]),
      pelvis: [0, 0, 0],
      back: [2 - 9 * k, 0, 0],
      head: [-26 * k, -2 * k, 0],
      hands: [round(0, add(at, scale(up, -0.19)), up, [-0.7, 0.1, 0.7], [0.9, -0.5, -0.3]), round(1, at, up, [0.3, 0, 0.95], [-0.8, -0.6, -0.4])],
      feet: [foot(0, [[0, [0, 0, 0.06]]])(t), foot(1, [[0, [0.02, 0, -0.06]]], [[0, 0]], 16)(t)],
    };
  },
};

/** The same pole or broom on the way: upright beside them, over the shoulder. Only the arm that carries it is played. */
const carries: BodyClip = {
  name: 'Carry',
  seconds: 1,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    hips: still(HIPS),
    hands: [hand(0, [{ at: 0 }]), () => round(1, [-0.24, 1.12, 0.24], [0.02, 1, -0.32], [0.05, 0.1, 1], [-0.45, -1, -0.35])],
    feet: PLANTED,
  }),
};

// ---- afraid ------------------------------------------------------------------------------

/** Down on their heels with the arms over the head, trembling. */
const cowers: BodyClip = {
  name: 'Cower',
  seconds: 2.4,
  loop: true,
  origin: ORIGIN,
  body: (t) => {
    const shake = 0.005 * wave(9 * t);
    return {
      hips: [shake, 0.4 + 0.006 * wave(2 * t), -0.17],
      pelvis: [34, 0, 0],
      back: [34 + 1.5 * wave(2 * t), 3 * wave(t), 0],
      head: [20, 5 * wave(t, 0.2), 0],
      hands: [0, 1].map((s) => ({ at: side(s as SideOf, [0.085 + shake, 0.87, 0.33]), fingers: side(s as SideOf, [-0.75, 0.25, -0.45]), palm: side(s as SideOf, [-0.1, -1, 0.2]), elbow: side(s as SideOf, [0.7, -0.3, 0.75]) })) as unknown as readonly [Hand, Hand],
      feet: [foot(0, [[0, [0.02, 0, 0.05]]], [[0, 24]])(t), foot(1, [[0, [0.02, 0, -0.07]]], [[0, 34]])(t)],
    };
  },
};

/** The hands fly up, the head goes down between the shoulders. */
const starts: BodyClip = {
  name: 'Start',
  seconds: 0.6,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, HIPS], [0.2, add(HIPS, [0, -0.03, -0.03])], [0.55, add(HIPS, [0, -0.03, -0.02])], [1, HIPS]]),
    back: places([[0, [0, 0, 0]], [0.18, [-9, 0, 0]], [0.5, [6, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.18, [12, 0, 0]], [0.5, [6, 0, 0]], [1, [0, 0, 0]]]),
    hands: both((s) => hand(s, [{ at: 0 }, { at: 0.2, to: [0.25, 1.27, 0.24], fingers: [-0.15, 0.85, 0.4], palm: [-0.15, -0.35, 0.95], elbow: [0.7, -0.9, -0.4] }, { at: 0.52, to: [0.24, 1.24, 0.27], fingers: [-0.15, 0.8, 0.5], palm: [-0.15, -0.4, 0.9], elbow: [0.7, -0.9, -0.4] }, { at: 1 }])),
    feet: PLANTED,
  }),
};

// ---- to somebody -------------------------------------------------------------------------

/** A hand goes up and waves, twice. */
const greets: BodyClip = {
  name: 'Greet',
  seconds: 1.5,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: still(HIPS),
    back: places([[0, [0, 0, 0]], [0.25, [-2, 4, 3]], [0.7, [-2, 4, 3]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.2, [-5, 0, 0]], [0.36, [9, 0, 0]], [0.52, [-2, 0, 0]], [1, [0, 0, 0]]]),
    hands: [
      hand(0, [{ at: 0 }]),
      hand(1, [
        { at: 0 },
        ...([[0.22, 0.4, 0.1], [0.34, 0.45, 0.42], [0.46, 0.36, -0.12], [0.58, 0.45, 0.42], [0.7, 0.38, 0]] as const).map(([at, x, tip]) => ({ at, to: [x, 1.45, 0.2] as Vec3, fingers: [tip, 0.95, 0.12] as Vec3, palm: [0.1, -0.1, 1] as Vec3, elbow: [0.8, -1, -0.3] as Vec3 })),
        { at: 1 },
      ]),
    ],
    feet: PLANTED,
  }),
};

/** Something changes hands: the right one goes out, palm up, and comes back. */
const handsOver: BodyClip = {
  name: 'Hand over',
  seconds: 1.4,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: still(HIPS),
    back: places([[0, [0, 0, 0]], [0.35, [11, 9, 0]], [0.62, [10, 8, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.35, [-3, -7, 0]], [0.55, [6, -7, 0]], [1, [0, 0, 0]]]),
    hands: [
      hand(0, [{ at: 0 }]),
      hand(1, [{ at: 0 }, { at: 0.2, to: [0.24, 1.04, 0.3], fingers: [-0.1, 0, 1], palm: [-0.4, 0.9, 0], elbow: [0.6, -0.8, -0.6] }, ...[0.38, 0.6].map((at) => ({ at, to: [0.13, 1.14, 0.53] as Vec3, fingers: [-0.05, 0.05, 1] as Vec3, palm: [-0.15, 1, 0] as Vec3, elbow: [0.6, -1, -0.2] as Vec3 })), { at: 0.8, to: [0.22, 1.02, 0.3], fingers: [-0.1, -0.1, 1], palm: [-0.7, 0.7, 0], elbow: [0.6, -0.8, -0.6] }, { at: 1 }]),
    ],
    feet: PLANTED,
  }),
};

/** Those of the street, then these. */
export const CLIPS: readonly BodyClip[] = [...STREET, sits, sitsDown, getsUp, works, shops, looks, sweeps, lights, carries, cowers, starts, greets, handsOver];
