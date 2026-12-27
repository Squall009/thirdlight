/**
 * What people in the street do besides walking and catching themselves: how
 * they stand about, what they say to a bump, and how the player shoves
 * somebody. And how somebody staggers, by where a bump sends them, for an
 * animator with a state for each way: the street's people are matched and
 * need none, the motion starter shows both.
 *
 * The ground is at height 0, +Z is the way they face and +X their left. In a
 * stagger the game moves the character's object; a foot that stands goes back
 * past the body in the clip, as fast as the body goes on.
 */
import type { Foot, Hand } from '../../starter-climb/tools/body.mts';
import type { BodyClip } from '../../starter-climb/tools/clip-file.mts';
import { numbers, places, still, type Keys, type Track } from '../../starter-climb/tools/keys.mts';
import { bodyOf, flipped, side, wave } from '../../starter-climb/tools/poses.mts';
import type { Vec3 } from '../../starter-motion/tools/math.mts';

/** Where the character's object is: half its height over the ground. */
export const ORIGIN: Track<Vec3> = still([0, 0.9, 0]);
/** How it stands at rest: its hips, a wrist and an ankle on the left. */
export const HIPS: Vec3 = [0, 0.945, 0];
const WRIST: Vec3 = [0.29, 0.9, 0.04];
const ANKLE: Vec3 = [0.1, 0.085, -0.02];
const HANGS = { fingers: [0.2, -0.96, 0.16] as Vec3, palm: [-1, -0.1, 0.1] as Vec3, elbow: [0.35, 0, -1] as Vec3 };

export type SideOf = 0 | 1;

/** A hand's way from rest and back to it: places and turns on the left side, mirrored for the right hand. */
export function hand(s: SideOf, keys: readonly { at: number; to?: Vec3; fingers?: Vec3; palm?: Vec3; elbow?: Vec3 }[], around = false): Track<Hand> {
  const all = <K extends 'to' | 'fingers' | 'palm' | 'elbow'>(k: K, rest: Vec3): Track<Vec3> => places(keys.map((key) => [key.at, key[k] ?? rest] as const), around);
  const [at, fingers, palm, elbow] = [all('to', WRIST), all('fingers', HANGS.fingers), all('palm', HANGS.palm), all('elbow', HANGS.elbow)];
  return (t) => ({ at: side(s, at(t)), fingers: side(s, fingers(t)), palm: side(s, palm(t)), elbow: side(s, elbow(t)) });
}

/** m: from the ankle to the ball of the foot, which stays on the ground while the heel lifts. */
const BALL = 0.12;

/**
 * A foot's steps: where it is (left of its own side, up, ahead of where it stands at rest) and how its toes point
 * down (degrees), by time.
 */
export function foot(s: SideOf, keys: Keys<Vec3>, toes: Keys<number> = [[0, 0]], out = 8): Track<Foot> {
  const at = places(keys);
  const down = numbers(toes);
  return (t) => {
    const [x, y, z] = at(t);
    const d = down(t);
    const heel = BALL * Math.max(0, Math.sin((d * Math.PI) / 180));
    return { at: side(s, [ANKLE[0] + x, ANKLE[1] + y + heel, ANKLE[2] + z]), turn: [d, s === 0 ? out : -out, 0], toes: Math.max(0, d) * 0.6, knee: side(s, [0.15, 0, 1]) };
  };
}

const from = (at: Vec3, by: Vec3): Vec3 => [at[0] + by[0], at[1] + by[1], at[2] + by[2]];
const hips = (keys: Keys<Vec3>): Track<Vec3> => places(keys.map(([at, by]) => [at, from(HIPS, by)] as const));

// ---- staggers ----------------------------------------------------------------------------

/** Pushed at the chest: the arms fly up, and three quick steps back find the balance again. */
const back: BodyClip = {
  name: 'Stagger back',
  seconds: 0.95,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, [0, 0, 0]], [0.12, [0, -0.02, -0.05]], [0.32, [0.03, -0.085, -0.04]], [0.55, [-0.03, -0.07, 0.02]], [0.78, [0, -0.02, 0]], [1, [0, 0, 0]]]),
    pelvis: places([[0, [0, 0, 0]], [0.14, [-7, 4, 0]], [0.4, [-2, -8, 2]], [0.62, [7, 6, -2]], [1, [0, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.12, [-14, -6, 0]], [0.38, [-3, 9, 0]], [0.62, [14, -5, 0]], [0.85, [4, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.12, [17, 0, 0]], [0.36, [2, 4, 0]], [0.62, [-12, 0, 0]], [1, [0, 0, 0]]]),
    hands: [
      hand(0, [{ at: 0 }, { at: 0.16, to: [0.4, 1.18, 0.4], fingers: [0.2, 0.3, 0.9], palm: [-0.3, -0.9, 0.2], elbow: [0.8, -0.6, -0.3] }, { at: 0.36, to: [0.66, 1.36, 0.12], fingers: [0.8, 0.55, 0.15], palm: [0, -0.5, 0.85], elbow: [0.5, -0.8, -0.5] }, { at: 0.6, to: [0.56, 1.1, 0.14], fingers: [0.75, -0.1, 0.5], palm: [-0.1, -1, 0], elbow: [0.6, -0.5, -0.8] }, { at: 0.84, to: [0.34, 0.94, 0.1] }, { at: 1 }]),
      hand(1, [{ at: 0 }, { at: 0.2, to: [0.38, 1.3, 0.38], fingers: [0.1, 0.5, 0.8], palm: [-0.2, -0.8, 0.5], elbow: [0.8, -0.6, -0.3] }, { at: 0.42, to: [0.62, 1.44, -0.02], fingers: [0.7, 0.7, 0], palm: [0, -0.3, 0.9], elbow: [0.5, -0.8, -0.5] }, { at: 0.66, to: [0.6, 1.06, 0.02], fingers: [0.8, -0.3, 0.4], palm: [-0.1, -1, 0], elbow: [0.6, -0.5, -0.8] }, { at: 0.88, to: [0.33, 0.93, 0.08] }, { at: 1 }]),
    ],
    feet: [
      foot(0, [[0, [0, 0, 0]], [0.28, [0.02, 0, 0.36]], [0.4, [0.05, 0.11, 0]], [0.5, [0.05, 0, -0.34]], [0.8, [0.01, 0, -0.02]], [1, [0, 0, 0]]], [[0, 0], [0.24, -8], [0.34, 10], [0.42, 26], [0.5, 20], [0.6, 0], [1, 0]]),
      foot(1, [[0, [0, 0, 0]], [0.1, [0, 0, 0.14]], [0.19, [0.04, 0.12, -0.14]], [0.28, [0.05, 0, -0.42]], [0.56, [0.04, 0, 0.12]], [0.67, [0.03, 0.07, -0.02]], [0.76, [0.01, 0, -0.1]], [1, [0, 0, 0]]], [[0, 0], [0.1, 6], [0.2, 26], [0.28, 24], [0.38, 0], [0.56, 0], [0.66, 14], [0.76, 6], [0.84, 0], [1, 0]]),
    ],
  }),
};

/** Pushed from behind: the head and arms stay back for a moment, then they run after their own chest. */
const forward: BodyClip = {
  name: 'Stagger forward',
  seconds: 0.95,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, [0, 0, 0]], [0.12, [0, -0.02, 0.05]], [0.35, [-0.03, -0.1, 0]], [0.6, [0.03, -0.07, -0.03]], [0.82, [0, -0.02, 0]], [1, [0, 0, 0]]]),
    pelvis: places([[0, [0, 0, 0]], [0.12, [-6, 0, 0]], [0.36, [12, 9, 0]], [0.6, [9, -8, 0]], [1, [0, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.12, [-12, 0, 0]], [0.36, [18, -12, 0]], [0.6, [12, 9, 0]], [0.85, [2, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.12, [-14, 0, 0]], [0.36, [-16, 3, 0]], [0.6, [-14, 0, 0]], [1, [0, 0, 0]]]),
    hands: [
      hand(0, [{ at: 0 }, { at: 0.13, to: [0.46, 1.02, -0.2], fingers: [0.6, -0.6, -0.4], palm: [-0.3, -0.6, 0.7], elbow: [0.6, 0, -1] }, { at: 0.36, to: [0.5, 1.12, 0.46], fingers: [0.35, 0.1, 0.9], palm: [-0.1, -1, 0.1], elbow: [0.9, -0.4, -0.4] }, { at: 0.6, to: [0.56, 1.06, 0.26], fingers: [0.6, -0.2, 0.7], palm: [-0.1, -1, 0], elbow: [0.9, -0.3, -0.6] }, { at: 0.85, to: [0.34, 0.94, 0.12] }, { at: 1 }]),
      hand(1, [{ at: 0 }, { at: 0.15, to: [0.44, 1.06, -0.24], fingers: [0.6, -0.5, -0.5], palm: [-0.3, -0.6, 0.7], elbow: [0.6, 0, -1] }, { at: 0.4, to: [0.4, 1.2, 0.5], fingers: [0.2, 0.2, 0.9], palm: [-0.1, -1, 0.2], elbow: [0.9, -0.4, -0.4] }, { at: 0.64, to: [0.6, 1.1, 0.12], fingers: [0.7, -0.2, 0.5], palm: [-0.1, -1, 0], elbow: [0.8, -0.3, -0.7] }, { at: 0.88, to: [0.33, 0.93, 0.1] }, { at: 1 }]),
    ],
    feet: [
      foot(0, [[0, [0, 0, 0]], [0.1, [0, 0, -0.14]], [0.19, [0.03, 0.13, 0.14]], [0.3, [0.04, 0, 0.46]], [0.56, [0.03, 0, -0.16]], [0.67, [0.02, 0.09, 0]], [0.77, [0.01, 0, 0.14]], [1, [0, 0, 0]]], [[0, 0], [0.1, 24], [0.2, 10], [0.29, -14], [0.36, 0], [0.5, 4], [0.58, 26], [0.68, 6], [0.77, -6], [0.84, 0], [1, 0]]),
      foot(1, [[0, [0, 0, 0]], [0.28, [0.02, 0, -0.38]], [0.4, [0.04, 0.12, 0]], [0.52, [0.05, 0, 0.36]], [0.82, [0.01, 0, 0.02]], [1, [0, 0, 0]]], [[0, 0], [0.18, 12], [0.3, 36], [0.41, 12], [0.51, -12], [0.58, 0], [1, 0]]),
    ],
  }),
};

/** Pushed to the left: a wide step out, the other foot after it, and one more. */
const left: BodyClip = {
  name: 'Stagger left',
  seconds: 0.95,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, [0, 0, 0]], [0.12, [-0.02, -0.02, 0]], [0.32, [0.02, -0.09, 0]], [0.58, [-0.03, -0.05, 0]], [0.8, [0.01, -0.015, 0]], [1, [0, 0, 0]]]),
    pelvis: places([[0, [0, 0, 0]], [0.14, [2, 8, -6]], [0.36, [3, 5, 3]], [0.62, [2, -4, 5]], [1, [0, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.12, [2, 12, -13]], [0.36, [6, 4, 6]], [0.62, [3, -4, 9]], [0.85, [0, 0, 2]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.12, [0, -6, 14]], [0.36, [0, 8, -4]], [0.62, [0, 6, -8]], [1, [0, 0, 0]]]),
    hands: [
      hand(0, [{ at: 0 }, { at: 0.14, to: [0.44, 1.04, 0.1], fingers: [0.7, -0.5, 0.3], palm: [-0.4, -0.8, 0.3], elbow: [0.5, 0, -1] }, { at: 0.34, to: [0.72, 1.16, 0.08], fingers: [0.95, 0.1, 0.2], palm: [0, -1, 0.1], elbow: [0.2, -0.6, -1] }, { at: 0.6, to: [0.52, 1.24, 0.24], fingers: [0.6, 0.5, 0.5], palm: [0, -0.8, 0.5], elbow: [0.8, -0.7, -0.4] }, { at: 0.86, to: [0.33, 0.94, 0.09] }, { at: 1 }]),
      hand(1, [{ at: 0 }, { at: 0.16, to: [0.5, 1.2, 0.16], fingers: [0.8, 0.4, 0.3], palm: [0, -0.8, 0.5], elbow: [0.6, -0.8, -0.6] }, { at: 0.36, to: [0.58, 1.5, 0.12], fingers: [0.6, 0.8, 0.1], palm: [0.2, -0.3, 0.9], elbow: [0.6, -0.8, -0.4] }, { at: 0.62, to: [0.6, 1.12, 0.14], fingers: [0.85, -0.2, 0.3], palm: [-0.1, -1, 0], elbow: [0.4, -0.5, -0.9] }, { at: 0.88, to: [0.33, 0.93, 0.08] }, { at: 1 }]),
    ],
    feet: [
      foot(0, [[0, [0, 0, 0]], [0.08, [-0.08, 0, 0]], [0.18, [0.14, 0.12, 0.02]], [0.29, [0.42, 0, 0.03]], [0.58, [-0.06, 0, 0.02]], [0.69, [0.07, 0.08, 0.01]], [0.79, [0.12, 0, 0]], [1, [0, 0, 0]]], [[0, 0], [0.08, 6], [0.18, 14], [0.28, 4], [0.36, 0], [0.58, 4], [0.69, 12], [0.79, 0], [1, 0]]),
      // The right foot comes after, and does not cross the left one.
      foot(1, [[0, [0, 0, 0]], [0.3, [0.36, 0, -0.03]], [0.42, [0.18, 0.1, -0.03]], [0.53, [-0.05, 0, -0.03]], [0.8, [0.1, 0, -0.01]], [0.88, [0.05, 0.03, 0]], [1, [0, 0, 0]]], [[0, 0], [0.22, 6], [0.32, 24], [0.43, 14], [0.53, 2], [0.6, 0], [1, 0]]),
    ],
  }),
};

// ---- standing about ----------------------------------------------------------------------

/**
 * The weight on one leg (`over`: 1 the left, -1 the right): the hips over it and higher on its side, the other knee
 * loose. The back bends the other way, so that the head stays over the foot that stands.
 */
export const stands = (over: 1 | -1): { hips: Track<Vec3>; pelvis: Track<Vec3>; feet: readonly [Track<Foot>, Track<Foot>] } => ({
  hips: (t) => from(HIPS, [over * (0.04 + 0.008 * wave(t)), -0.012 + 0.003 * wave(2 * t, 0.2), 0.01]),
  pelvis: (t) => [0, 4 * over, over * (3.5 + 0.6 * wave(t))],
  feet: [
    still({ at: from(ANKLE, [over > 0 ? 0 : 0.07, 0, over > 0 ? -0.01 : 0.06]), turn: [0, over > 0 ? 8 : 26, 0], toes: 0, knee: [over > 0 ? 0.12 : 0.45, 0, 1] }),
    still({ at: side(1, from(ANKLE, [over > 0 ? 0.07 : 0, 0, over > 0 ? 0.06 : -0.01])), turn: [0, over > 0 ? -26 : -8, 0], toes: 0, knee: side(1, [over > 0 ? 0.45 : 0.12, 0, 1]) }),
  ],
});

/** Tells a story with both hands. */
const talk: BodyClip = {
  name: 'Talk',
  seconds: 4.4,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    ...stands(-1),
    back: places([[0, [2, 0, 5]], [0.2, [4, -5, 5]], [0.45, [3, 4, 4]], [0.7, [5, -3, 6]], [1, [2, 0, 5]]], true),
    head: places([[0, [-1, 4, 0]], [0.12, [6, 2, 0]], [0.24, [-3, -8, 2]], [0.42, [3, 9, -2]], [0.6, [-2, 3, 0]], [0.72, [7, -4, 0]], [0.86, [-2, 2, 2]], [1, [-1, 4, 0]]], true),
    hands: [
      hand(0, [{ at: 0, to: [0.3, 0.96, 0.1] }, { at: 0.34, to: [0.32, 0.98, 0.14] }, { at: 0.46, to: [0.38, 1.18, 0.34], fingers: [0.35, 0.35, 0.85], palm: [-0.3, 0.9, 0.2], elbow: [0.7, -0.8, -0.5] }, { at: 0.55, to: [0.46, 1.14, 0.3], fingers: [0.55, 0.2, 0.8], palm: [-0.1, 1, 0], elbow: [0.7, -0.8, -0.5] }, { at: 0.64, to: [0.36, 1.2, 0.36], fingers: [0.3, 0.4, 0.85], palm: [-0.3, 0.9, 0.2], elbow: [0.7, -0.8, -0.5] }, { at: 0.8, to: [0.31, 0.97, 0.12] }, { at: 1, to: [0.3, 0.96, 0.1] }], true),
      hand(1, [{ at: 0, to: [0.3, 1.02, 0.2], fingers: [0.1, -0.2, 0.95], palm: [-1, 0.1, 0], elbow: [0.6, -0.7, -0.7] }, { at: 0.1, to: [0.3, 1.2, 0.36], fingers: [0.1, 0.5, 0.85], palm: [-0.8, 0.5, 0.2], elbow: [0.7, -0.8, -0.5] }, { at: 0.18, to: [0.4, 1.16, 0.34], fingers: [0.4, 0.3, 0.85], palm: [-0.3, 0.9, 0.1], elbow: [0.7, -0.8, -0.5] }, { at: 0.27, to: [0.28, 1.24, 0.36], fingers: [0, 0.55, 0.8], palm: [-0.9, 0.3, 0.2], elbow: [0.7, -0.8, -0.5] }, { at: 0.46, to: [0.34, 1.2, 0.36], fingers: [0.3, 0.4, 0.85], palm: [-0.3, 0.9, 0.2], elbow: [0.7, -0.8, -0.5] }, { at: 0.56, to: [0.46, 1.14, 0.28], fingers: [0.55, 0.2, 0.8], palm: [-0.1, 1, 0], elbow: [0.7, -0.8, -0.5] }, { at: 0.74, to: [0.28, 1.04, 0.24], fingers: [0.1, -0.1, 1], palm: [-1, 0.2, 0], elbow: [0.6, -0.7, -0.7] }, { at: 1, to: [0.3, 1.02, 0.2], fingers: [0.1, -0.2, 0.95], palm: [-1, 0.1, 0], elbow: [0.6, -0.7, -0.7] }], true),
    ],
  }),
};

/** Listens with folded arms, and nods. */
const listen: BodyClip = {
  name: 'Listen',
  seconds: 5,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    ...stands(1),
    back: (t) => [-3 + 0.8 * wave(2 * t), 0, -5 + 0.7 * wave(t)],
    head: places([[0, [2, 0, 1]], [0.16, [1, -5, 3]], [0.3, [9, -5, 2]], [0.36, [1, -4, 2]], [0.43, [8, -3, 2]], [0.5, [1, 0, 1]], [0.8, [2, 8, -1]], [1, [2, 0, 1]]], true),
    hands: [
      (t) => ({ at: [-0.07, 1.215 + 0.006 * wave(2 * t), 0.25], fingers: [-1, 0.12, -0.1], palm: [0, -0.15, -1], elbow: [0.9, -0.5, 0.2] }),
      (t) => ({ at: [0.05, 1.165 + 0.006 * wave(2 * t), 0.235], fingers: [1, 0.3, -0.25], palm: [0.1, -0.2, -1], elbow: [-0.9, -0.5, 0.2] }),
    ],
  }),
};

/** Waits with the hands on the hips, and looks up and down the street. */
const wait: BodyClip = {
  name: 'Wait',
  seconds: 6,
  loop: true,
  origin: ORIGIN,
  body: bodyOf({
    ...stands(1),
    back: places([[0, [-2, 0, -5]], [0.25, [-2, 9, -5]], [0.45, [-2, 9, -5]], [0.65, [-1, -9, -4]], [0.85, [-1, -9, -4]], [1, [-2, 0, -5]]], true),
    head: places([[0, [0, 0, 0]], [0.22, [-2, 42, 0]], [0.45, [-2, 44, 0]], [0.64, [-1, -40, 0]], [0.86, [-1, -42, 0]], [1, [0, 0, 0]]], true),
    hands: [0, 1].map((s): Track<Hand> => (t) => ({ at: side(s as SideOf, [0.215, 1.0 + 0.004 * wave(2 * t), 0.045]), fingers: side(s as SideOf, [-0.55, -0.35, 0.75]), palm: side(s as SideOf, [-0.75, 0.1, -0.5]), elbow: side(s as SideOf, [1, 0.1, -0.55]) })) as [Track<Hand>, Track<Hand>],
  }),
};

/** "What was that for?": the arms go out, palms up, and the head shakes. */
const complain: BodyClip = {
  name: 'Complain',
  seconds: 1.8,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, [0, 0, 0]], [0.2, [0, -0.01, 0.03]], [0.75, [0, -0.01, 0.03]], [1, [0, 0, 0]]]),
    pelvis: places([[0, [0, 0, 0]], [0.2, [3, 0, 0]], [0.75, [3, 0, 0]], [1, [0, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.18, [9, 0, 0]], [0.4, [6, 3, 0]], [0.6, [8, -3, 0]], [0.8, [5, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.18, [-8, 0, 0]], [0.3, [-6, 14, 0]], [0.42, [-6, -14, 0]], [0.54, [-6, 12, 0]], [0.66, [-6, -8, 0]], [0.8, [-3, 0, 0]], [1, [0, 0, 0]]]),
    hands: [0, 1].map((s) =>
      hand(s as SideOf, [{ at: 0 }, { at: 0.18, to: [0.5, 1.26, 0.3], fingers: [0.65, 0.35, 0.65], palm: [0, 1, -0.2], elbow: [0.6, -1, -0.4] }, { at: 0.36, to: [0.55, 1.18, 0.28], fingers: [0.7, 0.2, 0.65], palm: [0, 1, -0.1], elbow: [0.6, -1, -0.4] }, { at: 0.5, to: [0.5, 1.26, 0.3], fingers: [0.65, 0.35, 0.65], palm: [0, 1, -0.2], elbow: [0.6, -1, -0.4] }, { at: 0.72, to: [0.54, 1.17, 0.26], fingers: [0.7, 0.15, 0.65], palm: [0, 1, -0.1], elbow: [0.6, -1, -0.4] }, { at: 1 }]),
    ) as [Track<Hand>, Track<Hand>],
    feet: [foot(0, [[0, [0, 0, 0]]]), foot(1, [[0, [0, 0, 0]]])],
  }),
};

// ---- the player --------------------------------------------------------------------------

/** Both hands to the chest, and out. Only the upper body of it is played, over whatever the legs do. */
export const SHOVE: BodyClip = {
  name: 'Shove',
  seconds: 0.6,
  loop: false,
  origin: ORIGIN,
  body: bodyOf({
    hips: hips([[0, [0, 0, 0]], [0.45, [0, -0.02, 0.05]], [1, [0, 0, 0]]]),
    back: places([[0, [0, 0, 0]], [0.2, [-6, 0, 0]], [0.42, [16, 0, 0]], [0.6, [12, 0, 0]], [1, [0, 0, 0]]]),
    head: places([[0, [0, 0, 0]], [0.42, [-10, 0, 0]], [1, [0, 0, 0]]]),
    hands: [0, 1].map((s) =>
      hand(s as SideOf, [{ at: 0 }, { at: 0.2, to: [0.23, 1.28, 0.2], fingers: [-0.1, 0.9, 0.35], palm: [0, -0.35, 1], elbow: [0.8, -0.9, -0.5] }, { at: 0.42, to: [0.17, 1.33, 0.6], fingers: [-0.05, 0.9, 0.3], palm: [0, -0.2, 1], elbow: [0.9, -0.7, 0] }, { at: 0.58, to: [0.18, 1.31, 0.57], fingers: [-0.05, 0.9, 0.3], palm: [0, -0.2, 1], elbow: [0.9, -0.7, 0] }, { at: 0.8, to: [0.27, 1.02, 0.24], fingers: [0.1, -0.3, 0.9], palm: [-0.5, -0.8, 0.3], elbow: [0.6, -0.4, -0.8] }, { at: 1 }]),
    ) as [Track<Hand>, Track<Hand>],
    feet: [foot(0, [[0, [0, 0, 0]]]), foot(1, [[0, [0, 0, 0]]])],
  }),
};

/** By where they are sent. */
export const STAGGERS: readonly BodyClip[] = [back, forward, left, flipped(left, 'Stagger right')];
/** The ways to stand about, then the two that are asked for. */
export const CLIPS: readonly BodyClip[] = [talk, listen, wait, complain, SHOVE];
