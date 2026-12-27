/**
 * The device the first player at this machine used last: the keyboard with
 * the mouse (until a gamepad's button or stick moves), or a gamepad. The
 * prompts name its controls, the cursor hides while a gamepad drives, and
 * what scripts have the player's gamepad do is done by that one.
 */
import { VIRTUAL_PAD_ID } from '@thirdlight/project-model/input';

import type { PadAbilities } from './pad-extras';
import type { PlayerDevice } from './player-devices';

/** The device used last, and the gamepad's id (null: none was used yet). */
export interface DeviceInUse {
  device: 'keyboard' | 'gamepad';
  gamepadId: string | null;
  /**
   * What the player's gamepad can do past its buttons: the one they used last, or the one that is there while they are
   * on the keyboard (who clicks a button about their gamepad has the mouse in hand). Absent: nothing, or there is none.
   */
  pad?: PadAbilities;
}

export interface DeviceInUseHost {
  /** The keyboard and the mouse are another player's. */
  keyboardTaken(): boolean;
  /** The first player plays on the gamepad in this slot. */
  playsOn(slot: number): void;
  /** That gamepad is not theirs to use. */
  isTaken(slot: number): boolean;
  /** The id of the gamepad in a slot (null: none is there). */
  idAt(slot: number): string | null;
  /** The slots gamepads are in. */
  slots(): readonly number[];
  abilities(slot: number | null): PadAbilities | undefined;
}

/** Nothing is felt on a virtual pad (an input exercise's): what a game asks of it, an observer is told. Fingers on its touchpad the exercise names. */
const VIRTUAL_PAD_ABILITIES: PadAbilities = Object.freeze({ rumble: true, triggers: true, touchpad: true });

export function createDeviceInUse(host: DeviceInUseHost) {
  let device: 'keyboard' | 'gamepad' = 'keyboard';
  let gamepadId: string | null = null;
  /** The slot of that gamepad (null: it has none, or it was only heard of). */
  let slot: number | null = null;
  /** The slot of the gamepad they have in hand (null: they play on the keyboard, or it is gone). */
  const padSlot = (): number | null => (device === 'gamepad' ? lastSlot() : null);
  /** The slot of the gamepad they used last (null: it is gone). */
  const lastSlot = (): number | null =>
    // (Another gamepad may sit in its slot by now, or another player has it.)
    slot !== null && host.idAt(slot) === gamepadId && !host.isTaken(slot) ? slot : null;
  return {
    now: (): 'keyboard' | 'gamepad' => device,
    keyboard(): void {
      if (!host.keyboardTaken()) device = 'keyboard';
    },
    gamepad(id: string, at?: number): void {
      device = 'gamepad';
      if (at !== undefined || id !== gamepadId) slot = at ?? null;
      gamepadId = id;
      if (at !== undefined) host.playsOn(at);
    },
    /** Another is the first player now, and goes on playing on what they had (null: they had nothing yet). */
    goesOnWith(theirs: PlayerDevice | null): void {
      if (theirs === null) return;
      device = theirs === 'keyboard' ? 'keyboard' : 'gamepad';
      if (theirs !== 'keyboard') [slot, gamepadId] = [theirs, host.idAt(theirs)];
    },
    /** Somebody else asks to play on the keyboard: they are not on it. */
    notKeyboard(): void {
      device = 'gamepad';
    },
    padSlot,
    info(): DeviceInUse {
      const pad = device === 'gamepad' && gamepadId === VIRTUAL_PAD_ID ? VIRTUAL_PAD_ABILITIES : host.abilities(lastSlot() ?? host.slots().find((at) => !host.isTaken(at)) ?? null);
      return { device, gamepadId, ...(pad !== undefined ? { pad } : {}) };
    },
  };
}
