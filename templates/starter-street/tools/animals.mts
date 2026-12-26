/**
 * The street's animals, a cow, a dog and a hen: made of tubes (`mesh.mts`),
 * all painted from one picture of hides.
 *
 * An animal stands on the ground at height 0 and looks along +Z, its middle
 * over the origin; +X is its left. It has two clips, one for standing about
 * and one for walking on, whose feet go back as fast as it goes forward at the
 * speed the animator plays it for.
 */
import { MADE_BY, Model, PAINTED, rings, type AnimalPose, type Bone, type Ring, type Row, type TubeLook } from './mesh.mts';
import { HIDE } from './pictures.mts';
import { eased, wave, wrap } from '../../starter-climb/tools/poses.mts';
import type { Vec3 } from '../../starter-motion/tools/math.mts';

const mirrored = (rows: readonly Row[]): Row[] => rows.map(([x, y, z, wide, high]) => [-x, y, z, wide, high]);

/** The same tube on the left and on the right (`bone` with the side's letter after it). */
function pair(m: Model, rows: readonly Row[], look: TubeLook, more?: (i: number, side: 'L' | 'R') => Partial<Ring>): void {
  for (const side of ['L', 'R'] as const) m.tube(rings(side === 'L' ? rows : mirrored(rows), (i) => more?.(i, side) ?? {}), { ...look, bone: look.bone?.replace('*', side) });
}

const eye = (x: number, y: number, z: number, r: number): Row[] => [[x - r, y, z, 0, 0], [x - 0.6 * r, y, z, 0.8 * r, 0.8 * r], [x, y, z, r, r], [x + 0.6 * r, y, z, 0.8 * r, 0.8 * r], [x + r, y, z, 0, 0]];

// ---- how a leg goes ----------------------------------------------------------------------

/** The part of a round a foot stands on the ground for. */
const STANDS = 0.64;
/** How far ahead a foot is (-1 back, 1 ahead) and how much it is lifted (0-1) at `t` of its round: it stands from ahead to back, evenly, and swings back ahead. */
function stride(t: number): { ahead: number; lift: number } {
  const u = wrap(t);
  if (u < STANDS) return { ahead: 1 - (2 * u) / STANDS, lift: 0 };
  const k = (u - STANDS) / (1 - STANDS);
  return { ahead: -1 + 2 * eased(k), lift: Math.sin(Math.PI * k) };
}
/** s: a round in which a foot that goes `step` m each way carries it at `speed` m/s. */
const roundOf = (step: number, speed: number): number => (2 * step) / STANDS / speed;
const DEG = 180 / Math.PI;

/** Where a leg starts, where it bends and which way the bend looks (1 ahead, -1 back); at rest the foot is on the ground under where it starts. */
interface Leg { readonly top: Vec3; readonly joint: Vec3; readonly looks: 1 | -1 }

/** How a leg's halves are turned (degrees about X) when its foot is `ahead` m and `up` m from where it stands, and where it starts is `down` m lower. */
function bent({ top, joint, looks }: Leg, ahead: number, up: number, down: number): readonly [upper: number, lower: number] {
  const [a, b] = [Math.hypot(top[1] - joint[1], top[2] - joint[2]), Math.hypot(joint[1], top[2] - joint[2])];
  const high = top[1] - down - up;
  const far = Math.min(Math.hypot(high, ahead), a + b);
  // Angles from straight down, forward.
  const upper = Math.atan2(ahead, high) + looks * Math.acos(Math.min(1, (a * a + far * far - b * b) / (2 * a * far)));
  const lower = Math.atan2(ahead - a * Math.sin(upper), high - a * Math.cos(upper));
  return [(Math.atan2(joint[2] - top[2], top[1] - joint[1]) - upper) * DEG, (Math.atan2(top[2] - joint[2], joint[1]) - lower) * DEG];
}

// ---- four legs ---------------------------------------------------------------------------

/** When each foot of a walking animal comes down, as shares of a round: the hind foot, then the fore one of the same side. */
const WALK = { hindL: 0, foreL: 0.25, hindR: 0.5, foreR: 0.75 } as const;
/** A trot's: the two across from each other together. */
const TROT = { hindL: 0, foreR: 0, hindR: 0.5, foreL: 0.5 } as const;

/** A step of four legs: each foot goes `step` m each way and is lifted by `lift` m, under a body that is as much lower as the legs need for it. */
function fourLegs(t: number, when: Readonly<Record<keyof typeof WALK, number>>, legs: { readonly fore: Leg; readonly hind: Leg }, step: number, lift: number): AnimalPose & { readonly up: number } {
  const down = Math.max(...[legs.fore, legs.hind].map(({ top }) => top[1] - Math.sqrt(top[1] ** 2 - step ** 2))) + 0.002;
  const turns: Record<string, Vec3> = {};
  for (const [leg, at] of Object.entries(when)) {
    const foot = stride(t - at);
    const [upper, lower] = bent(leg.startsWith('fore') ? legs.fore : legs.hind, step * foot.ahead, lift * foot.lift, down);
    turns[leg] = [upper, 0, 0];
    turns[`${leg}Low`] = [lower - upper, 0, 0];
  }
  return { turns, up: -down };
}

const quadruped = (at: { neck: Vec3; head: Vec3; tail: Vec3; body: Vec3 }, legs: { readonly fore: Leg; readonly hind: Leg }): Bone[] => [
  { name: 'body', parent: null, at: at.body },
  { name: 'neck', parent: 'body', at: at.neck },
  { name: 'head', parent: 'neck', at: at.head },
  { name: 'tail', parent: 'body', at: at.tail },
  ...(['L', 'R'] as const).flatMap((s): Bone[] => {
    const on = ([x, y, z]: Vec3): Vec3 => [s === 'L' ? x : -x, y, z];
    return [
      { name: `fore${s}`, parent: 'body', at: on(legs.fore.top) },
      { name: `fore${s}Low`, parent: `fore${s}`, at: on(legs.fore.joint) },
      { name: `hind${s}`, parent: 'body', at: on(legs.hind.top) },
      { name: `hind${s}Low`, parent: `hind${s}`, at: on(legs.hind.joint) },
    ];
  }),
];

/** Rings of a leg from the body down: the first belongs to the body in part, those from `low` on to the lower half, the one at the joint to both. */
const legJoints = (leg: string, joint: number) => (i: number, s: 'L' | 'R'): Partial<Ring> => (i === 0 ? { with: ['body', 0.5] } : i === joint ? { with: [`${leg}${s}Low`, 0.5] } : i > joint ? { bone: `${leg}${s}Low` } : {});

/** 2.3 m long and 1.5 m high, as heavy ones are. */
export function cow(): Uint8Array {
  const legs = { fore: { top: [0.17, 0.95, 0.42], joint: [0.17, 0.5, 0.44], looks: 1 }, hind: { top: [0.18, 0.95, -0.84], joint: [0.18, 0.5, -0.88], looks: -1 } } as const satisfies Record<string, Leg>;
  const m = new Model('Cow', quadruped({ body: [0, 1, 0], neck: [0, 1.12, 0.42], head: [0, 1.36, 0.74], tail: [0, 1.2, -1.1] }, legs));
  m.tube(rings([
    [0, 1.13, -1.13, 0.05, 0.07], [0, 1.09, -1.09, 0.17, 0.2], [0, 1.05, -0.99, 0.25, 0.31], [0, 1.01, -0.8, 0.31, 0.37], [0, 0.97, -0.46, 0.36, 0.4], [0, 0.95, -0.08, 0.38, 0.42], [0, 0.97, 0.26, 0.34, 0.4], [0, 1.02, 0.48, 0.27, 0.36], [0, 1.07, 0.64, 0.18, 0.26], [0, 1.1, 0.72, 0.08, 0.13],
  ]), { paint: HIDE.cow, bone: 'body', around: 20 });
  m.tube(rings([[0, 1.1, 0.38, 0.17, 0.26], [0, 1.2, 0.56, 0.135, 0.21], [0, 1.29, 0.7, 0.112, 0.16], [0, 1.35, 0.79, 0.1, 0.12]], (i) => [{ bone: 'body', with: ['neck', 0.3] as const }, {}, { with: ['head', 0.5] as const }, { bone: 'head' }][i]!), { paint: HIDE.cowHead, bone: 'neck' });
  m.tube(rings([[0, 1.44, 0.7, 0.05, 0.03], [0, 1.42, 0.75, 0.1, 0.09], [0, 1.37, 0.84, 0.118, 0.125], [0, 1.3, 0.94, 0.1, 0.112], [0, 1.235, 1.02, 0.083, 0.09]]), { paint: HIDE.cowHead, bone: 'head' });
  m.tube(rings([[0, 1.25, 1.0, 0.084, 0.088], [0, 1.205, 1.055, 0.09, 0.08], [0, 1.175, 1.1, 0.078, 0.06], [0, 1.165, 1.125, 0.03, 0.025]]), { paint: HIDE.pink, bone: 'head' });
  pair(m, [[0.06, 1.43, 0.71, 0.026, 0.026], [0.15, 1.46, 0.7, 0.024, 0.024], [0.22, 1.52, 0.72, 0.017, 0.017], [0.235, 1.6, 0.75, 0.004, 0.004]], { paint: HIDE.ivory, bone: 'head', around: 8 });
  pair(m, [[0.09, 1.38, 0.71, 0.02, 0.02], [0.17, 1.375, 0.69, 0.05, 0.022], [0.25, 1.35, 0.68, 0.045, 0.016], [0.3, 1.33, 0.68, 0.012, 0.006]], { paint: HIDE.dark, bone: 'head', around: 8 });
  pair(m, eye(0.105, 1.385, 0.88, 0.02), { paint: HIDE.dark, bone: 'head', around: 8 });
  pair(m, [[0.15, 1.0, 0.42, 0.11, 0.17], [0.165, 0.76, 0.42, 0.088, 0.105], [0.17, 0.5, 0.43, 0.062, 0.066], [0.17, 0.3, 0.42, 0.044, 0.046], [0.17, 0.1, 0.42, 0.05, 0.052]], { paint: HIDE.cowLeg, bone: 'fore*' }, legJoints('fore', 2));
  pair(m, [[0.15, 1.02, -0.8, 0.13, 0.23], [0.18, 0.78, -0.8, 0.105, 0.16], [0.18, 0.6, -0.84, 0.066, 0.085], [0.18, 0.5, -0.88, 0.055, 0.062], [0.18, 0.3, -0.86, 0.042, 0.046], [0.18, 0.1, -0.84, 0.05, 0.052]], { paint: HIDE.cowLeg, bone: 'hind*' }, legJoints('hind', 3));
  for (const [leg, x, z] of [['fore', 0.17, 0.43], ['hind', 0.18, -0.83]] as const) pair(m, [[x, 0.11, z - 0.01, 0.052, 0.054], [x, 0, z + 0.01, 0.062, 0.07]], { paint: HIDE.dark, bone: `${leg}*Low` });
  m.tube(rings([[0, 0.66, -0.72, 0.03, 0.03], [0, 0.63, -0.64, 0.13, 0.09], [0, 0.6, -0.5, 0.15, 0.11], [0, 0.62, -0.36, 0.1, 0.07], [0, 0.65, -0.28, 0.02, 0.02]]), { paint: HIDE.pink, bone: 'body' });
  m.tube(rings([[0, 1.2, -1.08, 0.035, 0.035], [0, 1.12, -1.15, 0.03, 0.03], [0, 0.85, -1.17, 0.018, 0.018], [0, 0.62, -1.16, 0.018, 0.018]]), { paint: HIDE.cowLeg, bone: 'tail', around: 8 });
  m.tube(rings([[0, 0.65, -1.16, 0.02, 0.02], [0, 0.55, -1.16, 0.036, 0.036], [0, 0.42, -1.16, 0.006, 0.006]]), { paint: HIDE.dark, bone: 'tail', around: 8 });
  const step = 0.3;
  return m.glb(PAINTED, MADE_BY, [
    // It chews, looks round and swats flies.
    { name: 'Idle', seconds: 6, pose: (t) => ({ up: 0.004 * wave(t), turns: { neck: [6 + 3 * wave(t), 9 * wave(t, 0.1), 0], head: [4 + 1.6 * wave(9 * t), 7 * wave(t, 0.05), 1.5 * wave(9 * t, 0.25)], tail: [6, 0, 16 * wave(4 * t) * Math.max(0, wave(t, 0.4))] } }) },
    { name: 'Walk', seconds: roundOf(step, 1), pose: (t): AnimalPose => {
      const { up, turns } = fourLegs(t, WALK, legs, step, 0.09);
      return { up, turns: { ...turns, neck: [4 + 4 * wave(2 * t, 0.2), 0, 0], head: [-2 - 2 * wave(2 * t, 0.2), 0, 0], tail: [8, 0, 9 * wave(t)] } };
    } },
  ]);
}

/** 1 m long and 0.7 m high. */
export function dog(): Uint8Array {
  const legs = { fore: { top: [0.075, 0.44, 0.17], joint: [0.075, 0.23, 0.155], looks: -1 }, hind: { top: [0.08, 0.44, -0.29], joint: [0.08, 0.2, -0.35], looks: -1 } } as const satisfies Record<string, Leg>;
  const m = new Model('Dog', quadruped({ body: [0, 0.46, 0], neck: [0, 0.52, 0.2], head: [0, 0.65, 0.31], tail: [0, 0.52, -0.38] }, legs));
  m.tube(rings([[0, 0.48, -0.42, 0.03, 0.04], [0, 0.47, -0.38, 0.085, 0.09], [0, 0.46, -0.27, 0.105, 0.115], [0, 0.455, -0.08, 0.1, 0.11], [0, 0.44, 0.1, 0.118, 0.145], [0, 0.46, 0.22, 0.1, 0.125], [0, 0.48, 0.29, 0.04, 0.06]]), { paint: HIDE.dog, bone: 'body', around: 16 });
  m.tube(rings([[0, 0.49, 0.17, 0.085, 0.11], [0, 0.57, 0.25, 0.07, 0.085], [0, 0.64, 0.31, 0.062, 0.07]], (i) => [{ bone: 'body', with: ['neck', 0.3] as const }, {}, { with: ['head', 0.6] as const }][i]!), { paint: HIDE.dogHead, bone: 'neck' });
  m.tube(rings([[0, 0.68, 0.24, 0.03, 0.03], [0, 0.68, 0.27, 0.07, 0.065], [0, 0.67, 0.34, 0.075, 0.07], [0, 0.65, 0.4, 0.05, 0.05], [0, 0.635, 0.47, 0.036, 0.038], [0, 0.63, 0.51, 0.026, 0.028]]), { paint: HIDE.dogHead, bone: 'head' });
  m.tube(rings([[0, 0.652, 0.5, 0.012, 0.01], [0, 0.65, 0.515, 0.018, 0.015], [0, 0.645, 0.53, 0.006, 0.006]]), { paint: HIDE.nose, bone: 'head', around: 8 });
  pair(m, eye(0.05, 0.69, 0.39, 0.011), { paint: HIDE.dark, bone: 'head', around: 8 });
  pair(m, [[0.05, 0.725, 0.28, 0.02, 0.012], [0.078, 0.72, 0.29, 0.034, 0.014], [0.098, 0.67, 0.3, 0.032, 0.012], [0.1, 0.61, 0.31, 0.01, 0.006]], { paint: HIDE.nose, bone: 'head', around: 8 });
  pair(m, [[0.07, 0.46, 0.17, 0.045, 0.07], [0.075, 0.34, 0.165, 0.036, 0.045], [0.075, 0.23, 0.17, 0.024, 0.027], [0.075, 0.06, 0.17, 0.021, 0.022]], { paint: HIDE.dogHead, bone: 'fore*' }, legJoints('fore', 2));
  pair(m, [[0.07, 0.47, -0.27, 0.05, 0.09], [0.08, 0.34, -0.28, 0.042, 0.062], [0.08, 0.2, -0.35, 0.021, 0.026], [0.08, 0.06, -0.33, 0.021, 0.022]], { paint: HIDE.dogHead, bone: 'hind*' }, legJoints('hind', 2));
  for (const [leg, x, z] of [['fore', 0.075, 0.19], ['hind', 0.08, -0.31]] as const) pair(m, [[x, 0.022, z - 0.045, 0.02, 0.016], [x, 0.024, z - 0.02, 0.028, 0.024], [x, 0.02, z + 0.02, 0.028, 0.02], [x, 0.015, z + 0.045, 0.012, 0.01]], { paint: HIDE.ivory, bone: `${leg}*Low`, around: 10 });
  m.tube(rings([[0, 0.52, -0.38, 0.024, 0.024], [0, 0.6, -0.45, 0.022, 0.022], [0, 0.7, -0.47, 0.016, 0.016], [0, 0.76, -0.45, 0.004, 0.004]]), { paint: HIDE.nose, bone: 'tail', around: 8 });
  const step = 0.2;
  return m.glb(PAINTED, MADE_BY, [
    { name: 'Idle', seconds: 3, pose: (t) => ({ up: 0.003 * wave(3 * t), turns: { neck: [-4 + 2 * wave(t), 10 * wave(t, 0.1), 0], head: [0, 12 * wave(t, 0.05), 5 * wave(t, 0.3)], tail: [0, 0, 26 * wave(9 * t) * (0.55 + 0.45 * wave(t))] } }) },
    { name: 'Trot', seconds: roundOf(step, 2), pose: (t): AnimalPose => {
      const { up, turns } = fourLegs(t, TROT, legs, step, 0.08);
      return { up, turns: { ...turns, neck: [-3 - 3 * wave(2 * t), 0, 0], tail: [-10, 0, 18 * wave(2 * t)] } };
    } },
  ]);
}

/** 0.4 m high. */
export function hen(): Uint8Array {
  const m = new Model('Hen', [
    { name: 'body', parent: null, at: [0, 0.2, 0] },
    { name: 'neck', parent: 'body', at: [0, 0.24, 0.08] },
    ...(['L', 'R'] as const).flatMap((s): Bone[] => [{ name: `leg${s}`, parent: 'body', at: [s === 'L' ? 0.035 : -0.035, 0.15, 0.01] }]),
  ]);
  m.tube(rings([[0, 0.33, -0.17, 0.004, 0.02], [0, 0.3, -0.14, 0.02, 0.05], [0, 0.25, -0.09, 0.055, 0.075], [0, 0.21, -0.02, 0.078, 0.085], [0, 0.2, 0.05, 0.072, 0.078], [0, 0.22, 0.1, 0.045, 0.055], [0, 0.23, 0.125, 0.01, 0.015]]), { paint: HIDE.hen, bone: 'body', around: 14 });
  m.tube(rings([[0, 0.23, 0.075, 0.045, 0.05], [0, 0.29, 0.1, 0.03, 0.032], [0, 0.34, 0.108, 0.024, 0.025], [0, 0.37, 0.115, 0.026, 0.028], [0, 0.392, 0.12, 0.012, 0.012]], (i) => (i === 0 ? { bone: 'body', with: ['neck', 0.4] } : {})), { paint: HIDE.hen, bone: 'neck', around: 12 });
  m.tube(rings([[0, 0.362, 0.135, 0.012, 0.012], [0, 0.358, 0.155, 0.008, 0.008], [0, 0.35, 0.172, 0.001, 0.001]]), { paint: HIDE.yellow, bone: 'neck', around: 8 });
  m.tube(rings([[0, 0.38, 0.085, 0.002, 0.004], [0, 0.4, 0.1, 0.006, 0.018], [0, 0.402, 0.12, 0.006, 0.02], [0, 0.39, 0.14, 0.003, 0.008]]), { paint: HIDE.red, bone: 'neck', around: 8 });
  m.tube(rings([[0, 0.345, 0.145, 0.006, 0.006], [0, 0.325, 0.145, 0.008, 0.01], [0, 0.31, 0.142, 0.002, 0.002]]), { paint: HIDE.red, bone: 'neck', around: 8 });
  pair(m, eye(0.023, 0.372, 0.125, 0.005), { paint: HIDE.dark, bone: 'neck', around: 6 });
  pair(m, [[0.066, 0.25, 0.06, 0.004, 0.01], [0.082, 0.235, 0.02, 0.014, 0.05], [0.074, 0.235, -0.06, 0.012, 0.045], [0.045, 0.25, -0.12, 0.004, 0.01]], { paint: HIDE.hen, bone: 'body', around: 10 });
  pair(m, [[0.035, 0.16, 0.01, 0.026, 0.03], [0.035, 0.115, 0.005, 0.011, 0.011], [0.035, 0.02, 0.005, 0.007, 0.007]], { paint: HIDE.yellow, bone: 'leg*', around: 8 });
  pair(m, [[0.035, 0.006, -0.025, 0.004, 0.004], [0.035, 0.009, 0.005, 0.012, 0.008], [0.035, 0.006, 0.05, 0.02, 0.004]], { paint: HIDE.yellow, bone: 'leg*', around: 8 });
  const leg = 0.15;
  const step = 0.075;
  return m.glb(PAINTED, MADE_BY, [
    // It pecks twice, then looks about.
    { name: 'Idle', seconds: 4, pose: (t) => {
      const peck = Math.max(0, Math.sin(Math.PI * Math.min(1, t / 0.55))) ** 0.6;
      const down = t < 0.55 ? peck * (88 + 16 * Math.cos(2 * Math.PI * 3 * (t / 0.55))) : 0;
      const looks = t > 0.6 ? 34 * Math.sign(Math.sin(2 * Math.PI * ((t - 0.6) / 0.4))) * eased(Math.min(1, 6 * Math.abs(Math.sin(2 * Math.PI * ((t - 0.6) / 0.4))))) : 0;
      return { turns: { body: [0.37 * down, 0, 0], neck: [0.68 * down, looks, 0], legL: [-0.37 * down, 0, 0], legR: [-0.37 * down, 0, 0] } };
    } },
    { name: 'Walk', seconds: roundOf(step, 0.5), pose: (t): AnimalPose => {
      const feet = [stride(t), stride(t + 0.5)] as const;
      // Its legs do not bend: it bobs over the foot it stands on, and the other one is drawn up behind.
      const under = Math.min(...feet.filter((f) => f.lift === 0).map((f) => Math.abs(f.ahead)));
      const [legL, legR] = feet.map((f): Vec3 => [-Math.asin((step * f.ahead) / leg) * DEG + 24 * f.lift, 0, 0]) as [Vec3, Vec3];
      // The head stays where it is while the body goes on, then catches up.
      return { up: Math.sqrt(leg ** 2 - (step * under) ** 2) - leg, turns: { neck: [11 * wave(2 * t, 0.15), 0, 0], legL, legR } };
    } },
  ]);
}
