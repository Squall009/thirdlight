/**
 * How a figure with a rifle moves: the guards, and the player as its shadow
 * shows it. Each move says where the hips, the feet and the rifle are at a
 * few times; the hands are wherever the rifle has its grip and its fore-end,
 * so a rifle that hangs on the right hand lies in the left one too.
 *
 * The floor is at height 0, +Z the way the figure faces, +X to its left.
 */
import type { Body, Foot, Hand } from '../../starter-climb/tools/body.mts';
import { turnOf } from '../../starter-climb/tools/body.mts';
import type { BodyClip } from '../../starter-climb/tools/clip-file.mts';
import { numbers, places, still, type Track } from '../../starter-climb/tools/keys.mts';
import { add, rotate, type Vec3 } from '../../starter-motion/tools/math.mts';

/** Where the character's object is: its middle, standing. */
const ORIGIN: Track<Vec3> = still([0, 0.9, 0]);

/** The rifle: where its trigger is, and how it is turned (degrees: muzzle down, to the left, rolled to the right). */
interface Held {
  readonly at: Vec3;
  readonly turn: Vec3;
}
/** A hand on the rifle, in the rifle's own space, and which way its elbow points. */
const GRIP: Hand = { at: [-0.03, -0.045, -0.125], fingers: [0.12, -0.12, 1], palm: [1, 0, -0.12], elbow: [-0.7, -1, -0.25] };
const FORE: Hand = { at: [0.055, -0.045, 0.13], fingers: [-0.5, 0.2, 0.85], palm: [-0.3, 1, -0.05], elbow: [0.35, -1, 0.1] };

function on({ at, turn }: Held, hand: Hand, elbow: Vec3 = hand.elbow): Hand {
  const q = turnOf(turn);
  return { at: add(at, rotate(q, hand.at)), fingers: rotate(q, hand.fingers), palm: rotate(q, hand.palm), elbow };
}

interface Frame {
  readonly hips: Vec3;
  readonly pelvis?: Vec3;
  readonly back?: Vec3;
  readonly head?: Vec3;
  readonly rifle: Held;
  /** The left hand, when it is not on the rifle. */
  readonly left?: Hand;
  readonly feet: readonly [Foot, Foot];
}
const NONE: Vec3 = [0, 0, 0];
const body = (f: Frame): Body => ({ hips: f.hips, pelvis: f.pelvis ?? NONE, back: f.back ?? NONE, head: f.head ?? NONE, hands: [f.left ?? on(f.rifle, FORE), on(f.rifle, GRIP)], feet: f.feet });
const move = (name: string, seconds: number, loop: boolean, at: Track<Frame>): BodyClip => ({ name, seconds, loop, origin: ORIGIN, body: (t) => body(at(t)) });

const wave = (t: number, by = 0): number => Math.sin(2 * Math.PI * (t + by));

/** How high an ankle is over the ground its foot stands on. */
const ANKLE = 0.09;
const STANDS: Frame['feet'] = [
  { at: [0.11, ANKLE, 0.08], turn: [0, 8, 0], toes: 0, knee: [0.1, 0, 1] },
  { at: [-0.12, ANKLE, -0.06], turn: [0, -18, 0], toes: 0, knee: [-0.2, 0, 1] },
];

const shifted = (h: Held, by: Vec3, turned: Vec3 = NONE): Held => ({ at: add(h.at, by), turn: add(h.turn, turned) });

// ---- the upper half, over any way of standing and walking ------------------------------------

/** Ready: across the chest, the muzzle down and to the left. */
const CARRIED: Held = { at: [-0.1, 1.17, 0.24], turn: [34, 42, 0] };
/** At the shoulder: the eye looks along it. */
export const AIMED: Held = { at: [-0.065, 1.5, 0.35], turn: [0, 0, 0] };
const READY = { hips: [0, 0.94, 0] as Vec3, back: [5, -14, 0] as Vec3, head: [-3, 14, 0] as Vec3, feet: STANDS };
const AIMING = { hips: [0, 0.93, 0] as Vec3, back: [8, -36, 0] as Vec3, head: [10, 36, 11] as Vec3, feet: STANDS };

const carry = move('Carry', 2.4, true, (t) => ({ ...READY, back: [5 + 0.8 * wave(t), -14, 0], rifle: shifted(CARRIED, [0, 0.006 * wave(t, -0.1), 0], [0.8 * wave(t, 0.2), 0, 0]) }));
const aim = move('Aim', 2, true, (t) => ({ ...AIMING, back: [8 + 0.4 * wave(t), -36, 0], rifle: shifted(AIMED, [0, 0.003 * wave(t, -0.1), 0]) }));

/** A round leaves: the shoulder takes it, and the muzzle climbs a little. */
const push = numbers([[0, 0], [0.18, 1], [0.5, 0.35], [1, 0]]);
const fire = move('Fire', 0.14, false, (t) => ({ ...AIMING, back: [8 - 2.2 * push(t), -36, 0], rifle: shifted(AIMED, [0, 0.004 * push(t), -0.022 * push(t)], [-1.6 * push(t), 0, 0]) }));

/** It is hit: the chest goes back and round, the rifle along with it, and both come back. */
const jolt = numbers([[0, 0], [0.2, 1], [0.45, 0.55], [1, 0]]);
const hit = move('Hit', 0.42, false, (t) => ({
  ...READY,
  back: [5 - 20 * jolt(t), -14 - 18 * jolt(t), 6 * jolt(t)],
  head: [-3 + 14 * jolt(t), 14 + 8 * jolt(t), 5 * jolt(t)],
  rifle: shifted(CARRIED, [-0.05 * jolt(t), 0.1 * jolt(t), -0.02 * jolt(t)], [-18 * jolt(t), -14 * jolt(t), 0]),
}));

/** Another magazine: the left hand takes the empty one down, gets a full one from the belt and brings it up. */
const TILTED: Held = { at: [-0.09, 1.28, 0.27], turn: [-18, 24, -28] };
const WELL: Vec3 = [0.02, -0.12, 0.085];
const BELT: Vec3 = [0.23, 0.98, 0.08];
const UP = { fingers: [-0.35, 0.8, 0.45] as Vec3, palm: [-0.85, -0.25, 0.1] as Vec3 };
const reload = move('Reload', 2.1, false, (t) => {
  const there = numbers([[0, 0], [0.14, 1], [0.84, 1], [1, 0]])(t);
  const rifle: Held = { at: places([[0, CARRIED.at], [1, TILTED.at]])(there), turn: places([[0, CARRIED.turn], [1, TILTED.turn]])(there) };
  const fore = on(rifle, FORE);
  const well = on(rifle, { at: WELL, fingers: UP.fingers, palm: UP.palm, elbow: [0.7, -1, -0.1] });
  const belt: Hand = { at: BELT, fingers: [-0.2, -1, 0.1], palm: [-1, 0, 0], elbow: [0.6, -0.4, -1] };
  const way: readonly (readonly [number, Hand])[] = [[0, fore], [0.17, well], [0.24, well], [0.44, belt], [0.54, belt], [0.72, well], [0.8, well], [1, fore]];
  const track = (pick: (h: Hand) => Vec3): Vec3 => places(way.map(([at, h]) => [at, pick(h)] as const))(t);
  return { ...READY, back: [7, -14, 0], head: [-3 + 14 * there, 14 + 8 * there, 0], rifle, left: { at: track((h) => h.at), fingers: track((h) => h.fingers), palm: track((h) => h.palm), elbow: track((h) => h.elbow) } };
});

// ---- the whole body --------------------------------------------------------------------------

/** On one knee behind something: the left foot flat, the right one on its toes. */
const KNEELS: Frame['feet'] = [
  { at: [0.15, ANKLE, 0.24], turn: [0, 10, 0], toes: 0, knee: [0.18, 0.6, 1] },
  { at: [-0.14, 0.16, -0.36], turn: [58, -6, 0], toes: 48, knee: [-0.25, -0.2, 1] },
];
const crouch = move('Crouch', 2.4, true, (t) => ({ hips: [0, 0.5 + 0.004 * wave(t), -0.08], pelvis: [4, 0, 0], back: [8, -14, 0], head: [-6, 14, 0], feet: KNEELS, rifle: { at: [-0.1, 0.74, 0.2], turn: [20, 42, 0] } }));

/** Metres one round of steps takes it along, and how fast it goes there as the clip is played (m/s). */
const STRIDE = 1.1;
export const CROUCHED_SPEED = 1.5;
/** A foot that stands while the body goes past it and then swings to the next step: how far ahead it is, and how high (0–1). */
function pace(t: number, stands: number): { readonly along: number; readonly air: number } {
  const u = t - Math.floor(t);
  if (u < stands) return { along: STRIDE * (stands / 2 - u), air: 0 };
  const k = (u - stands) / (1 - stands);
  return { along: STRIDE * stands * (k * k * (3 - 2 * k) - 0.5), air: Math.sin(Math.PI * k) };
}
const crouchWalk = move('Crouch walk', STRIDE / CROUCHED_SPEED, true, (t) => {
  const [l, r] = [pace(t, 0.58), pace(t + 0.5, 0.58)];
  const foot = (f: { along: number; air: number }, x: number): Foot => ({ at: [x, ANKLE + 0.11 * f.air + 0.12 * Math.max(0, -f.along - 0.12), f.along + 0.02], turn: [f.along < 0 ? -f.along * 110 : 14 * f.air, x * 40, 0], toes: f.along < 0 ? -f.along * 90 : 0, knee: [x * 1.6, 0.2, 1] });
  return { hips: [0.02 * wave(t, -0.05), 0.66 + 0.014 * wave(2 * t, 0.12), -0.1], pelvis: [14, 6 * wave(t, 0.25), 2 * wave(t)], back: [14, -14 - 9 * wave(t, 0.25), 0], head: [-24, 14 + 3 * wave(t, 0.25), 0], feet: [foot(l, 0.12), foot(r, -0.12)], rifle: { at: [-0.1, 0.9 + 0.012 * wave(2 * t), 0.36], turn: [30, 42, 0] } };
});

/** Lying: the head is over the character's object, the legs lie behind. */
const FLAT = 0.16;
const LYING = { pelvis: [84, 0, 0] as Vec3, back: [-22, 0, 0] as Vec3, head: [-52, 0, 0] as Vec3 };
const LAID: Held = { at: [-0.1, 0.27, 0.31], turn: [2, 4, 0] };
const LAID_HIPS: Vec3 = [0, FLAT, -0.58];
/** The legs behind, the insteps on the ground, the toes outwards; `left`, `right`: how far that knee is drawn up (0–1). */
const legs = (left: number, right: number): Frame['feet'] => [
  { at: [0.2 + 0.1 * left, 0.08, -1.4 + 0.34 * left], turn: [158, -26, 0], toes: 0, knee: [0.6 + 1.2 * left, -0.6 + 0.4 * left, 0.2] },
  { at: [-0.2 - 0.1 * right, 0.08, -1.4 + 0.34 * right], turn: [158, 26, 0], toes: 0, knee: [-0.6 - 1.2 * right, -0.6 + 0.4 * right, 0.2] },
];
const prone = move('Prone', 2.6, true, (t) => ({ ...LYING, hips: LAID_HIPS, back: [-22 + 0.7 * wave(t), 0, 0], rifle: LAID, feet: legs(0, 0) }));

const CRAWLED_M = 0.7;
export const CRAWLED_SPEED = 0.8;
const crawl = move('Crawl', CRAWLED_M / CRAWLED_SPEED, true, (t) => {
  // Opposite elbow and knee: one side pulls while the other reaches ahead.
  const w = wave(t);
  const [left, right] = [0.5 + 0.5 * w, 0.5 - 0.5 * w];
  return {
    pelvis: [84, 5 * w, 9 * w], back: [-20, -7 * w, -8 * w], head: [-52, 0, 0],
    hips: add(LAID_HIPS, [0.03 * w, 0.012 * wave(2 * t, 0.1), 0]),
    rifle: { at: [-0.12 + 0.02 * w, 0.24 + 0.012 * wave(2 * t), 0.27 - 0.07 * w], turn: [-4, 14 + 6 * w, 10] },
    feet: legs(left, right),
  };
});

/** It shuts down: the knees give, it sinks onto its heels, and the head and the arms hang. */
const AT_REST = 0.72;
const down = move('Shut down', 1.3, false, (t) => {
  const u = Math.min(1, t / AT_REST);
  const at = <T extends Vec3>(...keys: (readonly [number, T])[]): Vec3 => places(keys)(u);
  const settle = t > AT_REST ? Math.exp(-(t - AT_REST) * 14) * Math.sin((t - AT_REST) * 40) : 0;
  return {
    hips: at([0, [0, 0.94, 0]], [0.2, [0, 0.9, 0.02]], [0.55, [0, 0.52, -0.06]], [0.8, [0, 0.31, -0.2]], [1, [0, 0.28, -0.24]]),
    pelvis: at([0, [0, 0, 0]], [0.5, [10, 0, 0]], [1, [14, 0, 2]]),
    back: add(at([0, [5, -14, 0]], [0.2, [-6, -8, 0]], [0.6, [14, -4, 2]], [1, [46, 0, 5]]), [3 * settle, 0, 0]),
    head: add(at([0, [-3, 14, 0]], [0.25, [-12, 6, 0]], [0.6, [8, 0, 2]], [1, [38, 0, 6]]), [6 * settle, 0, 0]),
    rifle: { at: at([0, CARRIED.at], [0.3, [-0.12, 1.12, 0.26]], [0.65, [-0.2, 0.6, 0.24]], [1, [-0.27, 0.17, 0.2]]), turn: at([0, CARRIED.turn], [0.4, [20, 36, 0]], [1, [12, 12, -70]]) },
    left: {
      at: at([0, on(CARRIED, FORE).at], [0.25, [0.12, 1.0, 0.3]], [0.65, [0.27, 0.55, 0.16]], [1, [0.29, 0.13, 0.12]]),
      fingers: at([0, on(CARRIED, FORE).fingers], [0.3, [0.2, -0.6, 0.6]], [1, [0.1, -0.35, 1]]),
      palm: at([0, on(CARRIED, FORE).palm], [0.4, [-0.9, -0.2, 0]], [1, [-0.5, -1, -0.2]]),
      elbow: [0.7, -0.3, -0.7],
    },
    feet: [
      { at: at([0, STANDS[0].at], [0.35, [0.12, 0.13, 0]], [0.7, [0.13, 0.13, -0.42]], [1, [0.13, 0.07, -0.47]]), turn: at([0, STANDS[0].turn], [0.35, [36, 6, 0]], [0.7, [72, 4, 0]], [1, [162, 0, 0]]), toes: numbers([[0, 0], [0.4, 36], [1, 0]])(u), knee: [0.2, -0.1, 1] },
      { at: at([0, STANDS[1].at], [0.35, [-0.13, 0.13, -0.12]], [0.7, [-0.14, 0.13, -0.44]], [1, [-0.14, 0.07, -0.49]]), turn: at([0, STANDS[1].turn], [0.35, [40, -8, 0]], [0.7, [76, -4, 0]], [1, [162, 0, 0]]), toes: numbers([[0, 0], [0.4, 36], [1, 0]])(u), knee: [-0.25, -0.1, 1] },
    ],
  };
});

/** The figure as it aims, for whoever has to know where the rifle lies in its hand. */
export const AIMING_BODY = { body: body({ ...AIMING, rifle: AIMED }), origin: ORIGIN(0) };

export const FIGURE: readonly BodyClip[] = [carry, aim, fire, hit, reload, crouch, crouchWalk, prone, crawl, down];
