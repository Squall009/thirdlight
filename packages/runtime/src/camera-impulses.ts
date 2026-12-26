/**
 * What moves a view for a moment on top of where its camera is: shakes (an
 * explosion, a landing: a tremor that fades out) and kicks (a shot's recoil,
 * a blow to the head: one push that swings back). Both are counted in whole
 * steps and seeded, so a replay moves the view the same way.
 */
import { applyShake, clampNum, normalizeQuat, quatFromYawPitchRoll, type CameraPose, type Q4 } from './camera-rig';
import { quatMultiply } from '@thirdlight/shared';

/** Engine limit: live shakes at once (the oldest is dropped past it). */
export const MAX_SHAKE_IMPULSES = 16;
/** Engine limit: live kicks at once: a fast automatic weapon keeps five or six in flight. */
export const MAX_VIEW_KICKS = 32;
/** A kick without a time swings back within this (s): at its height after a thirtieth of a second, settled before the next aimed shot. */
export const VIEW_KICK_SECONDS = 0.3;
/** Times a shake without a frequency trembles in a second (the constant shake's default too). */
const SHAKE_FREQUENCY = 8;
/** How many of its rise times a kick lasts: the rest of it, under a hundredth, is dropped. */
const KICK_RISES = 8;

interface Shake {
  amplitude: number;
  /** Steps it lasts and has run (counted in whole steps: exact and replayable). */
  total: number;
  steps: number;
  frequency: number;
  rotation: number;
  seed: number;
}

interface Kick {
  readonly up: number;
  readonly side: number;
  readonly roll: number;
  readonly total: number;
  steps: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export class ViewImpulses {
  private shakes: Shake[] = [];
  private kicks: Kick[] = [];
  private serial = 0;
  private readonly turned: Q4 = [0, 0, 0, 1];

  constructor(private readonly hz: number) {}

  /** A new run. */
  reset(): void {
    this.shakes = [];
    this.kicks = [];
    this.serial = 0;
  }

  /** A shake (a seed of 0 or none: its serial number, so each differs yet replays alike). */
  shake(amplitude: number, seconds: number, frequency?: number, rotation?: number, seed?: number): void {
    if (!finite(amplitude) || !(amplitude > 0) || !finite(seconds) || !(seconds > 0)) return;
    const serial = ++this.serial;
    this.shakes.push({
      amplitude: clampNum(amplitude, 0, 10),
      total: Math.max(1, Math.round(clampNum(seconds, 0, 30) * this.hz)),
      steps: 0,
      frequency: clampNum(finite(frequency) ? frequency : SHAKE_FREQUENCY, 0.1, 60),
      rotation: clampNum(finite(rotation) ? rotation : 0, 0, 45),
      seed: finite(seed) && Math.trunc(seed) !== 0 ? Math.trunc(seed) : serial,
    });
    if (this.shakes.length > MAX_SHAKE_IMPULSES) this.shakes.splice(0, this.shakes.length - MAX_SHAKE_IMPULSES);
  }

  /** A kick: degrees up, to the right and tilted to the right at its height, gone within `seconds`. False for a wrong argument. */
  kick(up: number, side?: number, seconds?: number, roll?: number): boolean {
    const s = side ?? 0;
    const r = roll ?? 0;
    const time = seconds ?? VIEW_KICK_SECONDS;
    if (!finite(up) || !finite(s) || !finite(r) || !finite(time) || !(time > 0)) return false;
    this.kicks.push({ up: clampNum(up, -90, 90), side: clampNum(s, -90, 90), roll: clampNum(r, -90, 90), total: Math.max(1, Math.round(clampNum(time, 0, 10) * this.hz)), steps: 0 });
    if (this.kicks.length > MAX_VIEW_KICKS) this.kicks.splice(0, this.kicks.length - MAX_VIEW_KICKS);
    return true;
  }

  /** One step: every shake and kick moves `pose`. Returns how far the shakes reach (m). */
  apply(pose: CameraPose): number {
    let reach = 0;
    if (this.shakes.length > 0) {
      this.shakes = this.shakes.filter((im) => {
        im.steps += 1;
        const left = 1 - im.steps / im.total;
        if (left <= 0) return false;
        const k = left * left;
        applyShake(pose, im.seed, im.steps / this.hz, im.frequency, im.amplitude * k, im.rotation * k);
        reach += im.amplitude * k;
        return true;
      });
    }
    if (this.kicks.length > 0) {
      let up = 0;
      let side = 0;
      let roll = 0;
      this.kicks = this.kicks.filter((k) => {
        k.steps += 1;
        if (k.steps >= k.total) return false;
        // A push and its slower return: rises to 1 after an eighth of its time, then falls off.
        const x = (KICK_RISES * k.steps) / k.total;
        const f = x * Math.exp(1 - x);
        up += k.up * f;
        side += k.side * f;
        roll += k.roll * f;
        return true;
      });
      quatFromYawPitchRoll(-side, -up, roll, this.turned);
      quatMultiply(pose.rotation, this.turned, pose.rotation);
      normalizeQuat(pose.rotation);
    }
    return reach;
  }
}
