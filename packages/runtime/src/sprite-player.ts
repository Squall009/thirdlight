/**
 * One sprite's playback: the animation it plays, the step it shows and how
 * long it has shown it.
 *
 * Time is counted in whole numbers: a step of the animation lasts its
 * milliseconds times the simulation's steps a second, and a simulation step
 * adds a thousand times the speed. So a picture of 100 ms stays exactly 12
 * steps of a 120 Hz game every time, what is left over at its end is carried
 * into the next one, and no replay, save or second machine drifts from it.
 *
 * A step sends its events as it starts. An animation that was just started
 * sends its first step's on the next simulation step without moving on, so
 * its first picture stays as long as every later one.
 *
 * Pure and deterministic (no clock, no `Math.random`).
 */
import type { SpriteAnimationTiming, SpriteTiming } from '@thirdlight/project-model';

/** What a simulation step adds to the time at speed 1. */
const SPEED_UNITS = 1000;
/** The time of an animation that has not sent its first step's events yet. */
const NOT_BEGUN = -1;

/** Where a playback stands, as a save keeps it (what is left out is as an animation starts). */
export interface SpritePlayState {
  readonly animation?: string;
  /** The one frame it shows instead of an animation. */
  readonly frame?: string;
  /** The place in this round: the way back of a back-and-forth animation counts on. */
  readonly at?: number;
  /** The time in this step, in the player's units. */
  readonly spent?: number;
  /** How often it has gone round since it was started. */
  readonly rounds?: number;
  /** Goes round, or does not, as an animator's state says (absent: as the sheet does). */
  readonly loop?: boolean;
  readonly held?: true;
  readonly ended?: true;
  readonly speed?: number;
  readonly queue?: readonly string[];
}

const NOTHING: readonly string[] = Object.freeze([]);

/** The step a place in the round shows. */
function stepAt(a: SpriteAnimationTiming, at: number): number {
  const n = a.steps.length;
  return at < n ? at : 2 * (n - 1) - at;
}

export class SpritePlayer {
  private now: SpriteAnimationTiming | null = null;
  private at = 0;
  private spent = NOT_BEGUN;
  private rounds = 0;
  /** What an animator's state says of going round (null: the sheet's own setting holds). */
  private loop: boolean | null = null;
  private held = false;
  private ended = false;
  private units = SPEED_UNITS;
  private single: string | null = null;
  private waiting: string[] = [];
  /** How often an animation was started, and how often something other than the time changed what it shows. */
  starts = 0;
  changes = 0;

  constructor(
    private timing: SpriteTiming,
    /** Simulation steps a second. */
    private readonly hz: number,
  ) {}

  private find(name: string): SpriteAnimationTiming | undefined {
    return this.timing.animations.find((a) => a.name === name);
  }

  private lengthAt(a: SpriteAnimationTiming, at: number): number {
    return a.steps[stepAt(a, at)]![0] * this.hz;
  }

  private loops(a: SpriteAnimationTiming): boolean {
    return this.loop ?? a.loop === true;
  }

  /** How many steps a round has: back and forth shows the last once, and the first once when it goes round again. */
  private roundSteps(a: SpriteAnimationTiming): number {
    const n = a.steps.length;
    return a.pingPong !== true || n < 2 ? n : this.loops(a) ? 2 * n - 2 : 2 * n - 1;
  }

  /** The time of the steps of a round before the one at `to`. */
  private unitsTo(a: SpriteAnimationTiming, to: number): number {
    let units = 0;
    for (let i = 0; i < to; i += 1) units += this.lengthAt(a, i);
    return units;
  }

  private begin(a: SpriteAnimationTiming | null, loop: boolean | null = null): void {
    this.starts += 1;
    this.changes += 1;
    this.now = a;
    this.at = 0;
    this.spent = NOT_BEGUN;
    this.rounds = 0;
    this.loop = loop;
    this.held = false;
    this.ended = false;
    this.single = null;
  }

  /** Play from the start: one by its name, or the sheet's first. The one that plays goes on, unless `restart`. False: the sheet lacks it, and nothing changed. */
  play(name?: string, restart = false): boolean {
    if (name === undefined && this.now !== null && !restart) {
      if (this.held || this.single !== null || this.waiting.length > 0) this.changes += 1;
      this.waiting = [];
      if (this.ended) this.begin(this.now);
      this.held = false;
      this.single = null;
      return true;
    }
    const a = name === undefined ? (this.now ?? this.timing.animations[0]) : this.find(name);
    if (a === undefined) return false;
    if (this.waiting.length > 0) this.changes += 1;
    this.waiting = [];
    if (a !== this.now || !this.playing() || restart) this.begin(a);
    return true;
  }

  /** Play as an animator's state says: from the start, or as if it had gone through `start` times already. False: the sheet lacks it, and nothing changed. */
  perform(name: string, loop: boolean, start = 0): boolean {
    const a = this.find(name);
    if (a === undefined) return false;
    this.waiting = [];
    this.begin(a, loop);
    if (start > 0) this.startAt(loop ? start % 1 : Math.min(1, start));
    if (loop) this.rounds = Math.floor(start);
    return true;
  }

  /** Play when the round that plays now ends, after what waits already; at once while nothing plays. */
  queue(name: string): boolean {
    const a = this.find(name);
    if (a === undefined) return false;
    if (!this.playing()) this.begin(a);
    else {
      this.waiting.push(name);
      this.changes += 1;
    }
    return true;
  }

  stop(): void {
    if (!this.held) this.changes += 1;
    this.held = true;
  }

  /** Show one frame of the sheet until an animation is played. */
  show(frame: string): void {
    if (this.single !== frame || this.waiting.length > 0) this.changes += 1;
    this.single = frame;
    this.waiting = [];
  }

  setSpeed(speed: number): void {
    const units = Math.round(speed * SPEED_UNITS);
    if (units !== this.units) this.changes += 1;
    this.units = units;
  }

  speed(): number {
    return this.units / SPEED_UNITS;
  }

  /** Go on from another sheet: in the same place of the animation of the same name, else at the start of that sheet's first. */
  setSheet(timing: SpriteTiming): void {
    const { now, single } = this;
    this.timing = timing;
    this.waiting = this.waiting.filter((n) => this.find(n) !== undefined);
    const same = now === null ? undefined : this.find(now.name);
    if (same !== undefined) return this.place(same, this.at, this.spent, this.ended);
    this.begin(timing.animations[0] ?? null);
    this.single = single;
  }

  /**
   * Play what another machine's plays; it stood so `late` steps ago. The same
   * one as here, started as often, goes on where it is here, unless it is far
   * behind.
   */
  follow(s: SpritePlayState, starts: number, late: number): void {
    if (starts === this.starts && s.animation === this.now?.name && late < this.hz / 2) {
      this.setSpeed(s.speed ?? 1);
      this.single = s.frame ?? null;
      this.held = s.held === true;
      this.waiting = (s.queue ?? []).filter((n) => this.find(n) !== undefined);
    } else {
      this.restore(s);
      this.pass(late);
    }
    this.starts = starts;
  }

  /** Stand at a place of an animation that may have changed since: past its end is its start, and one that had ended stands at its end. */
  private place(a: SpriteAnimationTiming, at: number, spent: number, ended: boolean): void {
    const round = this.roundSteps(a);
    this.now = a;
    this.ended = ended && !this.loops(a);
    this.at = this.ended ? round - 1 : at < round ? at : 0;
    const length = this.lengthAt(a, this.at);
    this.spent = this.ended ? length : Math.min(spent, length - 1);
  }

  /** Start somewhere in the round (`share`: 0 to 1), as if it had played up to there. */
  startAt(share: number): void {
    const a = this.now;
    if (a === null) return;
    let left = this.unitsTo(a, this.roundSteps(a));
    left = Math.min(left - 1, Math.floor(left * share));
    this.at = 0;
    for (; left >= this.lengthAt(a, this.at); this.at += 1) left -= this.lengthAt(a, this.at);
    this.spent = left;
  }

  /** One simulation step: the events of the steps that started in it. */
  step(): readonly string[] {
    if (this.now === null || !this.playing()) return NOTHING;
    if (this.spent !== NOT_BEGUN) return this.move(this.now, this.units);
    this.spent = 0;
    return this.now.steps[0]!.slice(1) as string[];
  }

  /** Many simulation steps at once that send nothing: a cutscene that is skipped ends as if it had been watched. */
  pass(steps: number): void {
    const a = this.now;
    if (a === null || steps < 1 || !this.playing()) return;
    let units = (this.spent === NOT_BEGUN ? steps - 1 : steps) * this.units;
    this.spent = Math.max(0, this.spent);
    if (this.loops(a) && this.waiting.length === 0) {
      // Whole rounds change nothing but their number.
      const round = this.unitsTo(a, this.roundSteps(a));
      this.rounds += Math.floor(units / round);
      units %= round;
    }
    this.move(a, units);
  }

  /** Go on by a time: the events of the steps that started in it. */
  private move(a: SpriteAnimationTiming, units: number): readonly string[] {
    this.spent += units;
    let sent: string[] | null = null;
    for (let end = this.lengthAt(a, this.at); this.spent >= end; end = this.lengthAt(a, this.at)) {
      const last = this.at + 1 >= this.roundSteps(a);
      if (last && this.waiting.length === 0 && !this.loops(a)) {
        // Played once: the last picture stays, its time at its end.
        this.ended = true;
        this.spent = end;
        break;
      }
      this.spent -= end;
      if (!last) this.at += 1;
      else {
        this.at = 0;
        this.rounds += 1;
        if (this.waiting.length > 0) {
          this.now = a = this.find(this.waiting.shift()!)!;
          this.rounds = 0;
        }
      }
      const row = a.steps[stepAt(a, this.at)]!;
      if (row.length > 1) (sent ??= []).push(...(row.slice(1) as string[]));
    }
    return sent ?? NOTHING;
  }

  /** Whether it comes to an end by itself, or has. */
  ends(): boolean {
    return this.now !== null && this.single === null && !this.loops(this.now);
  }

  /** Whether an animation plays (one at speed 0 does): not once it has reached its end, is held, or one frame shows. */
  playing(): boolean {
    return this.now !== null && !this.held && !this.ended && this.single === null;
  }

  animation(): string | null {
    return this.single !== null ? null : (this.now?.name ?? null);
  }

  frame(): string | null {
    return this.single;
  }

  /** The step that shows, from 0. */
  shown(): number {
    return this.now === null ? 0 : stepAt(this.now, this.at);
  }

  /** Seconds into the round, as at speed 1. */
  time(): number {
    const a = this.now;
    return a === null ? 0 : (this.unitsTo(a, this.at) + Math.max(0, this.spent)) / (SPEED_UNITS * this.hz);
  }

  /**
   * How often it will have gone through with the simulation step to come: 1 is
   * once, and going round again counts on. Who changes the animation at 1 does
   * so just as its last picture has been shown for all of its time.
   */
  progress(): number {
    const a = this.now;
    if (a === null || this.ended) return 1;
    if (this.spent === NOT_BEGUN) return 0;
    return this.rounds + (this.unitsTo(a, this.at) + this.spent + this.units) / this.unitsTo(a, this.roundSteps(a));
  }

  save(): SpritePlayState {
    return {
      ...(this.now !== null ? { animation: this.now.name } : {}),
      ...(this.single !== null ? { frame: this.single } : {}),
      ...(this.at !== 0 ? { at: this.at } : {}),
      ...(this.spent !== NOT_BEGUN ? { spent: this.spent } : {}),
      ...(this.rounds !== 0 ? { rounds: this.rounds } : {}),
      ...(this.loop !== null ? { loop: this.loop } : {}),
      ...(this.held ? { held: true as const } : {}),
      ...(this.ended ? { ended: true as const } : {}),
      ...(this.units !== SPEED_UNITS ? { speed: this.speed() } : {}),
      ...(this.waiting.length > 0 ? { queue: [...this.waiting] } : {}),
    };
  }

  /** Go on where a save stood. What the sheet no longer has starts anew: a sheet may have changed since. */
  restore(s: SpritePlayState): void {
    this.waiting = [];
    const a = s.animation === undefined ? undefined : this.find(s.animation);
    this.begin(a ?? this.timing.animations[0] ?? null);
    this.setSpeed(s.speed ?? 1);
    this.single = s.frame ?? null;
    this.held = s.held === true;
    if (a === undefined) return;
    this.waiting = (s.queue ?? []).filter((n) => this.find(n) !== undefined);
    this.loop = s.loop ?? null;
    this.rounds = s.rounds ?? 0;
    this.place(a, s.at ?? 0, s.spent ?? NOT_BEGUN, s.ended === true);
  }
}

/** Why a saved playback cannot be read (null: it can). Names the sheet lacks are no reason: the sheet may have changed since. */
export function spritePlayStateProblem(v: unknown): string | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return 'is not an object';
  const s = v as Record<string, unknown>;
  const text = (x: unknown): boolean => x === undefined || typeof x === 'string';
  const whole = (x: unknown, min: number): boolean => x === undefined || (Number.isSafeInteger(x) && (x as number) >= min);
  if (!text(s['animation']) || !text(s['frame'])) return 'names an animation and a frame by their names';
  if (!whole(s['at'], 0) || !whole(s['spent'], 0) || !whole(s['rounds'], 0)) return 'counts its time in whole numbers';
  if (s['loop'] !== undefined && typeof s['loop'] !== 'boolean') return 'goes round again or does not';
  if (s['speed'] !== undefined && (typeof s['speed'] !== 'number' || !Number.isFinite(s['speed']) || s['speed'] < 0)) return 'has a speed from 0';
  if ((s['held'] !== undefined && s['held'] !== true) || (s['ended'] !== undefined && s['ended'] !== true)) return 'holds or has ended, or says neither';
  if (s['queue'] !== undefined && !(Array.isArray(s['queue']) && s['queue'].every((x) => typeof x === 'string'))) return 'queues animations by their names';
  return null;
}
