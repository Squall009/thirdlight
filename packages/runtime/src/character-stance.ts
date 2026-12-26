/**
 * A player controller's stance: standing, crouched or lying down (its
 * controller's stance fields; a character without them always stands). What
 * asks for a low one: its input actions (while held, or a press that switches
 * it on and off; the newest press counts) or a script
 * (`ctx.character.setStance`).
 *
 * The capsule goes from one height to the other over the stance time with its
 * feet in place, so its head never is inside what it ducks under. It gets up
 * only where the whole taller capsule fits: under a table it stays low, tries
 * again every step and is up once it is out from under it. A jump gets it up
 * from a stance that was switched on, instead of jumping. While it climbs or
 * swims it stands, where it has room, and a press switches nothing on: the
 * key that lets go of a ledge may be the one that crouches.
 *
 * Every counter is whole steps and every value the simulation's, so a run
 * replays alike.
 */
import { CONTROLLER_STANCES, controllerCapsuleOf, controllerStancesOf, type ControllerLowStance, type ControllerStance } from '@thirdlight/project-model';

import { actionPhase, type JumpPhase } from './actions';
import type { ControllerIntents } from './intents';
import type { StepContext } from './types';

type LowStance = Exclude<ControllerStance, 'stand'>;
const LOW_STANCES: readonly LowStance[] = ['crouch', 'prone'];

export class CharacterStance {
  /** The stance it is in, or on its way to. */
  current: ControllerStance = 'stand';
  /** m: how tall its capsule is now (both end caps included). */
  height: number;
  /** Its low stances (null: it has not got that one) and how tall it is in each stance it has. */
  private readonly low: Readonly<Record<LowStance, ControllerLowStance | null>>;
  private readonly heights: ReadonlyMap<ControllerStance, number>;
  /** Steps from one stance to another. */
  private readonly steps: number;
  /** m its capsule changes by a step now. */
  private rate = 0;
  /** The stance a press or a script switched on, until something switches it off. */
  private kept: ControllerStance = 'stand';
  /** Low stances whose held key a newer press has overruled, until it is let go. */
  private readonly overruled = new Set<LowStance>();

  constructor(
    private readonly id: string,
    controller: unknown,
    hz: number,
  ) {
    const s = controllerStancesOf(controller);
    this.low = { crouch: s.crouch, prone: s.prone };
    this.height = controllerCapsuleOf(controller).height;
    const heights = new Map<ControllerStance, number>([['stand', this.height]]);
    for (const kind of LOW_STANCES) if (this.low[kind] !== null) heights.set(kind, this.low[kind]!.height);
    this.heights = heights;
    this.steps = Math.max(1, Math.round(s.time * hz));
  }

  /** It stands at its full height: neither low nor on its way down or up. */
  get standing(): boolean {
    return this.current === 'stand' && this.height === this.heights.get('stand');
  }

  /** It only ever stands (its controller has no low stance). */
  private get upright(): boolean {
    return this.heights.size === 1;
  }

  /** The speed it moves at: `standing` while it stands, else its low stance's. */
  speed(standing: number): number {
    return this.current === 'stand' ? standing : this.low[this.current]!.speed;
  }

  /** The jump input as the controller reads it: a press gets it up from a stance that was switched on, and lying down it does not jump. */
  jump(phase: JumpPhase): JumpPhase {
    if (phase !== 'pressed') return phase;
    if (this.kept !== 'stand') {
      this.kept = 'stand';
      return 'none';
    }
    return this.current === 'prone' ? 'none' : phase;
  }

  /** One step, before the controller moves it; `busy`: it climbs or swims, and stands where it has room. */
  step(ctx: StepContext, intents: ControllerIntents, busy: boolean): void {
    if (this.upright || ctx.capsule === undefined) return;
    const asked = this.asked(ctx, intents, busy);
    const want = busy ? 'stand' : asked;
    if (want !== this.current) this.turnTo(this.reachable(ctx, want));
    const to = this.heights.get(this.current)!;
    if (this.height === to) return;
    const next = to < this.height ? Math.max(to, this.height - this.rate) : Math.min(to, this.height + this.rate);
    if (ctx.capsule.resize(this.id, next)) this.height = next;
    // Something came over its head on the way up: down again to the stance it has room for.
    else if (to > this.height) this.current = this.tallestUnder(this.height);
  }

  /**
   * It was placed somewhere: it stands from there, or takes the tallest
   * stance that fits (a game saved while lying in a crawl space goes on in
   * it, not through its ceiling).
   */
  placed(ctx: StepContext): void {
    this.kept = 'stand';
    if (this.upright || ctx.capsule === undefined) return;
    const byHeight = [...this.heights].sort((a, b) => b[1] - a[1]);
    ctx.capsule.resize(this.id, byHeight[byHeight.length - 1]![1]);
    for (const [stance, height] of byHeight) {
      if (!ctx.capsule.resize(this.id, height)) continue;
      this.current = stance;
      this.height = height;
      return;
    }
  }

  /** A run restart: it stands, with nothing switched on (the physics world makes its capsule anew). */
  restart(): void {
    this.current = 'stand';
    this.height = this.heights.get('stand')!;
    this.rate = 0;
    this.kept = 'stand';
    this.overruled.clear();
  }

  /** The stance its input and scripts ask for this step (`busy`: a press switches nothing). */
  private asked(ctx: StepContext, intents: ControllerIntents, busy: boolean): ControllerStance {
    const given = intents.characterStance;
    if (given !== undefined && given !== null && this.heights.has(given)) {
      this.kept = given;
      for (const kind of LOW_STANCES) this.overruled.add(kind);
    }
    // A cutscene's hold (or a walk) keeps the player's stance keys from it too.
    if (intents.inputHeld === true) return this.kept;
    const phase = (kind: LowStance): string => (this.low[kind] === null ? 'none' : actionPhase(ctx.action, this.low[kind]!.action));
    for (const kind of LOW_STANCES) {
      const p = phase(kind);
      if (p !== 'pressed' && p !== 'held') this.overruled.delete(kind);
      if (p !== 'pressed' || busy) continue;
      this.kept = this.low[kind]!.toggle && this.kept !== kind ? kind : 'stand';
      for (const other of LOW_STANCES) if (other !== kind) this.overruled.add(other);
      this.overruled.delete(kind);
    }
    let held: LowStance | null = null;
    for (const kind of LOW_STANCES) {
      const p = phase(kind);
      if ((p === 'pressed' || p === 'held') && this.low[kind]?.toggle === false && !this.overruled.has(kind)) held = kind;
    }
    return held ?? this.kept;
  }

  /** The stance nearest `want` it can take now: a lower one always, a taller one where that fits, else the next lower. */
  private reachable(ctx: StepContext, want: ControllerStance): ControllerStance {
    const now = this.heights.get(this.current)!;
    if (this.heights.get(want)! <= now) return want;
    // From the wanted one down (the stances are listed tallest first).
    for (const stance of CONTROLLER_STANCES.slice(CONTROLLER_STANCES.indexOf(want))) {
      const height = this.heights.get(stance);
      if (height === undefined || height <= now) continue;
      if (ctx.capsule!.resize(this.id, height, true)) return stance;
    }
    return this.current;
  }

  /** On its way to another stance, at the rate that takes the stance time from one to the other. */
  private turnTo(stance: ControllerStance): void {
    if (stance === this.current) return;
    this.rate = Math.abs(this.heights.get(stance)! - this.heights.get(this.current)!) / this.steps;
    this.current = stance;
  }

  /** The tallest stance no taller than `height`. */
  private tallestUnder(height: number): ControllerStance {
    let best: ControllerStance = this.current;
    let tallest = -Infinity;
    for (const [stance, h] of this.heights) {
      if (h > height || h <= tallest) continue;
      best = stance;
      tallest = h;
    }
    return best;
  }
}
