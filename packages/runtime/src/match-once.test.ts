/** What a character does besides going about, matched: jumps found in clips, holding on, and moves made once that go by the game. */
import { mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorMatchLike } from './animator';
import type { Steering } from './character-moves';
import type { ParkourWay } from './character-parkour';
import { MotionFrames } from './motion-frames';
import { MotionMatch } from './motion-match';
import { MotionPath, ON_FOOT, type Doing, type HandsDo } from './motion-path';
import { goOn, stepTo, type PathPoint } from './path-point';
import { RigPoser } from './rig-pose';
import { acrobatRef, acrobatRig, heldAt, STANDS, type AcrobatClip, type Moment } from './test-acrobat';

const DT = 1 / 60;
const ORIGIN: PathPoint = { x: 0, y: 0, z: 0, yaw: 0 };
/** The feet of somebody who runs (a stride a second and a half times), and the object under them. */
const strides = (t: number, speed: number): Moment => {
  const swing = Math.sin(3 * Math.PI * t) * 0.12 * speed;
  return { at: { z: speed * t }, feet: [[0.1, 0.08 + 0.1 * Math.max(0, Math.cos(3 * Math.PI * t)), swing], [-0.1, 0.08 + 0.1 * Math.max(0, -Math.cos(3 * Math.PI * t)), -swing]] };
};
/** A jump of half a second, 0.3 m high, in the middle of a clip of three seconds that goes on at `speed`. */
const JUMP = { from: 1.25, to: 1.75, rise: 0.3 };
const jump = (t: number, speed: number): Moment => {
  const u = (t - JUMP.from) / (JUMP.to - JUMP.from);
  const flies = u > 0 && u < 1;
  // It gathers itself before, and gives way after it.
  const low = flies ? 0 : 0.2 * Math.max(0, 1 - Math.abs(t - (u <= 0 ? 1 : 2)) / 0.25);
  const up = flies ? 4 * JUMP.rise * u * (1 - u) : 0;
  const tucked = flies ? 0.15 * Math.sin(Math.PI * u) + 0.12 : 0;
  const ran = strides(t, speed);
  const feet = flies || speed === 0 ? ([[0.1, 0.08 + up + tucked, 0], [-0.1, 0.08 + up + tucked, 0]] as const) : ran.feet!;
  return { at: { z: speed * t }, hips: [0, 0.95 + up - low, 0], feet };
};
const GOING: readonly AcrobatClip[] = [
  { name: 'Stand', duration: 1, moment: () => ({}) },
  { name: 'Run', duration: 2 / 3, moment: (t) => strides(t, 3) },
  { name: 'Hop', duration: 3, moment: (t) => jump(t, 0) },
  { name: 'RunJump', duration: 3, moment: (t) => jump(t, 3) },
];

/** The edge it holds, as it sees that while it hangs. */
const EDGE = { up: 2, ahead: 0.35 } as const;
const holding = (at: Partial<PathPoint>, edgeY: number, edgeZ: number): Moment['hands'] => [heldAt([0.25, edgeY, edgeZ], at), heldAt([-0.25, edgeY, edgeZ], at)];
/** Along an edge at 0.5 m/s to its right (`side` −1: to its left): each hand holds a spot for half of the clip. */
const shimmy = (side: number) => (t: number): Moment => {
  const x = -side * 0.5 * t;
  const hand = (i: number): readonly [number, number, number] => {
    const rest = i === 0 ? 0.25 : -0.25;
    // The first one holds until the middle, the second one from there on.
    const moves = i === 0 ? Math.max(0, t - 0.5) : Math.min(0.5, t);
    return heldAt([rest - side * moves, EDGE.up, EDGE.ahead], { x });
  };
  return { at: { x }, hands: [hand(0), hand(1)] };
};
const HOLDS: readonly AcrobatClip[] = [
  { name: 'Hang', duration: 1, use: 'hang', moment: () => ({ hands: holding({}, EDGE.up, EDGE.ahead) }) },
  { name: 'AlongRight', duration: 1, use: 'hang', moment: shimmy(1) },
  { name: 'AlongLeft', duration: 1, use: 'hang', moment: shimmy(-1) },
];

/** Up `up` metres, then in: the way of a climb onto a top. `u`: how much of it is done. */
const upAndIn = (up: number, u: number): Partial<PathPoint> => (u < 0.85 ? { y: (up * u) / 0.85 } : { y: up, z: (0.7 * (u - 0.85)) / 0.15 });
/** From a hang, or from the ground before something low; the hands stay on the edge. */
const climb = (name: string, up: number): AcrobatClip => ({
  name,
  duration: 1.2,
  use: 'climbUp',
  moment: (t) => {
    const at = upAndIn(up, t / 1.2);
    return { at, hands: holding(at, up, EDGE.ahead) };
  },
});
/** Over something 0.9 m high, 0.8 m to 1.4 m on, with one hand on it until it is past it. */
const overIt = (top: number, near: number, far: number, u: number): Partial<PathPoint> => {
  const z = u * (near + far);
  return { z, y: z < near ? (top * z) / near : z < far ? top : top * Math.max(0, 1 - (z - far) / near) };
};
const vault = (name: string, side: 0 | 1): AcrobatClip => ({
  name,
  duration: 0.8,
  use: 'vault',
  moment: (t) => {
    const at = overIt(0.9, 0.8, 1.4, t / 0.8);
    const hands = [...STANDS.hands] as [readonly [number, number, number], readonly [number, number, number]];
    if ((at.z ?? 0) < 1.4) hands[side] = heldAt([side === 0 ? 0.25 : -0.25, 0.9, 0.9], at);
    // The leg on the other side leads.
    return { at, hands, feet: side === 0 ? [[0.1, 0.08, -0.3], [-0.1, 0.3, 0.3]] : [[0.1, 0.3, 0.3], [-0.1, 0.08, -0.3]] };
  },
});
/** Seconds into it: the hand lets go at the far edge. */
const LETS_GO = (0.8 * 1.4) / 2.2 - DT;
const leap = (name: string, x: number, y: number): AcrobatClip => ({ name, duration: 0.5, use: 'leap', moment: (t) => ({ at: { x: x * 2 * t, y: y * 2 * t }, hands: holding({}, EDGE.up, EDGE.ahead) }) });
const MOVES: readonly AcrobatClip[] = [climb('PullUp', 2), climb('ClimbOnto', 0.9), vault('VaultLeft', 0), vault('VaultRight', 1), leap('LeapLeft', 1.5, 0), leap('LeapRight', -1.5, 0), leap('LeapUp', 0, 1)];
const ALL = [...GOING, ...HOLDS, ...MOVES];

const motionOf = (clips: readonly AcrobatClip[]): AnimatorMatchLike => ({ kind: 'match', clips: clips.map((c) => acrobatRef(c)) });
const poserOf = (clips: readonly AcrobatClip[], carrier: 'root' | 'hips' = 'root'): RigPoser => new RigPoser(acrobatRig(clips, carrier), 'acrobat');
function framesOf(clips: readonly AcrobatClip[], carrier: 'root' | 'hips' = 'root'): MotionFrames {
  const frames = MotionFrames.of(poserOf(clips, carrier), motionOf(clips));
  if (typeof frames === 'string') throw new Error(frames);
  return frames;
}

/** A character in the world, its matching, and what is drawn of it. */
function character(clips: readonly AcrobatClip[] = ALL, carrier: 'root' | 'hips' = 'root') {
  const poser = poserOf(clips, carrier);
  const path = new MotionPath();
  const at: PathPoint = { x: 4, y: 1, z: -2, yaw: 0.5 };
  path.move(at.x, at.z, at.yaw, 1, null, DT);
  const match = new MotionMatch(motionOf(clips), framesOf(clips, carrier), path);
  const seenClips: string[] = [];
  /** A step: it is at `to`, and does this, on its way straight on at `speed` (`by`: what else its steering is). */
  const step = (to: PathPoint, does: Doing = ON_FOOT, speed = 0, by: Partial<Steering> = {}): void => {
    Object.assign(at, to);
    const [vx, vz] = [Math.sin(at.yaw) * speed, Math.cos(at.yaw) * speed];
    path.move(at.x, at.z, at.yaw, 1, does.hands === null ? { vx, vz, toX: vx, toZ: vz, acceleration: 8, deceleration: 8, turn: 0, turnSpeed: 6, ...by } : null, DT);
    path.does = does;
    match.step(DT);
    const { clip } = match.now();
    if (seenClips[seenClips.length - 1] !== clip) seenClips.push(clip);
  };
  /** On along the ground. */
  const go = (seconds: number, speed: number): void => {
    for (let i = 0; i < Math.round(seconds / DT); i += 1) step(goOn(at, { ...ORIGIN, z: speed * DT }), ON_FOOT, speed);
  };
  /** Where a bone is drawn in the world. */
  const drawn = (bone: string): PathPoint => {
    const root = match.root();
    const m = poser.nodeMatrix(poser.nodeIndex(bone), { state: '', clips: match.clips(), placed: [{ node: root.node, translation: root.translation, rotation: root.rotation }] }, mat4());
    return goOn(at, { x: m[12]!, y: m[13]!, z: m[14]!, yaw: 0 });
  };
  return { at, match, step, go, drawn, seen: seenClips, now: () => match.now().clip };
}

/** A jump at `vy` m/s from where it is; `each` after every step in the air. */
function fly(c: ReturnType<typeof character>, vy: number, speed: number, each: (vy: number) => void = () => undefined): void {
  const floor = c.at.y;
  let v = vy;
  let y = floor;
  do {
    v -= 9.81 * DT;
    y = Math.max(floor, y + v * DT);
    c.step(goOn({ ...c.at, y: 0 }, { ...ORIGIN, y, z: speed * DT }), { ...ON_FOOT, grounded: y === floor, vy: v }, speed);
    if (y > floor) each(v);
  } while (y > floor);
}

const hands = (move: HandsDo['move'], extra: Partial<HandsDo> = {}): Doing => ({ grounded: false, vy: 0, stance: 'stand', hands: { move, progress: 1, along: 0, up: 0, way: null, ...extra } });

/** Make a move along `path` (as the character sees it at its start, which faces the way it does at the end) in `steps` steps. */
let moves = 0;
function make(c: ReturnType<typeof character>, move: HandsDo['move'], path: (u: number) => Partial<PathPoint>, steps: number, share: (u: number) => number, each: () => void = () => undefined): void {
  const from = { ...c.at };
  const place = (i: number): PathPoint => ({ ...ORIGIN, ...path(i / steps) });
  moves += 1;
  const whole = place(steps);
  const top = Math.max(...Array.from({ length: steps + 1 }, (_, i) => place(i).y));
  for (let i = 1; i < steps; i += 1) {
    const way: ParkourWay = { nr: moves, whole, top, seconds: steps * DT, gone: place(i) };
    c.step(goOn(from, place(i)), hands(move, { progress: share(i / steps), way }));
    each();
  }
  c.step(goOn(from, whole), hands('hang'));
}
const same = (u: number): number => u;

describe('a jump in a clip', () => {
  it('is found by its feet, and is for the air alone', () => {
    const frames = framesOf(GOING);
    const flights = frames.once('air').map((p) => ({ clip: frames.clips[p.clip]!.clip, from: p.from, to: p.to, top: p.top, way: p.way.z }));
    expect(flights.map((f) => f.clip)).toEqual(['Hop', 'RunJump']);
    for (const f of flights) {
      expect(f.from).toBeCloseTo(JUMP.from, 1);
      expect(f.to).toBeCloseTo(JUMP.to, 1);
      expect(f.top).toBeCloseTo(JUMP.rise, 1);
    }
    // From the last frame on the ground to the first one there again.
    expect(Math.abs(flights[1]!.way - 1.55)).toBeLessThan(0.1);
    // On its feet it plays on until it gathers itself for the jump, and from the landing on.
    const hop = frames.clips.findIndex((k) => k.clip === 'Hop');
    expect(frames.lasts(hop, 0.2)).toBeCloseTo(JUMP.from - 0.6 - 0.2, 1);
    expect(frames.lasts(hop, 1.5)).toBe(0);
    expect(frames.lasts(hop, JUMP.to + 0.05)).toBeCloseTo(3 - JUMP.to - 0.05, 1);
  });

  it('takes off, flies as long as the game does and lands where the clip does', () => {
    const c = character(GOING);
    c.go(1, 3);
    expect(c.now()).toBe('Run');
    const times: number[] = [];
    let high = 0;
    // A second in the air: twice as long as the clip's, and four times as high.
    fly(c, 4.9, 3, () => {
      expect(c.match.now()).toEqual({ use: 'air', clip: 'RunJump' });
      times.push(c.match.clips()[c.match.clips().length - 1]!.time);
      high = Math.max(high, Math.abs(c.drawn('hips').y - c.at.y - 0.95));
    });
    expect(times[0]).toBeCloseTo(JUMP.from, 1);
    expect(times[Math.round(times.length / 2)]).toBeCloseTo((JUMP.from + JUMP.to) / 2, 1);
    expect(times[times.length - 1]).toBeCloseTo(JUMP.to, 1);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    // The object rises by itself: the clip's own rise (0.3 m) is not added to it.
    expect(high).toBeLessThan(0.05);
    // On its feet again it gives way as the clip does there, and runs on.
    expect(c.match.now()).toEqual({ use: 'stand', clip: 'RunJump' });
    c.go(0.25, 3);
    expect(c.drawn('hips').y - c.at.y).toBeLessThan(0.85);
    c.go(1.5, 3);
    expect(c.now()).toBe('Run');
  });

  it('is picked by where it goes: up on the spot, or on at a run', () => {
    const c = character(GOING);
    c.go(0.5, 0);
    fly(c, 4, 0);
    expect(c.seen).toEqual(['Stand', 'Hop']);
    c.go(2.5, 0);
    expect(c.now()).toBe('Stand');
  });

  it('begins at its highest point off an edge, and not at all down a step', () => {
    const c = character(GOING);
    c.go(1, 3);
    const falls = (steps: number): void => {
      let y = c.at.y;
      for (let i = 1; i <= steps; i += 1) {
        y -= 9.81 * i * DT * DT;
        c.step(goOn({ ...c.at, y: 0 }, { ...ORIGIN, y, z: 3 * DT }), { ...ON_FOOT, grounded: false, vy: -9.81 * i * DT }, 3);
      }
    };
    falls(5);
    expect(c.match.now()).toEqual({ use: 'stand', clip: 'Run' });
    c.go(0.5, 3);
    expect(c.now()).toBe('Run');
    falls(12);
    expect(c.match.now()).toEqual({ use: 'air', clip: 'RunJump' });
    const [first] = c.match.clips().slice(-1);
    expect(first!.time).toBeGreaterThan(1.5);
    // It holds the end of the clip for as long as it falls.
    falls(60);
    expect(c.match.clips()).toHaveLength(1);
    expect(c.match.clips()[0]!.time).toBeCloseTo(JUMP.to, 1);
  });
});

describe('a push', () => {
  /** Thrown to its left at 3 m/s it catches itself within 1 m, and is upright again after a while. */
  const caught = (t: number): number => 3 * Math.min(t, 2 / 3) - (4.5 * Math.min(t, 2 / 3) ** 2) / 2;
  /** Its feet hold their ground and follow one after the other. */
  const steps = (t: number): Moment['feet'] => {
    const by = (from: number): number => Math.min(1, Math.max(0, (t - from) / 0.25));
    const [left, right] = [by(0.1), by(0.35)];
    return [heldAt([0.1 + left, 0.08 + 0.1 * Math.sin(Math.PI * left), 0], { x: caught(t) }), heldAt([right - 0.1, 0.08 + 0.1 * Math.sin(Math.PI * right), 0], { x: caught(t) })];
  };
  const reel: AcrobatClip = { name: 'Reel', duration: 1.6, use: 'pushed', moment: (t) => ({ at: { x: caught(t) }, hips: [0, 0.95 - 0.1 * Math.sin((Math.PI * Math.min(t, 1.4)) / 1.4), 0], feet: steps(t) }) };
  const aside: AcrobatClip = { name: 'Aside', duration: 1.6, moment: (t) => ({ at: { x: caught(t) }, feet: steps(t) }) };
  /** It goes a metre to its left like that, and stands. */
  const goes = (c: ReturnType<typeof character>, pushed: boolean): void => {
    const from = { ...c.at };
    for (let i = 1; i <= 120; i += 1) {
      const [t, x] = [i * DT, 3 - 4.5 * i * DT];
      const v = goOn({ ...ORIGIN, yaw: from.yaw }, { ...ORIGIN, x: Math.max(0, x) });
      c.step(goOn(from, { ...ORIGIN, x: caught(t) }), ON_FOOT, 0, { vx: v.x, vz: v.z, deceleration: 4.5, ...(x > 0.4 && pushed ? { pushed } : {}) });
    }
  };

  it('is what begins the clips for it: they catch themselves in them, and stand', () => {
    const c = character([...GOING, reel]);
    c.go(0.5, 0);
    goes(c, true);
    expect(c.seen.slice(0, 2)).toEqual(['Stand', 'Reel']);
    expect(c.now()).toBe('Stand');
    expect(c.match.apart().distance).toBeLessThan(0.05);
  });

  it('is not had by who goes that way by themselves', () => {
    const c = character([...GOING, reel, aside]);
    c.go(0.5, 0);
    goes(c, false);
    expect(c.seen).toContain('Aside');
    expect(c.seen).not.toContain('Reel');
    // Without a clip for it a push is shown by what goes that way.
    const none = character([...GOING, aside]);
    none.go(0.5, 0);
    goes(none, true);
    expect(none.seen).toContain('Aside');
  });
});

describe('holding on', () => {
  it('moves along with the clip that goes the same way, as fast as the object, its hands on their holds', () => {
    const c = character();
    for (let i = 0; i < 30; i += 1) c.step(c.at, hands('hang'));
    expect(c.now()).toBe('Hang');
    expect(c.drawn('hand_L').y - c.at.y).toBeCloseTo(EDGE.up, 2);
    // Twice as fast as the clip was made: the hand that holds stays where it is.
    let [slid, held] = [0, 0];
    let last: PathPoint | null = null;
    for (let i = 0; i < 120; i += 1) {
      c.step(goOn(c.at, { ...ORIGIN, x: -1 * DT }), hands('hang', { along: 1 }));
      const [part] = c.match.clips().slice(-1);
      const now = c.drawn('hand_L');
      const holds = c.match.clips().length === 1 && part!.time < 0.45;
      if (holds && last !== null) {
        slid = Math.max(slid, Math.hypot(now.x - last.x, now.z - last.z));
        held += 1;
      }
      last = holds ? now : null;
    }
    expect(c.seen.slice(-1)).toEqual(['AlongRight']);
    expect(held).toBeGreaterThan(20);
    expect(slid).toBeLessThan(0.001);
    for (let i = 0; i < 30; i += 1) c.step(goOn(c.at, { ...ORIGIN, x: 1 * DT }), hands('hang', { along: -1 }));
    expect(c.now()).toBe('AlongLeft');
    for (let i = 0; i < 30; i += 1) c.step(c.at, hands('hang'));
    expect(c.now()).toBe('Hang');
  });
});

describe('a move made once', () => {
  /** How far the hands are drawn from the edge at most, from when the move has faded in until they let go (at most this far through). */
  const offEdge = (c: ReturnType<typeof character>, up: number, lets: number): number => {
    const from = { ...c.at };
    const edge = goOn(from, { ...ORIGIN, y: up, z: EDGE.ahead });
    let off = 0;
    let steps = 0;
    make(c, 'climbUp', (u) => upAndIn(up, u), 54, same, () => {
      steps += 1;
      if (steps < 14 || steps / 54 > lets) return;
      for (const [bone, x] of [['hand_L', 0.25], ['hand_R', -0.25]] as const) {
        const hand = stepTo({ ...edge, yaw: from.yaw }, c.drawn(bone));
        off = Math.max(off, Math.hypot(hand.x - x, hand.y, hand.z));
      }
    });
    return off;
  };

  it('keeps its hands on the edge at any height, with the clip that is made for one about as high', () => {
    for (const carrier of ['root', 'hips'] as const) {
      for (const [up, clip] of [[2, 'PullUp'], [1.7, 'PullUp'], [0.9, 'ClimbOnto'], [0.6, 'ClimbOnto']] as const) {
        const c = character(ALL, carrier);
        for (let i = 0; i < 20; i += 1) c.step(c.at, hands('hang'));
        expect(offEdge(c, up, 0.95), `${carrier} ${up}`).toBeLessThan(0.03);
        expect(c.seen, `${carrier} ${up}`).toContain(clip);
      }
    }
  });

  it('goes over an obstacle with a hand on it, whichever leg leads, and runs on', () => {
    for (const [top, depth] of [[0.9, 0.6], [0.7, 0.6], [0.9, 1.1]] as const) {
      const c = character();
      c.go(1, 3);
      const from = { ...c.at };
      let off = 0;
      let on = 0;
      make(c, 'vault', (u) => overIt(top, 0.8, 0.8 + depth, u), 40, same, () => {
        const hand = stepTo(from, c.drawn(c.now() === 'VaultLeft' ? 'hand_L' : 'hand_R'));
        // From when it is over the top until the clip lets go.
        const [part] = c.match.clips().slice(-1);
        if (stepTo(from, c.at).z < 0.8 || part!.time > LETS_GO) return;
        on += 1;
        off = Math.max(off, Math.abs(hand.y - top));
      });
      expect(on).toBeGreaterThan(8);
      expect(off, `${top} ${depth}`).toBeLessThan(0.02);
      expect(c.seen.some((name) => name.startsWith('Vault'))).toBe(true);
    }
  });

  it('plays on evenly over something of another shape, where the nearest place on its own way leaps, and ends with the move', () => {
    for (const [top, near, far] of [[0.5, 0.4, 1.2], [0.9, 0.3, 0.9]] as const) {
      const c = character();
      c.go(1, 3);
      const played: number[] = [];
      make(c, 'vault', (u) => overIt(top, near, far, u), 30, same, () => played.push(c.match.clips().slice(-1)[0]!.time));
      const steps = played.slice(1).map((t, i) => t - played[i]!);
      // 0.8 s of the clip in 30 steps.
      expect(Math.max(...steps), `${top} m high`).toBeLessThan((3 * 0.8) / 30);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
      expect(played[played.length - 1]).toBeGreaterThan(0.7);
    }
  });

  it('is picked by the way it goes, and another one of its kind begins anew', () => {
    const c = character();
    for (let i = 0; i < 20; i += 1) c.step(c.at, hands('hang'));
    const leaps = (x: number, y: number): void => make(c, 'leap', (u) => ({ x: x * u, y: y * u }), 20, same);
    leaps(1.4, 0);
    leaps(-1.8, 0.2);
    leaps(0, 1.3);
    expect(c.seen.filter((name) => name.startsWith('Leap'))).toEqual(['LeapLeft', 'LeapRight', 'LeapUp']);
    // It hangs from the next hold.
    for (let i = 0; i < 20; i += 1) c.step(c.at, hands('hang'));
    expect(c.match.now()).toEqual({ use: 'hang', clip: 'Hang' });
    expect(c.drawn('hand_L').y - c.at.y).toBeCloseTo(EDGE.up, 2);
  });

  it('is shown by the nearest thing there is a clip for', () => {
    const c = character([...GOING, ...HOLDS]);
    make(c, 'grab', (u) => ({ y: 0.2 * u }), 10, same);
    expect(c.match.now().use).toBe('hang');
    make(c, 'climbUp', (u) => upAndIn(2, u), 54, same);
    expect(c.seen).toContain('Hop');
    // Whoever has clips for their feet only goes on with those.
    const feet = character(GOING.slice(0, 2));
    make(feet, 'vault', (u) => overIt(0.9, 0.8, 1.4, u), 40, same);
    fly(feet, 4, 0);
    expect(feet.match.now().use).toBe('stand');
  });
});
