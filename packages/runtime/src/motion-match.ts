/**
 * Motion matching: a character plays from a set of clips whatever frame goes
 * on best from how its body is and where it is going, and looks again
 * several times a second. Nobody draws the transitions: a start, a stop or a
 * turn is found in the clips when the path ahead bends that way.
 *
 * - **What it does** decides which clips it plays from: it goes about on its
 *   feet, holds on to an edge or a wall, or makes a move once (a jump, a
 *   vault, a leap; `match-once.ts`). When that changes, the next clip is taken
 *   from the pose the last one left the body in.
 * - **Looking.** Every tenth of a second, at once when somebody asks for
 *   something else, and before a clip ends, the frame is looked for that fits
 *   the body as it is now and the path ahead (`motion-frames.ts`,
 *   `motion-path.ts`). One that fits clearly better than going on is faded in.
 * - **Fading.** The clips stay clips: the pose lists each part that still
 *   shows with its time and weight, so the renderer mixes them like any
 *   other. The same clip may play at two times at once.
 * - **The root.** The object is moved by its controller, the clip by the
 *   actor's feet, and the two never agree exactly. On its feet the body goes
 *   where its clip takes it and is drawn toward the object while its feet
 *   move, never further from it than a limit: feet that stand hold their
 *   ground. Everywhere else it is where the object is. The root bone, which
 *   carries the clips, is placed there.
 * - **Playing faster or slower.** Clips played at twice their speed go twice
 *   as far in a second: the path ahead is looked for that much sooner on it.
 *   Hands that move along an edge keep their holds: such a clip goes exactly
 *   as fast as the object.
 *
 * Pure and deterministic, stepped with the simulation.
 */
import { smoothstep } from '@thirdlight/shared';
import { MATCH_BLEND } from '@thirdlight/project-model';

import type { AnimatorMatch, AnimatorMatchLike, AnimatorPoseClip } from './animator';
import { angleDelta } from './character-moves';
import { AHEAD_SIZE, BODY_SIZE, describeAhead, FEET_SPEED, HIPS_SPEED, MATCH_AHEAD, wantedFrame } from './frame-search';
import { AlongWay, fittest, InTheAir, type OncePlay } from './match-once';
import { goesOf, type Goes, type Use } from './motion-clips';
import type { MotionFrames } from './motion-frames';
import type { MotionPath } from './motion-path';
import { goOn, seen, stepTo, type PathPoint } from './path-point';

/** Seconds between two searches, and the steps where those are long: far from everybody who plays a few are made in a second. */
const EVERY = 0.1;
const EVERY_STEPS = 2;
/** Seconds before a clip's end the next one is looked for. */
const BEFORE_END = 0.25;
/** A found frame must be this much nearer (of the distance of going on, and in all) to be taken. */
const BETTER = 0.1;
/** A frame of the same clip this near to where it plays is where it plays (seconds). */
const SAME = 0.2;
/** The steering has changed when the velocity asked for differs by this much of the legs' length a second, or the facing by this many radians. */
const NEW_SPEED = 0.6;
const NEW_FACING = 0.35;
/** Parts that play at once at most. */
export const MATCH_PARTS = 4;
/** Below this many times their speed clips stand still: nothing is looked for. */
const FROZEN = 0.01;
/** The clips play at most this much slower or faster to keep up with the object, and those of somebody who holds on. */
const SLOWEST = 0.8;
const FASTEST = 1.25;
const HOLDS_SLOWEST = 0.2;
const HOLDS_FASTEST = 3;
/** Somebody who holds on moves from this speed on (of the legs' length a second). */
const HOLDS_MOVES = 0.1;
/** Seconds in which half the distance between body and object goes: on its feet, and anywhere else. */
const HALF = 0.12;
const HALF_HELD = 0.06;
/** The most the body is drawn, as a share of how far its clip moves it and turns it. */
const DRAWN = 0.5;
/** The body turns toward the object's facing by at most this many radians in a leg's length of way. */
const TURNED = 0.6;
/** How far the body may be from the object (of the legs' length, and radians). */
const LEASH = 0.25;
/** The same into a wall, or somebody who does not give way. */
const LEASH_AGAINST = 0.05;
const LEASH_TURN = 1;
/**
 * It has come to rest when it has stood for so many seconds, slower than this (of the legs' length a second). Where that is
 * further from the object than this (of the legs' length, and radians) it goes there, this fast, with small steps.
 */
const RESTS_AFTER = 0.25;
const STILL = 0.05;
const MISPLACED = 0.08;
const MISTURNED = 0.15;
const SETTLES = 0.4;
const SETTLES_TURN = 1.2;
/** A move made once has faded in after this much of it, but in no less than so many seconds. */
const FADED_AFTER = 0.4;
const FADES_IN = 0.08;
/** It jumps when it leaves the ground faster than this, or gets faster by so much in the air (of the legs' length a second); else it is in the air after so many seconds: a step down is not a fall. */
const LEAPS = 1.5;
const FALLS_AFTER = 0.12;

/** What it plays from when no clip is for what it does; whoever has none of these goes on as on their feet. */
const INSTEAD: Readonly<Record<Use, readonly Use[]>> = Object.freeze({
  stand: [], crouch: [], prone: ['crouch'], pushed: [], air: [],
  grab: ['hang', 'air'], hang: ['air'], corner: ['hang', 'wall', 'air'], climbUp: ['air'], jumpUp: ['leap', 'air'], leap: ['jumpUp', 'air'], wall: ['hang', 'air'], vault: ['air'],
});

/** A clip playing: which, where in it (seconds), how long it has been fading in, and in how long it has. */
interface Part {
  readonly clip: number;
  time: number;
  age: number;
  readonly fade: number;
  /** How many of its seconds went by in one, in the last step. */
  pace: number;
  /** Where the object is in the space of a move made once (null: on the clip's path). */
  at: PathPoint | null;
}

export class MotionMatch implements AnimatorMatch {
  /** The parts, the oldest first. */
  private parts: Part[] = [];
  /** What the clips are for that it plays from, and the move made once that times the newest part (null: that goes on by itself). */
  private use: Use = 'stand';
  private play: AlongWay | InTheAir | null = null;
  /** The number of the last such move, how fast it rose in the last step, and how long nothing has carried it (s). */
  private move = 0;
  private rose = 0;
  private aloft = 0;
  /** The body on the ground, in the world. */
  private body: PathPoint = { x: 0, y: 0, z: 0, yaw: 0 };
  private lookIn = 0;
  private asked: readonly [number, number, number] | null = null;
  /** How much faster than asked the clips play, to keep up with the object. */
  private keepUp = 1;
  private readonly wanted = wantedFrame();
  private readonly points: PathPoint[] = [];
  private readonly ahead = new Float64Array(AHEAD_SIZE);
  private readonly pose = new Float64Array(BODY_SIZE);
  private readonly blend: number;
  /** How long it has stood still (s), and whether it goes to where the object is. */
  private still = 0;
  private settles = false;
  /** What the heaviest part played in the last step. */
  private last: ReturnType<AnimatorMatch['played']> = [];
  /** How many seconds of a fade go by in one. */
  private rate = 1;
  /** How often another frame was taken. */
  taken = 0;

  /** `phase` (0–1): when in the first interval it looks first, so a crowd's searches spread over the steps. The path has seen the object. */
  constructor(readonly motion: AnimatorMatchLike, private readonly frames: MotionFrames, private readonly path: MotionPath, private readonly phase = 0) {
    this.blend = motion.blend ?? MATCH_BLEND.default;
    this.start();
  }

  /** What the clips it plays are for, and the clip that is on its way in or alone. */
  now(): { readonly use: Use; readonly clip: string } {
    return { use: this.use, clip: this.frames.clips[this.newest.clip]!.clip };
  }

  private get newest(): Part {
    return this.parts[this.parts.length - 1]!;
  }

  private get goes(): Goes {
    return goesOf(this.use);
  }

  /** One step on (the path has moved already). */
  step(dt: number, rate = 1): void {
    this.last = [];
    if (this.path.placed) {
      this.start();
      return;
    }
    const frozen = rate < FROZEN;
    if (!frozen) {
      const use = this.usedNow(dt);
      if (use !== this.use || this.beginsAnew(use)) this.change(use, rate);
      this.rose = this.path.does.vy;
    }
    this.advance(dt, rate);
    if (frozen) return;
    if (this.play === null) this.goesOn(dt, rate);
    else if (this.play instanceof InTheAir && this.play.spent) this.fallsOn();
  }

  /** Somebody who goes about or holds on looks for what goes on better, now and then. */
  private goesOn(dt: number, rate: number): void {
    this.lookIn -= dt;
    const ending = this.frames.lasts(this.newest.clip, this.newest.time) < BEFORE_END;
    if (this.lookIn > 0 && !ending && !this.askedAnew()) return;
    this.look(ending, rate);
    this.lookIn = Math.max(EVERY, EVERY_STEPS * dt);
  }

  // ---- what it does ------------------------------------------------------------------------

  /** What its clips are to be for in this step. */
  private usedNow(dt: number): Use {
    const { grounded, vy, stance, hands } = this.path.does;
    this.aloft = grounded || hands !== null ? 0 : this.aloft + dt;
    if (hands !== null) return this.shownBy(hands.move);
    if (grounded) return this.shownBy(stance);
    // Down a step or over a gap it goes on as it went.
    const flies = this.goes !== 'ground' || this.use === 'air' || this.aloft > FALLS_AFTER || vy > LEAPS * this.frames.legs * this.path.scale;
    return flies ? this.shownBy('air') : this.use;
  }

  /** The use whose clips show what it does. */
  private shownBy(use: Use): Use {
    const has = (u: Use): boolean => this.frames.search(u) !== null || this.frames.once(u).length > 0;
    if (has(use)) return use;
    // Round a corner it goes on as it holds on.
    if (use === 'corner' && this.goes === 'wall') return this.use;
    return INSTEAD[use].find(has) ?? 'stand';
  }

  /** Whether it makes a new move of the same kind: another leap, a jump in the air. */
  private beginsAnew(use: Use): boolean {
    const { hands, vy } = this.path.does;
    if (use === 'air') return vy - this.rose > LEAPS * this.frames.legs * this.path.scale;
    return goesOf(use) === 'once' && hands !== null && hands.way !== null && hands.way.nr !== this.move;
  }

  /** It does something else: the clip for it that begins as the body is now. */
  private change(use: Use, rate: number): void {
    const body = this.bodyNow(use);
    this.use = use;
    this.keepUp = 1;
    this.play = this.begun(use, body);
    if (this.play === null) this.look(this.frames.search(use)?.has(this.frames.frameAt(this.newest.clip, this.newest.time)) !== true || this.frames.lasts(this.newest.clip, this.newest.time) < BEFORE_END, rate, body);
    else this.fadeIn(this.play);
  }

  /** The move made once that begins now (null: the use is none, or nothing is made for it). */
  private begun(use: Use, body: Float64Array | null): AlongWay | InTheAir | null {
    const { frames, path } = this;
    const { vy, hands } = path.does;
    const { scale } = path;
    if (use === 'air') {
      const leapt = vy > LEAPS * frames.legs * scale ? vy : null;
      this.lookAhead(1);
      const piece = fittest(frames, use, { body, ahead: this.ahead, leapt: leapt === null ? null : leapt / scale, scale });
      return piece === null ? null : new InTheAir(piece, leapt, frames.clips[piece.clip]!.loops);
    }
    if (goesOf(use) !== 'once') return null;
    this.move = hands?.way?.nr ?? 0;
    const piece = fittest(frames, use, { body, way: hands?.way ?? null, scale });
    return piece === null ? null : new AlongWay(frames, piece, use);
  }

  /** The flight is over and it still falls: a clip that goes round, if there is one for the air. */
  private fallsOn(): void {
    this.lookAhead(1);
    const piece = fittest(this.frames, 'air', { body: this.bodyNow('air'), ahead: this.ahead, leapt: null, scale: this.path.scale, loops: true });
    if (piece === null) return;
    this.play = new InTheAir(piece, null, true);
    this.fadeIn(this.play);
  }

  private fadeIn(play: OncePlay): void {
    const long = this.path.does.hands?.way?.seconds ?? play.piece.to - play.piece.from;
    this.push({ clip: play.piece.clip, time: play.time, age: 0, fade: Math.min(this.blend, Math.max(FADES_IN, long * FADED_AFTER)), at: play.at });
  }

  private push(part: Omit<Part, 'pace'>): void {
    this.parts.push({ ...part, pace: this.newest.pace });
    if (this.parts.length > MATCH_PARTS) this.parts.shift();
    this.taken += 1;
  }

  /** The body as the newest part has it, for clips for `use` to go on from. */
  private bodyNow(use: Use): Float64Array {
    const { frames, pose, path } = this;
    const { clip, time, at } = this.newest;
    frames.bodyAt(clip, time, at, pose);
    // From a hold or a move onto something else it goes on as fast as the object goes: a clip may be made in place.
    if (frames.clips[clip]!.goes !== 'ground' && goesOf(use) !== 'once') {
      const [vx, vz] = seen(path.now.yaw, path.vx / path.scale, path.vz / path.scale);
      const by = [vx - pose[HIPS_SPEED]!, -pose[HIPS_SPEED + 1]!, vz - pose[HIPS_SPEED + 2]!];
      for (const at of [HIPS_SPEED, FEET_SPEED, FEET_SPEED + 3]) by.forEach((v, k) => (pose[at + k]! += v));
    } else if (path.jolted) {
      // A push takes the body along at once, but not the feet.
      const [x, z] = seen(this.body.yaw, path.jolt.x / path.scale, path.jolt.z / path.scale);
      pose[HIPS_SPEED]! += x;
      pose[HIPS_SPEED + 2]! += z;
    }
    return pose;
  }

  // ---- looking -----------------------------------------------------------------------------

  /** Begin where the object is, with the frame that fits its path best. */
  private start(): void {
    const { frames, path } = this;
    this.body = { ...path.now };
    this.asked = path.wants();
    this.lookIn = EVERY * (1 + this.phase);
    this.keepUp = 1;
    this.aloft = FALLS_AFTER;
    this.rose = path.does.vy;
    this.use = this.usedNow(0);
    this.play = this.begun(this.use, null);
    if (this.play !== null) {
      this.parts = [{ clip: this.play.piece.clip, time: this.play.time, age: Infinity, fade: this.blend, pace: 1, at: this.play.at }];
      return;
    }
    const search = frames.search(this.use) ?? frames.search('stand')!;
    this.lookAhead(1);
    search.want(this.wanted, null, this.ahead);
    const at = frames.whereIs(search.nearest(this.wanted, Infinity, path.pushed)?.frame ?? 0);
    this.parts = [{ clip: at.clip, time: at.time, age: Infinity, fade: this.blend, pace: 1, at: null }];
  }

  /** Describe the path ahead as clips at `rate` times their speed are to go it: over the ground as seen from the body, or across the wall it holds on to. */
  private lookAhead(rate: number): void {
    const { path, body, points } = this;
    const { hands } = path.does;
    if (this.goes === 'wall' && hands !== null) {
      // A clip may be played as slowly as it moves: what counts is the way it goes.
      const speed = Math.hypot(hands.along, hands.up) / path.scale;
      const k = speed > HOLDS_MOVES * this.frames.legs ? this.frames.fastest(this.use) / speed / path.scale : 0;
      MATCH_AHEAD.forEach((t, i) => (points[i] = { x: -hands.along * k * t, y: hands.up * k * t, z: 0, yaw: 0 }));
    } else {
      path.ahead(MATCH_AHEAD.map((t) => t / rate), points);
      points.forEach((p, i) => {
        const to = stepTo(body, p);
        points[i] = { x: to.x / path.scale, y: 0, z: to.z / path.scale, yaw: to.yaw };
      });
    }
    describeAhead(this.ahead, 0, points, this.goes === 'wall');
  }

  /** What it is after, as numbers that jump when that does. */
  private wants(): readonly [number, number, number] | null {
    const { hands } = this.path.does;
    return this.goes === 'wall' && hands !== null ? [hands.along, hands.up, 0] : this.path.wants();
  }

  /** Whether what it is after has changed, or something has thrown it off its way. */
  private askedAnew(): boolean {
    if (this.path.jolted) return true;
    const now = this.wants();
    if (now === null || this.asked === null) return now !== this.asked;
    const [a, b] = [this.asked, now];
    return Math.hypot(b[0] - a[0], b[1] - a[1]) > NEW_SPEED * this.frames.legs * this.path.scale || Math.abs(angleDelta(a[2], b[2])) > NEW_FACING;
  }

  /** Look for the frame that goes on best (`ending`: what plays is no answer any more; `body`: as it is, when that is not what plays). */
  private look(ending: boolean, rate: number, body = this.bodyNow(this.use)): void {
    const { frames } = this;
    const search = frames.search(this.use);
    this.lookIn = EVERY;
    this.asked = this.wants();
    if (search === null) return;
    const { newest } = this;
    this.lookAhead(rate);
    search.want(this.wanted, body, this.ahead);
    const current = frames.frameAt(newest.clip, newest.time);
    const going = ending ? Infinity : search.distance(current, this.wanted) * (1 - BETTER) - BETTER;
    // What only a push starts goes on after it, until something else fits better.
    const found = search.nearest(this.wanted, going, this.path.pushed);
    if (found === null) {
      // It lands in the clip it flew in: from here on that goes by itself.
      newest.at = null;
      return;
    }
    const at = frames.whereIs(found.frame);
    if (at.clip === newest.clip && Math.abs(at.time - newest.time) < SAME) return;
    this.push({ clip: at.clip, time: at.time, age: 0, fade: this.blend, at: null });
  }

  // ---- playing -----------------------------------------------------------------------------

  /** The parts' weights, in their order. */
  private weights(): number[] {
    let left = 1;
    const out = new Array<number>(this.parts.length);
    for (let i = this.parts.length - 1; i >= 0; i -= 1) {
      const p = this.parts[i]!;
      const w = i === 0 ? 1 : smoothstep(0, p.fade, p.age);
      out[i] = left * w;
      left *= 1 - w;
    }
    return out;
  }

  /** Play on: the clips at `rate` times their speed, and the body over the ground with them. */
  private advance(dt: number, rate: number): void {
    const { frames, path } = this;
    const weights = this.weights();
    const played = dt * rate;
    this.rate = rate;
    // A little faster or slower when the object is: only while both go somewhere.
    const plain = this.ownStep(played, weights);
    const legs = frames.legs * path.scale;
    const speed = Math.hypot(plain.x, plain.z) / dt;
    const wanted = Math.hypot(path.vx, path.vz);
    const keepUp = this.goes === 'ground' && speed > 0.5 * legs && wanted > 0.5 * legs ? Math.min(FASTEST, Math.max(SLOWEST, wanted / speed)) : 1;
    this.keepUp += (keepUp - this.keepUp) * Math.min(1, dt / EVERY);
    const step = this.ownStep(played * this.keepUp, weights);
    const heaviest = weights.indexOf(Math.max(...weights));
    this.parts.forEach((p, i) => {
      const { assetId, clip, duration, loops, goes } = frames.clips[p.clip]!;
      const from = p.time;
      p.pace = 0;
      if (this.play !== null && p === this.newest) {
        if (played > 0) this.time(p, this.play, dt);
        p.pace = Math.max(0, p.time - from) / dt;
      } else if (goes !== 'once') {
        p.pace = rate * (goes === 'wall' ? this.holdPace(p, played) : this.keepUp);
        const to = from + dt * p.pace;
        p.time = loops ? to % duration : Math.min(to, duration);
      }
      p.age += played;
      // Over a loop's end: up to it, and on from the start.
      if (i === heaviest) this.last = p.time < from ? [{ assetId, clip, from, to: duration }, { assetId, clip, from: -1, to: p.time }] : [{ assetId, clip, from, to: p.time }];
    });
    while (this.parts.length > 1 && this.parts[1]!.age >= this.parts[1]!.fade) this.parts.shift();
    this.moveBody(step, dt);
  }

  /** A move made once is as far as the game says. */
  private time(p: Part, play: AlongWay | InTheAir, dt: number): void {
    const { vy, hands } = this.path.does;
    if (play instanceof InTheAir) play.step(vy, dt);
    else play.step(hands?.progress ?? 1, hands?.way ?? null, this.path.scale, dt);
    p.time = play.time;
    p.at = play.at;
  }

  /** How much faster than made a clip of somebody who holds on plays: as fast as they go, so their hands stay where they hold. */
  private holdPace(p: Part, played: number): number {
    const { frames, path } = this;
    const { hands } = path.does;
    const own = frames.travel(p.clip, p.time, p.time + played);
    const speed = Math.hypot(own.x, own.y) / Math.max(1e-6, played);
    if (hands === null || speed < HOLDS_MOVES * frames.legs) return 1;
    return Math.min(HOLDS_FASTEST, Math.max(HOLDS_SLOWEST, Math.hypot(hands.along, hands.up) / path.scale / speed));
  }

  /** How far the clips take the body in `time` seconds of their own, mixed; what does not go over the ground by itself goes with the object. */
  private ownStep(time: number, weights: readonly number[]): PathPoint {
    const { frames, path } = this;
    const [x, z] = seen(this.body.yaw, path.went.x, path.went.z);
    const sum: PathPoint = { x: 0, y: 0, z: 0, yaw: 0 };
    this.parts.forEach((p, i) => {
      const own = frames.clips[p.clip]!.goes === 'ground' && !(p === this.newest && this.play !== null);
      const s = own ? frames.travel(p.clip, p.time, p.time + time) : null;
      sum.x += (s === null ? x : s.x * path.scale) * weights[i]!;
      sum.z += (s === null ? z : s.z * path.scale) * weights[i]!;
      sum.yaw += (s === null ? path.went.yaw : s.yaw) * weights[i]!;
    });
    return sum;
  }

  get rests(): boolean {
    return this.still > RESTS_AFTER;
  }

  /** Whether it stands still in this step, on both feet and wanting nothing else. */
  private standsStill(legs: number): boolean {
    const { path } = this;
    const [x, z] = path.wants() ?? [0, 0];
    return !path.jolted && Math.max(Math.hypot(path.vx, path.vz), Math.hypot(x, z)) < STILL * legs && this.standing().every((s) => s);
  }

  private moveBody(step: PathPoint, dt: number): void {
    const { path } = this;
    const legs = this.frames.legs * path.scale;
    const onFeet = this.goes === 'ground' && this.play === null;
    this.body = onFeet ? goOn(this.body, step) : { x: this.body.x + path.went.x, y: 0, z: this.body.z + path.went.z, yaw: this.body.yaw + path.went.yaw };
    const near = 1 - Math.pow(0.5, dt / (onFeet ? HALF : HALF_HELD));
    const [dx, dz] = [path.now.x - this.body.x, path.now.z - this.body.z];
    const off = Math.hypot(dx, dz);
    const turn = angleDelta(this.body.yaw, path.now.yaw);
    this.still = this.standsStill(legs) ? this.still + dt : 0;
    this.settles = this.rests && (off > (this.settles ? 0.1 : 1) * MISPLACED * legs || Math.abs(turn) > (this.settles ? 0.1 : 1) * MISTURNED);
    // Drawn to the object by a share of the way the clip itself makes, or that small steps make.
    const way = Math.hypot(step.x, step.z);
    if (off > 1e-9) {
      const go = onFeet ? Math.max(Math.min(off * near, this.settles ? SETTLES * legs * dt : way * DRAWN), off - LEASH * legs) : off * near;
      this.body.x += (dx / off) * go;
      this.body.z += (dz / off) * go;
    }
    if (onFeet && path.against !== null) {
      const [x, z] = path.against;
      const into = Math.max(0, (this.body.x - path.now.x) * x + (this.body.z - path.now.z) * z - LEASH_AGAINST * legs);
      this.body.x -= x * into;
      this.body.z -= z * into;
    }
    const most = !onFeet ? Infinity : this.settles ? SETTLES_TURN * dt : Math.abs(step.yaw) * DRAWN + (way / legs) * TURNED;
    this.body.yaw = angleDelta(0, this.body.yaw + Math.sign(turn) * Math.max(Math.min(Math.abs(turn) * near, most), Math.abs(turn) - LEASH_TURN));
  }

  clips(): AnimatorPoseClip[] {
    const weights = this.weights();
    return this.parts.map((p, i) => {
      const c = this.frames.clips[p.clip]!;
      return { assetId: c.assetId, clip: c.clip, time: p.time, weight: weights[i]! };
    });
  }

  comes(): ReturnType<AnimatorMatch['comes']> {
    const { time, pace, age, fade, clip } = this.newest;
    const { assetId, clip: name, duration, loops } = this.frames.clips[clip]!;
    return {
      clip: { assetId, clip: name, time, weight: 1, ...(pace > 0 ? { rate: pace, length: duration, ...(loops ? { loops } : {}) } : {}) },
      in: this.parts.length > 1 && this.rate > 0 ? (fade - age) / this.rate : 0,
    };
  }

  played(): ReturnType<AnimatorMatch['played']> {
    return this.last;
  }

  carry(x: number, z: number): void {
    this.body.x += x;
    this.body.z += z;
  }

  /** The root bone's own translation and rotation: the parts' mixed (`ahead`: the newest one's by itself), with the body where it is about the object. */
  root(ahead?: number): ReturnType<AnimatorMatch['root']> {
    const { frames, path } = this;
    const weights = ahead === undefined ? this.weights() : [1];
    const sum = [0, 0, 0, 0, 0, 0, 0];
    const one = [0, 0, 0, 0, 0, 0, 0];
    (ahead === undefined ? this.parts : [this.newest]).forEach((p, i) => {
      frames.rootAt(p.clip, ahead === undefined ? p.time : this.timeIn(p, ahead), one);
      if (p.at !== null) about(one, p.at);
      const same = sum[3]! * one[3]! + sum[4]! * one[4]! + sum[5]! * one[5]! + sum[6]! * one[6]!;
      for (let k = 0; k < 7; k += 1) sum[k]! += (k >= 3 && same < 0 ? -1 : 1) * one[k]! * weights[i]!;
    });
    const off = stepTo(path.now, this.body);
    const at = goOn({ x: off.x / path.scale, y: 0, z: off.z / path.scale, yaw: off.yaw }, { x: sum[0]!, y: 0, z: sum[2]!, yaw: 0 });
    const n = 1 / Math.hypot(sum[3]!, sum[4]!, sum[5]!, sum[6]!);
    const turned = turn(off.yaw, sum[3]! * n, sum[4]! * n, sum[5]! * n, sum[6]! * n);
    return { node: frames.root, ...frames.underParent([at.x, sum[1]!, at.z, ...turned]) };
  }

  /** Where a part is `ahead` seconds from now. (A move made once goes with the object, in the clip as well.) */
  private timeIn({ clip, time, pace, at }: Part, ahead: number): number {
    if (at !== null) return time;
    const { duration, loops } = this.frames.clips[clip]!;
    const to = time + pace * ahead;
    return loops ? to % duration : Math.min(to, duration);
  }

  /** How far the body is from the object (metres) and turned from it (radians). */
  apart(): { distance: number; turn: number } {
    return { distance: Math.hypot(this.body.x - this.path.now.x, this.body.z - this.path.now.z), turn: angleDelta(this.path.now.yaw, this.body.yaw) };
  }

  /** Which feet the clip that plays has standing (one that is fading in counts from half on). */
  standing(): readonly [boolean, boolean] {
    let i = this.parts.length - 1;
    if (i > 0 && this.parts[i]!.age < this.parts[i]!.fade / 2) i -= 1;
    const p = this.parts[i];
    return p === undefined || this.play !== null ? [false, false] : this.frames.standing(p.clip, p.time);
  }
}

/** A rotation turned by `yaw` about the up axis. */
function turn(yaw: number, x: number, y: number, z: number, w: number): [number, number, number, number] {
  const [s, c] = [Math.sin(yaw / 2), Math.cos(yaw / 2)];
  return [c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y];
}

/** A place and a rotation (seven numbers) as seen from `at`. */
function about(place: number[], at: PathPoint): void {
  const [x, z] = seen(at.yaw, place[0]! - at.x, place[2]! - at.z);
  const turned = turn(-at.yaw, place[3]!, place[4]!, place[5]!, place[6]!);
  [x, place[1]! - at.y, z, ...turned].forEach((v, k) => (place[k] = v));
}
