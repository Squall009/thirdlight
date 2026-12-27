/**
 * The players' gamepads past their buttons and sticks: what scripts have them
 * do is played on the gamepad each player has in hand, as strongly as they
 * want it.
 *
 * What was asked for belongs to the player, not to the gamepad: whoever takes
 * another one, or comes back from the keyboard, goes on with it there, and
 * the one put down stops. While the game stands still or its page is hidden
 * nothing is felt, and a rumble then goes on where it was.
 *
 * The binding polls the gamepads and says whose is whose. Every gamepad
 * rumbles that the browser gives motors; what only a direct connection gives
 * (what triggers do, the fingers on a touchpad, the rumble of a gamepad the
 * browser gives none for) comes from the links to them, which are asked for
 * once a game uses it.
 */
import type { PadRequest, PadTriggerEffect, SettingsPadBinding } from '@thirdlight/runtime';

import type { PadState } from './actions';
import { clipDeviceId } from './browser-pads';
import { isLinkable, type createPadLinks } from './pad-links';
import { createMotors, createRumbleMix, type PadActuator, type RumbleLevel } from './pad-rumble';

/** What a gamepad can do past its buttons and sticks (each true or absent). */
export interface PadAbilities {
  readonly rumble?: true;
  readonly triggers?: true;
  readonly touchpad?: true;
  /** It could do more, once the player lets the game use it directly. */
  readonly connectable?: true;
  /** The browser is about to ask them for it, or waits for a click or a key to do so. */
  readonly connecting?: true;
  /** That did not work the last time. */
  readonly connectFailed?: true;
}
/** What a gamepad used directly can do. */
const LINKED_ABILITIES: PadAbilities = Object.freeze({ rumble: true, triggers: true, touchpad: true });

/** What a player's gamepad is made to do now, before their own setting of how strongly. */
export interface PadNow {
  /** The player's number (null: a game of one player). */
  readonly player: number | null;
  readonly rumble: RumbleLevel | null;
  /** What its triggers do under a finger (null: they move freely). */
  readonly left: PadTriggerEffect | null;
  readonly right: PadTriggerEffect | null;
}

export interface PadExtrasHost {
  now(): number;
  /** The gamepad a player has in hand, by its slot in the poll (null: none); the first player here is asked for by number or as null. */
  padOf(player: number | null): number | null;
  /** The page is hidden. */
  hidden(): boolean;
}

/** What scripts asked of one player's gamepad. */
interface Asked {
  readonly mix: ReturnType<typeof createRumbleMix>;
  left: PadTriggerEffect | null;
  right: PadTriggerEffect | null;
}

/** The most one frame counts for a rumble (ms): a page that slept goes on where it was. */
const FRAME_MS_MAX = 250;
/** No frame for so long (ms): the game has ended, on an error say, and lets go of the gamepads. */
const ENDED_MS = 1000;

const motorsOf = (pad: Gamepad | null): PadActuator | null => {
  // Not every browser has them, whatever its typings say, and some have no more than a single pulse.
  const motors = (pad as { readonly vibrationActuator?: (Partial<PadActuator> & { readonly effects?: readonly string[] }) | null } | null)?.vibrationActuator;
  return typeof motors?.playEffect === 'function' && (motors.effects === undefined || motors.effects.includes('dual-rumble')) ? (motors as PadActuator) : null;
};

export function createPadExtras(host: PadExtrasHost, links: ReturnType<typeof createPadLinks>) {
  let polled: ArrayLike<Gamepad | null> = [];
  /** The first player's number (null: a game of one player, or nobody plays here). */
  let first: number | null = null;
  const asked = new Map<number | null, Asked>();
  /** The gamepads told to do something, by slot. */
  const driven = new Map<number, { readonly id: string; readonly motors: ReturnType<typeof createMotors> }>();
  const strengths: Record<SettingsPadBinding, number> = { rumble: 1, triggerEffects: 1 };
  let framedAt = 0;
  let watch: ReturnType<typeof setTimeout> | undefined;
  /** The game stands still, or nobody looks at it. */
  let quiet = false;

  const padAt = (slot: number | null): Gamepad | null => {
    const pad = slot === null ? null : (polled[slot] ?? null);
    return pad === null || pad.connected === false ? null : pad;
  };
  const askedOf = (player: number | null): Asked => {
    const whose = player ?? first;
    let a = asked.get(whose);
    if (a === undefined) asked.set(whose, (a = { mix: createRumbleMix(), left: null, right: null }));
    return a;
  };
  const take = (r: PadRequest): void => {
    if (r.op === 'touchpad' || (r.op === 'trigger' && r.effect !== null)) links.want();
    if (r.op === 'newRun') asked.clear();
    else if (r.op === 'rumble') askedOf(r.player).mix.add(r.strong, r.weak, r.seconds);
    else if (r.op === 'stopRumble') askedOf(r.player).mix.clear();
    else if (r.op === 'trigger') {
      const a = askedOf(r.player);
      if (r.side !== 'right') a.left = r.effect;
      if (r.side !== 'left') a.right = r.effect;
    }
  };
  /** An effect as the player feels it now (null: not at all). */
  const felt = (effect: PadTriggerEffect | null): PadTriggerEffect | null =>
    quiet || effect === null || strengths.triggerEffects <= 0 ? null : strengths.triggerEffects === 1 ? effect : { ...effect, strength: effect.strength * strengths.triggerEffects };
  /** Have a gamepad do what its player's scripts asked for. */
  const drive = (slot: number, pad: Gamepad, a: Asked, now: number): void => {
    let d = driven.get(slot);
    // (Another gamepad in the same place was told nothing yet.)
    if (d === undefined || d.id !== pad.id) driven.set(slot, (d = { id: pad.id, motors: createMotors() }));
    links.at(slot)?.triggers(felt(a.left), felt(a.right));
    const motors = motorsOf(pad);
    const { strong, weak, left } = a.mix.level();
    if (motors === null) {
      if (left > 0 && isLinkable(pad)) links.want();
      return;
    }
    if (quiet) d.motors.halt(motors);
    else d.motors.drive(motors, { strong: strong * strengths.rumble, weak: weak * strengths.rumble, left }, now);
  };
  /** A gamepad does nothing any more. */
  const rest = (slot: number): void => {
    const d = driven.get(slot);
    const pad = padAt(slot);
    driven.delete(slot);
    links.at(slot)?.triggers(null, null);
    if (d !== undefined && pad !== null && pad.id === d.id) d.motors.halt(motorsOf(pad));
  };
  const stop = (): void => {
    for (const slot of [...driven.keys()]) rest(slot);
    links.rest();
  };
  /** While a gamepad is told something: a game that ends tells nobody. */
  const keepWatch = (): void => {
    if (watch !== undefined || driven.size === 0) return;
    watch = setTimeout(() => {
      watch = undefined;
      if (host.now() - framedAt >= ENDED_MS) stop();
      else keepWatch();
    }, ENDED_MS);
  };

  return {
    /** Every poll of the gamepads goes through here, before anything else reads it. */
    poll(list: ArrayLike<Gamepad | null>): ArrayLike<Gamepad | null> {
      polled = links.merge(list);
      return polled;
    },
    /** The polled gamepads' states with what the fingers on their touchpads did since the last call. */
    touched(states: (PadState | null)[]): (PadState | null)[] {
      const now = host.now();
      return states.map((state, slot) => {
        const touch = state === null ? null : (links.at(slot)?.touch(now) ?? null);
        return state === null || touch === null ? state : { ...state, touch };
      });
    },
    /** The id of the gamepad in a slot, clipped (null: none is there). */
    idAt(slot: number): string | null {
      const pad = padAt(slot);
      return pad === null ? null : clipDeviceId(pad.id);
    },
    /** The slots gamepads are in. */
    slots: (): readonly number[] => Array.from(polled, (_, slot) => slot).filter((slot) => padAt(slot)?.mapping === 'standard'),
    /** Who plays here now, by number, the first of them first (null: a game of one player). What was asked for somebody who left goes with them. */
    here(slots: readonly number[] | null): void {
      const now = slots?.[0] ?? null;
      const alone = asked.get(null);
      if (now !== null && alone !== undefined) {
        asked.delete(null);
        asked.set(now, alone);
      }
      first = now;
      for (const player of [...asked.keys()]) if (player !== null && slots?.includes(player) !== true) asked.delete(player);
    },
    /** Once per host frame: what scripts asked for since the last one (`still`: the game stands still). */
    play(requests: readonly PadRequest[], still: boolean): void {
      const now = host.now();
      const ms = Math.min(FRAME_MS_MAX, Math.max(0, now - framedAt));
      framedAt = now;
      if (!still) for (const a of asked.values()) a.mix.pass(ms);
      for (const r of requests) take(r);
      quiet = still || host.hidden();
      const inHand = new Set<number>();
      for (const [player, a] of asked) {
        const slot = host.padOf(player);
        const pad = padAt(slot);
        if (slot === null || pad === null) continue;
        inHand.add(slot);
        drive(slot, pad, a, now);
      }
      for (const slot of [...driven.keys()]) if (!inHand.has(slot)) rest(slot);
      keepWatch();
    },
    /** How strongly the gamepads answer (0–1). */
    setStrength(of: SettingsPadBinding, strength: number): void {
      strengths[of] = strength;
    },
    /** What the gamepad in a slot can do past its buttons and sticks (undefined: nothing). */
    abilities(slot: number | null): PadAbilities | undefined {
      if (links.at(slot) !== null) return LINKED_ABILITIES;
      const pad = padAt(slot);
      const rumble = motorsOf(pad) === null ? {} : { rumble: true as const };
      if (pad === null || !links.possible || !isLinkable(pad)) return 'rumble' in rumble ? rumble : undefined;
      return { ...rumble, connectable: true, ...(links.asking() ? { connecting: true } : {}), ...(links.failed() ? { connectFailed: true } : {}) };
    },
    /** What every player's gamepad is made to do now (nobody's: left out). */
    now(): readonly PadNow[] {
      if (quiet) return [];
      return [...asked].flatMap(([player, { mix, left, right }]) => {
        const { strong, weak, left: ms } = mix.level();
        const rumble = ms > 0 ? { strong, weak } : null;
        return rumble === null && left === null && right === null ? [] : [{ player, rumble, left, right }];
      });
    },
    /** Every gamepad stands still at once (the page is hidden or goes away); what was asked for goes on at the next frame. */
    stop,
    /** The game's controls read a gamepad's touchpad. */
    readTouchpads: links.want,
    /** The player wants their gamepad used directly. */
    connect: links.connect,
    end(): void {
      clearTimeout(watch);
      stop();
      links.end();
    },
  };
}
