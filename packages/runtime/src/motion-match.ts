/**
 * Motion matching: a character plays from a set of clips whatever frame goes
 * on best from how its body is and where it is going, and looks again
 * several times a second. Nobody draws the transitions: a start, a stop or a
 * turn is found in the clips when the path ahead bends that way.
 *
 * - **Looking.** Every tenth of a second, at once when the player asks for
 *   something else, and before a clip ends, the frame is looked for that fits
 *   the body as it is now and the path ahead (`motion-frames.ts`,
 *   `motion-path.ts`). One that fits clearly better than going on is faded in.
 * - **Fading.** The clips stay clips: the pose lists each part that still
 *   shows with its time and weight, so the renderer mixes them like any
 *   other. The same clip may play at two times at once.
 * - **The root.** The object is moved by its controller, the clip by the
 *   actor's feet, and the two never agree exactly. The body goes where its
 *   clip takes it and is drawn toward the object while its feet move, never
 *   further from it than a limit: feet that stand hold their ground. The
 *   root bone, which carries the clips over the ground, is placed there.
 * - **Playing faster or slower.** Clips played at twice their speed go twice
 *   as far in a second: the path ahead is looked for that much sooner on it.
 *
 * Pure and deterministic, stepped with the simulation.
 */
import { smoothstep } from '@thirdlight/shared';
import { MATCH_BLEND } from '@thirdlight/project-model';

import type { AnimatorMatch, AnimatorMatchLike, AnimatorPoseClip } from './animator';
import { angleDelta } from './character-moves';
import { goOn, MATCH_AHEAD, stepTo, wantedFrame, type MotionFrames, type PathPoint } from './motion-frames';
import type { MotionPath } from './motion-path';

/** Seconds between two searches. */
const EVERY = 0.1;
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
/** The clips play at most this much slower or faster to keep up with the object. */
const SLOWEST = 0.8;
const FASTEST = 1.25;
/** Seconds in which half the distance between body and object goes. */
const HALF = 0.12;
/** The most the body is drawn, as a share of how far its clip moves it and turns it. */
const DRAWN = 0.5;
/** The body turns toward the object's facing by at most this many radians in a leg's length of way. */
const TURNED = 0.6;
/** How far the body may be from the object (of the legs' length, and radians). */
const LEASH = 0.25;
const LEASH_TURN = 1;

/** A clip playing: which, where in it (seconds), and how long it has been fading in. */
interface Part {
  readonly clip: number;
  time: number;
  age: number;
}

export class MotionMatch implements AnimatorMatch {
  /** The parts, the oldest first. */
  private parts: Part[] = [];
  /** The body on the ground, in the world. */
  private body: PathPoint = { x: 0, z: 0, yaw: 0 };
  private lookIn = 0;
  private asked: readonly [number, number, number] | null = null;
  /** How much faster than asked the clips play, to keep up with the object. */
  private keepUp = 1;
  private readonly wanted = wantedFrame();
  private readonly ahead: PathPoint[] = [];
  private readonly blend: number;
  /** What the heaviest part played in the last step. */
  private last: ReturnType<AnimatorMatch['played']> = [];
  /** How often another frame was taken. */
  taken = 0;

  /** `phase` (0–1): when in the first interval it looks first, so a crowd's searches spread over the steps. The path has seen the object. */
  constructor(readonly motion: AnimatorMatchLike, private readonly frames: MotionFrames, private readonly path: MotionPath, private readonly phase = 0) {
    this.blend = motion.blend ?? MATCH_BLEND.default;
    this.start();
  }

  /** One step on (the path has moved already). */
  step(dt: number, rate = 1): void {
    const { frames, path } = this;
    this.last = [];
    if (path.placed) {
      this.start();
      return;
    }
    this.advance(dt, rate);
    if (rate < FROZEN) return;
    this.lookIn -= dt;
    const newest = this.parts[this.parts.length - 1]!;
    const clip = frames.clips[newest.clip]!;
    const ending = !clip.loops && newest.time > clip.duration - BEFORE_END;
    if (this.lookIn <= 0 || ending || this.askedAnew()) this.look(ending, rate);
  }

  /** Begin where the object is, with the frame that fits its path best. */
  private start(): void {
    this.body = { ...this.path.now };
    this.asked = this.path.goal();
    this.lookIn = EVERY * (1 + this.phase);
    this.keepUp = 1;
    this.want(null, 1);
    const found = this.frames.nearest(this.wanted);
    const at = this.frames.whereIs(found?.frame ?? 0);
    this.parts = [{ clip: at.clip, time: at.time, age: Infinity }];
  }

  /** Describe what is wanted: the body as in `frame` on the path ahead, seen from the body, for clips at `rate` times their speed. */
  private want(frame: number | null, rate: number): void {
    const { path, body } = this;
    path.ahead(MATCH_AHEAD.map((t) => t / rate), this.ahead);
    this.ahead.forEach((p, i) => {
      const to = stepTo(body, p);
      this.ahead[i] = { x: to.x / path.scale, z: to.z / path.scale, yaw: to.yaw };
    });
    this.frames.want(this.wanted, frame, this.ahead);
  }

  private askedAnew(): boolean {
    const goal = this.path.goal();
    if (goal === null || this.asked === null) return goal !== this.asked;
    const [a, b] = [this.asked, goal];
    return Math.hypot(b[0] - a[0], b[1] - a[1]) > NEW_SPEED * this.frames.legs * this.path.scale || Math.abs(angleDelta(a[2], b[2])) > NEW_FACING;
  }

  /** Look for the frame that goes on best (`ending`: the clip that plays is no answer any more). */
  private look(ending: boolean, rate: number): void {
    const { frames } = this;
    this.lookIn = EVERY;
    this.asked = this.path.goal();
    const newest = this.parts[this.parts.length - 1]!;
    const current = frames.frameAt(newest.clip, newest.time);
    this.want(current, rate);
    const going = ending ? Infinity : frames.distance(current, this.wanted) * (1 - BETTER) - BETTER;
    const found = frames.nearest(this.wanted, going);
    if (found === null) return;
    const at = frames.whereIs(found.frame);
    if (at.clip === newest.clip && Math.abs(at.time - newest.time) < SAME) return;
    this.parts.push({ clip: at.clip, time: at.time, age: 0 });
    if (this.parts.length > MATCH_PARTS) this.parts.shift();
    this.taken += 1;
  }

  /** The parts' weights, in their order. */
  private weights(): number[] {
    let left = 1;
    const out = new Array<number>(this.parts.length);
    for (let i = this.parts.length - 1; i >= 0; i -= 1) {
      const w = i === 0 ? 1 : smoothstep(0, this.blend, this.parts[i]!.age);
      out[i] = left * w;
      left *= 1 - w;
    }
    return out;
  }

  /** Play on: the clips at `rate` times their speed, and the body over the ground with them. */
  private advance(dt: number, rate: number): void {
    const { frames, path } = this;
    const { scale } = path;
    const weights = this.weights();
    const legs = frames.legs * scale;
    const played = dt * rate;
    // The clips' own step at their own speed, mixed.
    const own = (time: number): PathPoint => {
      const sum: PathPoint = { x: 0, z: 0, yaw: 0 };
      this.parts.forEach((p, i) => {
        const s = frames.travel(p.clip, p.time, p.time + time);
        sum.x += s.x * weights[i]! * scale;
        sum.z += s.z * weights[i]! * scale;
        sum.yaw += s.yaw * weights[i]!;
      });
      return sum;
    };
    // A little faster or slower when the object is: only while both go somewhere.
    const plain = own(played);
    const speed = Math.hypot(plain.x, plain.z) / dt;
    const wanted = Math.hypot(path.vx, path.vz);
    const keepUp = speed > 0.5 * legs && wanted > 0.5 * legs ? Math.min(FASTEST, Math.max(SLOWEST, wanted / speed)) : 1;
    this.keepUp += (keepUp - this.keepUp) * Math.min(1, dt / EVERY);
    const step = own(played * this.keepUp);
    const heaviest = weights.indexOf(Math.max(...weights));
    this.parts.forEach((p, i) => {
      const { assetId, clip, duration, loops } = frames.clips[p.clip]!;
      const from = p.time;
      const to = from + played * this.keepUp;
      p.time = loops ? to % duration : Math.min(to, duration);
      p.age += played;
      // Over a loop's end: up to it, and on from the start.
      if (i === heaviest) this.last = p.time < from ? [{ assetId, clip, from, to: duration }, { assetId, clip, from: -1, to: p.time }] : [{ assetId, clip, from, to: p.time }];
    });
    while (this.parts.length > 1 && this.parts[1]!.age >= this.blend) this.parts.shift();

    this.body = goOn(this.body, step);
    // Drawn to the object by a share of the way the clip itself makes.
    const way = Math.hypot(step.x, step.z);
    const near = 1 - Math.pow(0.5, dt / HALF);
    const [dx, dz] = [path.now.x - this.body.x, path.now.z - this.body.z];
    const off = Math.hypot(dx, dz);
    if (off > 1e-9) {
      const go = Math.max(Math.min(off * near, way * DRAWN), off - LEASH * legs);
      this.body.x += (dx / off) * go;
      this.body.z += (dz / off) * go;
    }
    const turn = angleDelta(this.body.yaw, path.now.yaw);
    const most = Math.abs(step.yaw) * DRAWN + (way / legs) * TURNED;
    this.body.yaw = angleDelta(0, this.body.yaw + Math.sign(turn) * Math.max(Math.min(Math.abs(turn) * near, most), Math.abs(turn) - LEASH_TURN));
  }

  clips(): AnimatorPoseClip[] {
    const weights = this.weights();
    return this.parts.map((p, i) => {
      const c = this.frames.clips[p.clip]!;
      return { assetId: c.assetId, clip: c.clip, time: p.time, weight: weights[i]! };
    });
  }

  played(): ReturnType<AnimatorMatch['played']> {
    return this.last;
  }

  carry(x: number, z: number): void {
    this.body.x += x;
    this.body.z += z;
  }

  /** The root bone's own translation and rotation: the parts' mixed, with the body where it is about the object. */
  root(): ReturnType<AnimatorMatch['root']> {
    const { frames, path } = this;
    const weights = this.weights();
    const sum = [0, 0, 0, 0, 0, 0, 0];
    const one = [0, 0, 0, 0, 0, 0, 0];
    this.parts.forEach((p, i) => {
      frames.rootAt(p.clip, p.time, one);
      const same = sum[3]! * one[3]! + sum[4]! * one[4]! + sum[5]! * one[5]! + sum[6]! * one[6]!;
      for (let k = 0; k < 7; k += 1) sum[k]! += (k >= 3 && same < 0 ? -1 : 1) * one[k]! * weights[i]!;
    });
    const off = stepTo(path.now, this.body);
    const at = goOn({ x: off.x / path.scale, z: off.z / path.scale, yaw: off.yaw }, { x: sum[0]!, z: sum[2]!, yaw: 0 });
    const n = 1 / Math.hypot(sum[3]!, sum[4]!, sum[5]!, sum[6]!);
    const [s, c] = [Math.sin(off.yaw / 2) * n, Math.cos(off.yaw / 2) * n];
    const [x, y, z, w] = [sum[3]!, sum[4]!, sum[5]!, sum[6]!];
    return { node: frames.root, ...frames.underParent([at.x, sum[1]!, at.z, c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y]) };
  }

  /** How far the body is from the object (metres) and turned from it (radians). */
  apart(): { distance: number; turn: number } {
    return { distance: Math.hypot(this.body.x - this.path.now.x, this.body.z - this.path.now.z), turn: angleDelta(this.path.now.yaw, this.body.yaw) };
  }

  /** Which feet the clip that plays has standing (one that is fading in counts from half on). */
  standing(): readonly [boolean, boolean] {
    let i = this.parts.length - 1;
    if (i > 0 && this.parts[i]!.age < this.blend / 2) i -= 1;
    const p = this.parts[i];
    return p === undefined ? [false, false] : this.frames.standing(p.clip, p.time);
  }
}
