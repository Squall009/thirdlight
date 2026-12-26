/**
 * The clocks of an online game, in milliseconds of the server's time.
 *
 * Steps come in bursts (a frame runs the ones that are due), messages come
 * early and late, and an estimate of another machine's time wanders. What is
 * drawn and stamped must not: a `LedClock` moves on by exactly one step every
 * step and is led toward where it should be by a little of the difference.
 *
 * `Playback` is the time at which what another machine decided is shown: as
 * far behind this machine's clock as that machine's messages arrive late,
 * plus the time between two of them, so there is nearly always a message on
 * either side of it. The distance follows the connection by itself; a
 * connection that stood still for a moment does not count.
 */

/** Part of the difference a clock takes up in one step. */
const LEAD = 0.02;
/** At most this part of a step's time is added or taken while it does (a pace nobody sees). */
const LEAD_PACE = 0.1;
/** A clock this far off (ms) is set, not led: the page slept, or the first estimate was poor. */
const SET_AT_MS = 400;

export class LedClock {
  private at: number | null = null;

  /** The time now (null: it was never led anywhere). */
  get now(): number | null {
    return this.at;
  }

  /** One step of `dt` ms passes; `target` is the time it should show (null: not known). */
  step(dt: number, target: number | null): number | null {
    if (target === null) {
      if (this.at !== null) this.at += dt;
      return this.at;
    }
    if (this.at === null) return (this.at = target);
    this.at += dt;
    const off = target - this.at;
    if (Math.abs(off) > SET_AT_MS) this.at = target;
    else this.at += Math.max(-dt * LEAD_PACE, Math.min(dt * LEAD_PACE, off * LEAD));
    return this.at;
  }

  reset(): void {
    this.at = null;
  }
}

/** The least another machine is shown behind (ms). */
export const PLAYBACK_DELAY_MIN_MS = 20;
/**
 * Unevenness that is waited for (ms), in how late messages come and in how far they lie apart. A message later than
 * that comes from a connection that stood still: waiting for the next such moment would show everybody late for
 * nothing.
 */
export const PLAYBACK_SPREAD_MAX_MS = 200;
/** Spare time on top of what was measured (ms): one late frame of this machine. */
const SPARE_MS = 10;
/** How long a late message keeps the delay up (ms; the excess shrinks to a third in it). */
const FORGET_MS = 4000;

export class Playback {
  private readonly clock = new LedClock();
  /** How late the last message came, and the least and most late of the latest ones. */
  private lag = 0;
  private lagLow = 0;
  private lagPeak = 0;
  private gap = 0;
  private gapPeak = 0;
  private newest: number | null = null;

  /** The newest time the machine's messages told of (null: none came). */
  get told(): number | null {
    return this.newest;
  }

  /** How far behind this machine's clock it is shown (ms). */
  get delay(): number {
    return Math.max(PLAYBACK_DELAY_MIN_MS, this.lagPeak + this.gapPeak + SPARE_MS);
  }

  /** The time shown now (null: nothing came yet). */
  get now(): number | null {
    return this.clock.now;
  }

  /** A message that tells of the machine's time `stamp` came at this machine's `now`. */
  heard(stamp: number, now: number): void {
    const lag = now - stamp;
    if (this.newest === null) {
      this.lag = this.lagLow = this.lagPeak = lag;
      this.newest = stamp;
      return;
    }
    this.lagLow = Math.min(this.lagLow, lag);
    this.lag = Math.min(lag, this.lagLow + PLAYBACK_SPREAD_MAX_MS);
    this.lagPeak = Math.max(this.lagPeak, this.lag);
    this.gap = Math.max(0, Math.min(PLAYBACK_SPREAD_MAX_MS, stamp - this.newest));
    this.gapPeak = Math.max(this.gapPeak, this.gap);
    this.newest = Math.max(this.newest, stamp);
  }

  /** One step of `dt` ms passes, at this machine's `now`. Returns the time shown (null: nothing came yet). */
  step(dt: number, now: number): number | null {
    if (this.newest === null) return null;
    const keep = Math.exp(-dt / FORGET_MS);
    this.lagLow = this.lag + (this.lagLow - this.lag) * keep;
    this.lagPeak = this.lag + (this.lagPeak - this.lag) * keep;
    this.gapPeak = this.gap + (this.gapPeak - this.gap) * keep;
    return this.clock.step(dt, now - this.delay);
  }
}
