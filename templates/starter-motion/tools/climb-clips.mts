/**
 * The moves with the hands of the motion starter's character, as clips a
 * matching state plays from: nobody has recorded them, so they are set by
 * hand. Most are the climbing starter's, told where they go: the way of the
 * character's object is on the file's `root` bone, which is how the matching
 * knows a leap to the left from one up. Three kinds are only here, because
 * only a matching finds the moment for them: round a corner, the catch of an
 * edge, and how a body swings to rest after that.
 *
 * +Z is the way it faces, into the wall, +X its left; in the hang's space the
 * edge is at height 0 and the wall's face at z = 0 (`starter-climb/tools/clips.mts`).
 */
import type { MatchUse } from '@thirdlight/project-model';

import { mix, rotate, sub, yawTurn, type Vec3 } from './math.mts';
import type { Body, Foot, Hand } from '../../starter-climb/tools/body.mts';
import type { BodyClip, Way } from '../../starter-climb/tools/clip-file.mts';
import { CLIPS, footOnWall, HANG, hang, HANG_ELBOW, held, HOLD, LEDGE_SPEED, onWall, OVER_EDGE, SHIMMY_M, WALL_SPEED, wallClimb } from '../../starter-climb/tools/clips.mts';
import { numbers, places, still, type Track } from '../../starter-climb/tools/keys.mts';
import { eased, flipped, side } from '../../starter-climb/tools/poses.mts';

/** A clip and what the matching uses it for. */
export interface Move {
  readonly clip: BodyClip;
  readonly use: MatchUse;
}

const RAD = Math.PI / 180;
const NOWHERE: Track<Vec3> = still([0, 0, 0]);

/** The climbing starter's clip of that name, its object taken along `way`. */
function goes(name: string, way: Track<Vec3>): BodyClip {
  const clip = CLIPS.find((c) => c.name === name);
  if (clip === undefined) throw new Error(`the climbing starter has no clip "${name}"`);
  return { ...clip, way: (t) => ({ at: way(t), yaw: 0 }) };
}
/** Evenly to `to`; as something thrown that has no way up left at the end; and the way the clip's own space was made for. */
const evenly = (to: Vec3): Track<Vec3> => (t) => [to[0] * t, to[1] * t, to[2] * t];
const thrown = (to: Vec3): Track<Vec3> => (t) => [to[0] * t, to[1] * (1 - (1 - t) ** 2), to[2] * t];
const own = (name: string): BodyClip => {
  const { origin } = CLIPS.find((c) => c.name === name)!;
  return goes(name, (t) => sub(origin(t), origin(0)));
};

// ---- the catch, and coming to rest --------------------------------------------------------

/** The hanging body at rest; its places are the edge's, `held` makes them the ones its own object sees. */
const HUNG = hang.body(0);
const plus = (a: Vec3, x: number, y: number, z: number): Vec3 => [a[0] + x, a[1] + y, a[2] + z];

/** How a body at rest is moved while it swings: its hips and its feet (m), and how far it nods and leans (degrees). */
interface Swing {
  readonly hips: Vec3;
  readonly feet: Vec3;
  /** The toes come up as the soles meet the wall, and the knees go apart (0–1): there is no room before them. */
  readonly toes: number;
  readonly apart: number;
  readonly nod: number;
  readonly lean: number;
}

function swung(s: Swing): Body {
  const foot = (f: Foot, late: number): Foot => ({ ...f, at: plus(held(f.at), s.feet[0], s.feet[1] - late * Math.abs(s.feet[2]), s.feet[2]), turn: [f.turn[0] + s.toes, f.turn[1], f.turn[2] - s.lean], knee: mix(f.knee, [3 * f.knee[0], 0.15, 0.25], s.apart) });
  return {
    hips: plus(held(HUNG.hips), ...s.hips),
    pelvis: [HUNG.pelvis[0] + s.nod, 0, s.lean],
    back: [HUNG.back[0] - 0.4 * s.nod, 0, -0.7 * s.lean],
    head: [HUNG.head[0] - 0.5 * s.nod, 0, -0.3 * s.lean],
    hands: [0, 1].map((i): Hand => ({ ...HUNG.hands[i]!, at: held(HUNG.hands[i]!.at) })) as [Hand, Hand],
    feet: [foot(HUNG.feet[0], 0.06), foot(HUNG.feet[1], 0)],
  };
}

/** The legs come in under the edge, the soles meet the wall and push off it, and the body hangs still. */
const INWARD: Track<Swing> = (() => {
  const hips = places([[0, [0, 0.05, -0.09]], [0.1, [0, -0.01, -0.03]], [0.19, [0, 0.03, -0.05]], [0.36, [0, 0.02, -0.04]], [0.56, [0, 0, -0.025]], [0.8, [0, 0, 0.008]], [1, [0, 0, 0]]]);
  const feet = places([[0, [0, 0.12, -0.34]], [0.09, [0, 0.03, -0.06]], [0.18, [0, 0.24, 0.17]], [0.26, [0, 0.25, 0.17]], [0.42, [0, 0.07, 0.03]], [0.58, [0, 0.01, -0.07]], [0.8, [0, 0, 0.03]], [1, [0, 0, 0]]]);
  const toes = numbers([[0, 22], [0.08, 0], [0.18, -52], [0.26, -48], [0.42, -8], [0.6, 6], [1, 0]]);
  const nod = numbers([[0, 20], [0.1, 2], [0.2, -12], [0.36, -4], [0.58, 5], [0.8, -2], [1, 0]]);
  const apart = numbers([[0, 0], [0.08, 0], [0.18, 1], [0.26, 1], [0.42, 0.3], [0.6, 0], [1, 0]]);
  return (t) => ({ hips: hips(t), feet: feet(t), toes: toes(t), apart: apart(t), nod: nod(t), lean: 0 });
})();
const SETTLE_S = 1.5;
const settle: BodyClip = { name: 'Settle', seconds: SETTLE_S, loop: false, origin: NOWHERE, body: (t) => swung(INWARD(t)), way: still({ at: [0, 0, 0], yaw: 0 }) };

/** From the air to an edge: the arms are up, and the legs are behind when the hands close. */
const reaches: BodyClip = {
  name: 'Catch',
  seconds: 0.2,
  loop: false,
  origin: NOWHERE,
  way: (t) => ({ at: [0, 0.05 * t, 0.2 * t], yaw: 0 }),
  body: (t) => {
    const end = swung(INWARD(0));
    const k = eased(Math.min(1, t / 0.7));
    const from = (a: Vec3, b: Vec3): Vec3 => mix(a, b, k);
    return {
      hips: from([0, 0.03, -0.02], end.hips),
      pelvis: from([4, 0, 0], end.pelvis),
      back: from([-2, 0, 0], end.back),
      head: from([-24, 0, 0], end.head),
      hands: ([0, 1] as const).map((i): Hand => ({ at: from(side(i, [0.27, 0.98, 0.22]), end.hands[i].at), fingers: from([0, 1, 0.35], OVER_EDGE.fingers), palm: from([0, -0.35, 1], OVER_EDGE.palm), elbow: side(i, HANG_ELBOW) })) as [Hand, Hand],
      feet: ([0, 1] as const).map((i): Foot => ({ ...end.feet[i], at: from(side(i, [0.11, -0.74 - 0.06 * i, -0.16]), end.feet[i].at), turn: from([50, side(i, [6, 0, 0])[0], 0], end.feet[i].turn) })) as [Foot, Foot],
    };
  },
};

/** Who came from below takes hold at the highest point, the legs behind: the hang after it is a little lower, and the body sinks into the arms. */
const HIGHEST: Swing = { hips: [0, 0.06, 0.01], feet: [0, 0.06, -0.08], toes: 0, apart: 0, nod: 4, lean: 0 };
/** A clip that ends hanging, but at the highest point. */
const endsHigh = (clip: BodyClip): BodyClip => ({
  ...clip,
  body: (t) => {
    const b = clip.body(t);
    const k = eased(Math.max(0, (t - 0.5) / 0.5));
    const by = (a: Vec3, to: Vec3): Vec3 => plus(a, to[0] * k, to[1] * k, to[2] * k);
    return {
      ...b,
      hips: by(b.hips, HIGHEST.hips),
      pelvis: plus(b.pelvis, HIGHEST.nod * k, 0, 0),
      back: plus(b.back, -0.4 * HIGHEST.nod * k, 0, 0),
      head: plus(b.head, -0.5 * HIGHEST.nod * k, 0, 0),
      feet: b.feet.map((f): Foot => ({ ...f, at: by(f.at, HIGHEST.feet) })) as [Foot, Foot],
    };
  },
});

/** After a leap to the left the legs go on that way, and come back. */
const SWING_S = 1.6;
const settleLeft: BodyClip = {
  name: 'Settle left',
  seconds: SWING_S,
  loop: false,
  origin: NOWHERE,
  way: still({ at: [0, 0, 0], yaw: 0 }),
  body: (t) => {
    const s = t * SWING_S;
    const at = (late: number): number => (s < late ? 0 : Math.sin((2 * Math.PI * (s - late)) / 0.95) * Math.exp(-2.4 * (s - late)) * (1 - eased(t)));
    return swung({ hips: [0.09 * at(0), 0.02 * Math.abs(at(0)), 0], feet: [0.48 * at(0.05), 0.12 * Math.abs(at(0.05)), 0], toes: 0, apart: 0, nod: 0, lean: -13 * at(0.02) });
  },
};

// ---- round a corner ----------------------------------------------------------------------

/**
 * The engine's way round a corner (`packages/runtime/src/parkour-holds.ts`):
 * along to where the leading hand finds no hold any more, round the corner at
 * the distance the body keeps from the wall, and on to a little behind it. It
 * turns evenly all the while. Round an inner one it only turns.
 */
const TO_CORNER = 0.25;
const OFF_WALL = -HANG[2];
const BEHIND = 0.28;
const BEND = (OFF_WALL * Math.PI) / 2;
const ROUND_M = TO_CORNER + BEND + BEHIND;

function outerWay(t: number): Way {
  const s = t * ROUND_M;
  const yaw = -90 * t * RAD;
  if (s < TO_CORNER) return { at: [s, 0, 0], yaw };
  if (s > TO_CORNER + BEND) return { at: [TO_CORNER + OFF_WALL, 0, OFF_WALL + s - TO_CORNER - BEND], yaw };
  const a = (s - TO_CORNER) / OFF_WALL;
  return { at: [TO_CORNER + OFF_WALL * Math.sin(a), 0, OFF_WALL * (1 - Math.cos(a))], yaw };
}

/** A hand's or a foot's place `along` a hold that goes round the corner (0 at the corner; before it below), as the first wall has it: `y` high and `off` the wall. */
interface Hold { readonly along: number; readonly y: number; readonly off: number; readonly up?: number }

/** Where that is from the character's object, and how far the wall there is turned from the way the object faces (radians). */
function around(h: Hold, way: Way, inner: boolean): { at: Vec3; turned: number } {
  // The corner from where the object starts, and where on the walls the hold is. Between two holds it goes round the edge.
  const corner: Vec3 = inner ? [OFF_WALL, 0, OFF_WALL] : [TO_CORNER, 0, OFF_WALL];
  const bend = inner ? 90 * RAD : -90 * RAD;
  const k = Math.max(0, Math.min(1, h.along / 0.06 + 0.5));
  const turned = bend * k;
  const on: Vec3 = rotate(yawTurn(turned), [h.along, 0, -h.off]);
  const start: Vec3 = [corner[0] + on[0], h.y, corner[2] + on[2]];
  return { at: rotate(yawTurn(-way.yaw), sub(start, way.at)), turned: turned - way.yaw };
}

/** A hand on an edge that is `along` from the corner; `lift`: it is on its way to the next hold. */
function handRound(s: 0 | 1, along: number, lift: number, way: Way, inner: boolean): Hand {
  const { at, turned } = around({ along, y: HOLD[1] - HANG[1] + 0.09 * lift, off: -HOLD[2] + 0.05 * lift }, way, inner);
  const turn = yawTurn(turned);
  return { at, fingers: rotate(turn, OVER_EDGE.fingers), palm: rotate(turn, OVER_EDGE.palm), elbow: side(s, HANG_ELBOW) };
}

/** Where a hand is that goes from hold to hold, and how far it is off them (0–1). */
function fromHoldToHold(keys: readonly (readonly [from: number, to: number, at: number])[], start: number): (t: number) => { along: number; lift: number } {
  return (t) => {
    let along = start;
    for (const [from, to, at] of keys) {
      if (t >= to) along = at;
      else if (t > from) {
        const k = (t - from) / (to - from);
        return { along: along + (at - along) * eased(k), lift: Math.sin(Math.PI * k) };
      }
    }
    return { along, lift: 0 };
  };
}

/** Which way round, and what it holds on to: the edge it hangs from, or the wall it climbs. */
interface Corner { readonly inner: boolean; readonly on: 'edge' | 'wall' }

/** Where the middle of the body is before the corner and after it, along the hold from the corner. */
const from = ({ inner }: Corner): number => (inner ? -OFF_WALL : -TO_CORNER);
const into = ({ inner }: Corner): number => (inner ? OFF_WALL : BEHIND);
/** A limb `out` to its side goes round to where it is behind the corner; round an outer one it takes the holds between them on the way. */
const limb = (c: Corner, out: number, when: readonly (readonly [from: number, to: number, at?: number])[]): ReturnType<typeof fromHoldToHold> =>
  fromHoldToHold(when.map(([a, b, at]) => [a, b, at ?? into(c) + out]), Math.min(from(c) + out, out > 0 && !c.inner ? -0.02 : Infinity));

/** Hanging: the hands go round one after the other, and the legs trail behind. */
function hangsRound(c: Corner): Track<Body> {
  const left = limb(c, HOLD[0], c.inner ? [[0, 0.5]] : [[0.2, 0.4, 0.1], [0.6, 0.78]]);
  const right = limb(c, -HOLD[0], c.inner ? [[0.45, 0.95]] : [[0, 0.2, -0.14], [0.4, 0.58, 0.02], [0.8, 0.97]]);
  return (t) => {
    const way = wayRound(c)(t);
    const swing = Math.sin(Math.PI * t);
    const [l, r] = [left(t), right(t)];
    const trail = (c.inner ? -24 : 16) * swing;
    const pulled = (c.inner ? 0.03 : 0.11) * swing;
    return {
      hips: plus(held(HUNG.hips), 0, pulled, 0),
      pelvis: [HUNG.pelvis[0], 0.6 * trail, -5 * swing],
      back: [HUNG.back[0] + 4 * swing, -0.6 * trail, 5 * swing],
      head: [HUNG.head[0] + 4 * swing, (c.inner ? 30 : -24) * swing, 0],
      hands: [handRound(0, l.along, l.lift, way, c.inner), handRound(1, r.along, r.lift, way, c.inner)],
      feet: ([0, 1] as const).map((i): Foot => ({ ...HUNG.feet[i], at: plus(rotate(yawTurn(trail * RAD), held(HUNG.feet[i].at)), -0.1 * swing, 0.7 * pulled, 0), turn: plus(HUNG.feet[i].turn, 0, trail, 0) })) as [Foot, Foot],
    };
  };
}

/** Climbing: hands and feet go round in turn, a hand first. */
function climbsRound(c: Corner): Track<Body> {
  const hands = [
    limb(c, 0.27, c.inner ? [[0, 0.45]] : [[0.04, 0.28, 0.12], [0.55, 0.75]]),
    limb(c, -0.27, c.inner ? [[0.5, 0.95]] : [[0.28, 0.5, -0.05], [0.75, 0.97]]),
  ] as const;
  const feet = [
    limb(c, 0.17, c.inner ? [[0.2, 0.65]] : [[0.16, 0.4, 0.08], [0.6, 0.82]]),
    limb(c, -0.17, c.inner ? [[0.55, 1]] : [[0.38, 0.6, -0.07], [0.78, 1]]),
  ] as const;
  return (t) => {
    const way = wayRound(c)(t);
    const swing = Math.sin(Math.PI * t);
    const turn = (c.inner ? 1 : -1) * 14 * swing;
    return {
      hips: [0, 0, 0.03 - 0.03 * swing],
      pelvis: [5, turn, 0],
      back: [2, 0.6 * turn, 0],
      head: [-14, 2 * turn, 0],
      hands: ([0, 1] as const).map((i): Hand => {
        const { along, lift } = hands[i](t);
        const flat = onWall(i, 0, 0.68, 0.07 * lift);
        const { at, turned } = around({ along, y: flat.at[1], off: -flat.at[2] }, way, c.inner);
        return { ...flat, at, fingers: rotate(yawTurn(turned), flat.fingers), palm: rotate(yawTurn(turned), flat.palm) };
      }) as [Hand, Hand],
      feet: ([0, 1] as const).map((i): Foot => {
        const { along, lift } = feet[i](t);
        const flat = footOnWall(i, 0, -0.53, 0.09 * lift);
        const { at, turned } = around({ along, y: flat.at[1], off: -flat.at[2] }, way, c.inner);
        return { ...flat, at, turn: plus(flat.turn, 0, turned / RAD, 0) };
      }) as [Foot, Foot],
    };
  };
}

const wayRound = ({ inner }: Corner): Track<Way> => (inner ? (t) => ({ at: [0, 0, 0], yaw: 90 * t * RAD }) : outerWay);
const cornerLeft = (name: string, c: Corner): BodyClip => ({
  name,
  seconds: c.inner ? 0.25 : ROUND_M / (c.on === 'edge' ? LEDGE_SPEED : WALL_SPEED),
  loop: false,
  origin: NOWHERE,
  way: wayRound(c),
  body: (c.on === 'edge' ? hangsRound : climbsRound)(c),
});

// ---- all of them -------------------------------------------------------------------------

const both = (left: BodyClip, name: string): BodyClip[] => [left, flipped(left, name)];
const uses = (use: MatchUse, clips: readonly BodyClip[]): Move[] => clips.map((clip) => ({ clip, use }));

/** How far a round of climbing takes it slantwise (m), up and across. */
const SLANT = 0.6;
const climbs = (name: string, to: Vec3): BodyClip => goes(name, evenly(to));
const slants = (name: string, dy: 1 | -1): BodyClip => ({ ...wallClimb(name, 1, dy, SLANT), way: (t) => ({ at: [SLANT * t, dy * SLANT * t, 0], yaw: 0 }) });
const leapLeft = goes('Leap left', evenly([1.3, 0, 0]));

export const MOVES: readonly Move[] = [
  ...uses('hang', [goes('Hang', NOWHERE), settle, ...both(settleLeft, 'Settle right'), ...both(goes('Shimmy left', evenly([SHIMMY_M, 0, 0])), 'Shimmy right')]),
  ...uses('grab', [reaches]),
  ...uses('corner', [
    ...both(cornerLeft('Corner left', { inner: false, on: 'edge' }), 'Corner right'), ...both(cornerLeft('Inner corner left', { inner: true, on: 'edge' }), 'Inner corner right'),
    ...both(cornerLeft('Wall corner left', { inner: false, on: 'wall' }), 'Wall corner right'), ...both(cornerLeft('Wall inner corner left', { inner: true, on: 'wall' }), 'Wall inner corner right'),
  ]),
  ...uses('climbUp', [own('Pull up')]),
  ...uses('jumpUp', [endsHigh(goes('Jump up', thrown([0, 0.9, 0.35])))]),
  ...uses('leap', [endsHigh(goes('Leap up', thrown([0, 0.9, 0]))), ...both(leapLeft, 'Leap right')]),
  ...uses('wall', [
    goes('Wall', NOWHERE), climbs('Wall up', [0, 1, 0]), climbs('Wall down', [0, -1, 0]), ...both(climbs('Wall left', [0.6, 0, 0]), 'Wall right'),
    ...both(slants('Wall up left', 1), 'Wall up right'), ...both(slants('Wall down left', -1), 'Wall down right'),
  ]),
  ...uses('vault', [own('Vault')]),
];
