/**
 * What scripts ask of the player's input devices, carried out after each
 * frame: rebinding, and what the players' gamepads do past their buttons,
 * which the input owner plays as strongly as the player wants it.
 */
import type { PadNow } from '@thirdlight/input';
import type { PadRequest, Runtime, SettingsPadBinding } from '@thirdlight/runtime';

import type { HostInputOwner } from './host-types';
import type { InputBindingsController } from './rebind';

export interface HostPads {
  /** How strongly the gamepads answer: their rumble, what their triggers do (0–1, 0: not at all). */
  strength(of: SettingsPadBinding): number;
  setStrength(of: SettingsPadBinding, strength: number): void;
  /** After each frame: the rebind timeout, the device used last, and what scripts asked for since the last one. */
  service(rt: Runtime, bindings: InputBindingsController | null): void;
  /** What the gamepads are made to do now, for observers (absent: nothing). */
  observe(): { gamepads?: readonly PadNow[] };
}

const NONE: readonly PadRequest[] = Object.freeze([]);

export function createHostPads(input: Pick<HostInputOwner, 'playPads' | 'setPadStrength' | 'padsNow'>): HostPads {
  const strengths: Record<SettingsPadBinding, number> = { rumble: 1, triggerEffects: 1 };
  let warned = false;
  return {
    strength: (of) => strengths[of],
    setStrength(of, strength) {
      strengths[of] = strength;
      input.setPadStrength?.(of, strength);
    },
    service(rt, bindings) {
      const asked = rt.takeBindingRequests?.();
      if (bindings !== null) {
        bindings.tick();
        if (asked !== undefined && asked.requests.length > 0) bindings.handle(asked.requests);
        if (asked !== undefined && asked.dropped > 0) console.warn(`[game-host] ${asked.dropped} binding request(s) dropped: at most 8 a step`);
      }
      const taken = rt.takePadRequests?.();
      // Nothing is felt in a menu, or while the game is paused.
      input.playPads?.(taken?.requests ?? NONE, rt.isPaused === true);
      if (warned || taken === undefined || taken.dropped === 0) return;
      warned = true;
      console.warn(`[game-host] scripts ask more of the gamepads than a frame takes: ${taken.dropped} request(s) dropped (said once)`);
    },
    observe() {
      const now = input.padsNow?.() ?? [];
      return now.length === 0 ? {} : { gamepads: now };
    },
  };
}
