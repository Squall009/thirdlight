/**
 * The player's gamepad past its buttons and sticks, as scripts use it
 * (`ctx.input`, a player's `input`): it shakes, its triggers push back against
 * the finger on them (a gamepad with adaptive triggers), and it tells of the
 * fingers on its touchpad.
 *
 * The fingers are input like any other and ride on the frame. Of what a
 * gamepad is made to do nothing comes back into the simulation: a script
 * cannot tell whether it shook, so a recording plays the same with another
 * gamepad, or with none. Those requests leave with the frame
 * (`Runtime.takePadRequests`), and the page plays them on the gamepad of the
 * player they are for. In an online game a request is made at that player's
 * machine (`OnlineCalls.pad`).
 */
import { isPlainObject } from '@thirdlight/shared';

import type { ActionFrame } from './actions';
import type { TouchSample } from './input-values';

/** The triggers one request is about. */
export const PAD_TRIGGER_SIDES = ['left', 'right', 'both'] as const;
export type PadTriggerSide = (typeof PAD_TRIGGER_SIDES)[number];

/**
 * What a trigger does under a finger. A place is how far it is pulled (0: not
 * at all, 1: all the way), a strength is 0–1.
 *
 * - `resistance`: it pushes back from a place on;
 * - `click`: it pushes back between two places and then gives way, as a gun's does;
 * - `vibration`: it shakes from a place on, so many times a second.
 */
export type PadTriggerEffect =
  | { readonly kind: 'resistance'; readonly from: number; readonly strength: number }
  | { readonly kind: 'click'; readonly from: number; readonly to: number; readonly strength: number }
  | { readonly kind: 'vibration'; readonly from: number; readonly strength: number; readonly frequency: number };

export type PadOutput =
  /** Both motors for some seconds: the strong one shakes slowly and heavily, the weak one fast and finely. */
  | { readonly op: 'rumble'; readonly strong: number; readonly weak: number; readonly seconds: number }
  | { readonly op: 'stopRumble' }
  /** Stays until the next one (null: the trigger moves freely). */
  | { readonly op: 'trigger'; readonly side: PadTriggerSide; readonly effect: PadTriggerEffect | null }
  /** A script reads the fingers on the touchpad (not every gamepad tells of them unasked). */
  | { readonly op: 'touchpad' }
  /** The player left the game: nothing is asked of their gamepad, nor of that of whoever gets their number. */
  | { readonly op: 'gone' }
  /** Another run began: nothing is asked of any gamepad. */
  | { readonly op: 'newRun' };

/** A request and whose gamepad it is for (null: nobody plays at this machine, whoever comes first is meant). */
export type PadRequest = PadOutput & { readonly player: number | null };

/** The longest one rumble goes on (s). */
export const RUMBLE_SECONDS_MAX = 10;
/** The fastest a trigger shakes (times a second). */
export const TRIGGER_FREQUENCY_MAX = 200;
/** Requests that may wait for the host (more are dropped, and said). */
export const PAD_REQUESTS_MAX = 64;
/** Steps after which a trigger's effect asked for again and again is sent once more: who came to play in between has it too. */
const REPEAT_STEPS = 60;

function amount(value: unknown, what: string, max = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${what} is a number from 0 to ${max} (got ${JSON.stringify(String(value)).slice(0, 40)})`);
  return Math.min(max, Math.max(0, value));
}

function sideOf(value: unknown): PadTriggerSide {
  if (!(PAD_TRIGGER_SIDES as readonly unknown[]).includes(value)) throw new Error(`a trigger is 'left', 'right' or 'both' (got ${JSON.stringify(String(value)).slice(0, 40)})`);
  return value as PadTriggerSide;
}

/** The requests as scripts make them: what is no number is an error of the script's, what is out of range is brought into it. */
export const padOutputs = Object.freeze({
  rumble: (strong: unknown, weak: unknown, seconds: unknown): PadOutput =>
    Object.freeze({ op: 'rumble', strong: amount(strong, 'the strong rumble'), weak: amount(weak, 'the weak rumble'), seconds: amount(seconds, "a rumble's seconds", RUMBLE_SECONDS_MAX) }),
  resistance: (side: unknown, from: unknown, strength: unknown): PadOutput =>
    Object.freeze({ op: 'trigger', side: sideOf(side), effect: Object.freeze({ kind: 'resistance', from: amount(from, 'where the resistance starts'), strength: amount(strength, 'the resistance') }) }),
  click: (side: unknown, from: unknown, to: unknown, strength: unknown): PadOutput =>
    Object.freeze({ op: 'trigger', side: sideOf(side), effect: Object.freeze({ kind: 'click', from: amount(from, 'where the click starts'), to: amount(to, 'where the click gives way'), strength: amount(strength, "the click's strength") }) }),
  vibration: (side: unknown, from: unknown, strength: unknown, frequency: unknown): PadOutput =>
    Object.freeze({ op: 'trigger', side: sideOf(side), effect: Object.freeze({ kind: 'vibration', from: amount(from, 'where the vibration starts'), strength: amount(strength, 'the vibration'), frequency: amount(frequency, 'the vibrations a second', TRIGGER_FREQUENCY_MAX) }) }),
  free: (side: unknown): PadOutput => Object.freeze({ op: 'trigger', side: sideOf(side), effect: null }),
});
const STOP_RUMBLE: PadOutput = Object.freeze({ op: 'stopRumble' });
const READS_TOUCHPAD: PadOutput = Object.freeze({ op: 'touchpad' });

/** A request another machine sent, made anew from its parts (null: nonsense). */
export function padRequestOf(raw: unknown): PadRequest | null {
  if (!isPlainObject(raw)) return null;
  const { player, effect } = raw;
  if (player !== null && !Number.isInteger(player)) return null;
  const made = (): PadOutput | null => {
    if (raw['op'] === 'rumble') return padOutputs.rumble(raw['strong'], raw['weak'], raw['seconds']);
    if (raw['op'] === 'stopRumble') return STOP_RUMBLE;
    if (raw['op'] !== 'trigger') return null;
    if (effect === null) return padOutputs.free(raw['side']);
    if (!isPlainObject(effect)) return null;
    if (effect['kind'] === 'resistance') return padOutputs.resistance(raw['side'], effect['from'], effect['strength']);
    if (effect['kind'] === 'click') return padOutputs.click(raw['side'], effect['from'], effect['to'], effect['strength']);
    return effect['kind'] === 'vibration' ? padOutputs.vibration(raw['side'], effect['from'], effect['strength'], effect['frequency']) : null;
  };
  try {
    const output = made();
    return output === null ? null : { ...output, player: player as number | null };
  } catch {
    return null;
  }
}

/** A finger on the player's gamepad's touchpad as a script reads it (`ctx.input.touches()`). */
export interface BehaviorTouch {
  /** The same for as long as the finger stays down. */
  readonly id: number;
  /** 0 (left) – 1 (right) of the touchpad. */
  readonly x: number;
  /** 0 (top) – 1 (bottom) of the touchpad. */
  readonly y: number;
  /** Movement since the last step, as shares of the touchpad's width / height (y down). */
  readonly dx: number;
  readonly dy: number;
}

/** What a script does with the player's gamepad and reads from it past its buttons and sticks (part of `ctx.input`). */
export interface BehaviorGamepad {
  /**
   * Shake the player's gamepad — the strong motor (slow and heavy) and the weak one (fast and fine), 0–1 each, for some seconds (at most 10). Rumbles that overlap do not add up: the strongest is felt. Nothing happens while the player uses the keyboard, or with a gamepad that cannot shake (`device().rumble`); how strongly it shakes at most is the player's setting.
   * @graphNode Rumble
   * @graphDefault strong 1
   * @graphDefault weak 1
   * @graphDefault seconds 0.2
   */
  rumble(strong: number, weak: number, seconds: number): void;
  /**
   * Stop shaking the player's gamepad.
   * @graphNode Stop rumble
   */
  stopRumble(): void;
  /**
   * Have a trigger push back against the finger from a place on (0: not pulled, 1: pulled all the way), 0–1 strong. An effect stays until the next one, `clearTrigger` or a new run. Only a gamepad with adaptive triggers has them (`device().triggers`).
   * @graphNode Trigger resistance
   * @graphDefault side right
   * @graphDefault from 0.3
   * @graphDefault strength 0.5
   */
  setTriggerResistance(side: 'left' | 'right' | 'both', from: number, strength: number): void;
  /**
   * Have a trigger push back between two places and then give way, as a gun's does (0–1: how far it is pulled, how strong). Stays as `setTriggerResistance` does.
   * @graphNode Trigger click
   * @graphDefault side right
   * @graphDefault from 0.4
   * @graphDefault to 0.6
   * @graphDefault strength 0.8
   */
  setTriggerClick(side: 'left' | 'right' | 'both', from: number, to: number, strength: number): void;
  /**
   * Have a trigger shake under the finger from a place on, so many times a second (at most 200). Stays as `setTriggerResistance` does.
   * @graphNode Trigger vibration
   * @graphDefault side right
   * @graphDefault from 0.2
   * @graphDefault strength 0.5
   * @graphDefault frequency 20
   */
  setTriggerVibration(side: 'left' | 'right' | 'both', from: number, strength: number, frequency: number): void;
  /**
   * Let a trigger move freely again.
   * @graphNode Clear trigger
   * @graphDefault side both
   */
  clearTrigger(side: 'left' | 'right' | 'both'): void;
  /**
   * The fingers on the touchpad of the player's gamepad (at most two), in the order they were put down; none for a gamepad without one (`device().touchpad`), and for a player at another machine.
   * @graphNode skip a list of records; a graph reads Touchpad finger
   */
  touches(): readonly BehaviorTouch[];
  /**
   * One finger on the touchpad of the player's gamepad — where it is (x, y 0–1 from the top left) and how far it moved since the last step; null while it is not there. 0 (or nothing) is the finger put down first, 1 the second.
   * @graphPure
   * @graphNode Touchpad finger
   * @graphDefault finger 0
   */
  touch(finger?: number): BehaviorTouch | null;
}

const NO_TOUCHES: readonly BehaviorTouch[] = Object.freeze([]);
const touchViews = new WeakMap<readonly TouchSample[], readonly BehaviorTouch[]>();
function touchesOf(frame: ActionFrame): readonly BehaviorTouch[] {
  const { touch } = frame;
  if (touch === undefined) return NO_TOUCHES;
  let views = touchViews.get(touch);
  if (views === undefined) touchViews.set(touch, (views = Object.freeze(touch.map((t) => Object.freeze({ id: t.id, x: t.x, y: t.y, dx: t.dx ?? 0, dy: t.dy ?? 0 })))));
  return views;
}

/** That part of an input view: the frame its fingers are in, and whatever takes the requests for its player's gamepad. */
export const gamepadOf = (frame: ActionFrame, ask: (output: PadOutput) => void): BehaviorGamepad => ({
  rumble: (strong, weak, seconds) => ask(padOutputs.rumble(strong, weak, seconds)),
  stopRumble: () => ask(STOP_RUMBLE),
  setTriggerResistance: (side, from, strength) => ask(padOutputs.resistance(side, from, strength)),
  setTriggerClick: (side, from, to, strength) => ask(padOutputs.click(side, from, to, strength)),
  setTriggerVibration: (side, from, strength, frequency) => ask(padOutputs.vibration(side, from, strength, frequency)),
  clearTrigger: (side) => ask(padOutputs.free(side)),
  touches: () => {
    ask(READS_TOUCHPAD);
    return touchesOf(frame);
  },
  touch: (finger = 0) => {
    ask(READS_TOUCHPAD);
    return touchesOf(frame)[finger] ?? null;
  },
});

/** What scripts asked of the gamepads since the host last took it. */
export class PadRequests {
  private queue: PadRequest[] = [];
  private dropped = 0;
  /** The effect asked for last on each trigger of a player, and in which step: a script may ask for it at every one. */
  private readonly effects = new Map<number | null, Partial<Record<'left' | 'right', { readonly text: string; readonly step: number }>>>();
  private readonly touchpads = new Set<number | null>();
  /** What carries a request out (an online game: at the machine of the player it is for). */
  carry: (request: PadRequest) => void = (request) => this.push(request);

  constructor(
    private readonly step: () => number,
    /** The number of the first player at this machine (null: nobody plays here). */
    private readonly firstHere: () => number | null,
  ) {}

  /** A script asks something of a player's gamepad. */
  ask(player: number | null, output: PadOutput): void {
    if (output.op === 'touchpad') {
      if (!this.touchpads.has(player)) this.push({ ...output, player });
      this.touchpads.add(player);
    } else if (output.op !== 'trigger' || this.isNews(player, output.side, output.effect)) this.carry({ ...output, player });
  }

  private isNews(player: number | null, side: PadTriggerSide, effect: PadTriggerEffect | null): boolean {
    const step = this.step();
    const text = JSON.stringify(effect);
    const theirs = this.effects.get(player) ?? {};
    this.effects.set(player, theirs);
    let news = false;
    for (const one of side === 'both' ? (['left', 'right'] as const) : [side]) {
      const last = theirs[one];
      if (last !== undefined && last.text === text && step - last.step < REPEAT_STEPS) continue;
      theirs[one] = { text, step };
      news = true;
    }
    return news;
  }

  /** A request for a player at this machine (null: the first one) waits for the host. */
  push(request: PadRequest): void {
    if (this.queue.length >= PAD_REQUESTS_MAX) this.dropped += 1;
    else this.queue.push(request.player === null ? { ...request, player: this.firstHere() } : request);
  }

  /** These players left: whoever gets their numbers begins with a gamepad at rest, and what is asked for them is news. */
  forget(slots: ReadonlySet<number>): void {
    for (const player of slots) {
      this.queue.push({ op: 'gone', player });
      this.effects.delete(player);
    }
    // The first one here may be somebody else now.
    this.effects.delete(null);
  }

  /** What waits, and how many were dropped (nothing does any more). */
  take(): { readonly requests: readonly PadRequest[]; readonly dropped: number } {
    const out = { requests: this.queue, dropped: this.dropped };
    if (this.queue.length > 0) this.queue = [];
    this.dropped = 0;
    return out;
  }

  /** Another run begins with every gamepad at rest. */
  newRun(): void {
    this.effects.clear();
    this.queue = [{ op: 'newRun', player: null }];
    this.dropped = 0;
  }
}
