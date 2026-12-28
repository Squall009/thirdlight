/**
 * How strongly a player's gamepad answers (its rumble, what its triggers do):
 * the game's saved setting, a menu's button, and the shell's memory of it, as
 * each reaches the gamepads.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SaveSchema } from '@thirdlight/project-model';
import type { PadRequest, Runtime } from '@thirdlight/runtime';

import { graphicsFixture } from './graphics-fixture';
import { createHostPads } from './host-pads';
import { startHostSaves } from './host-saves';
import { createShellController, type ShellDeps } from './shell';

const memory = (kv: Map<string, string>) => ({ get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v), remove: (k: string) => void kv.delete(k) });

describe('the saved setting', () => {
  const SETTINGS: NonNullable<SaveSchema['settings']> = [
    { key: 'shake', type: 'number', default: 0.5, engine: 'rumble' },
    { key: 'triggers', type: 'bool', default: true, engine: 'triggerEffects' },
  ];
  const start = (stored: object | null): object => {
    const applied: Record<string, number> = {};
    startHostSaves({
      schema: { version: 1, slots: 1, settings: SETTINGS },
      runtime: {} as Runtime,
      namespace: 'n',
      settingsStorage: memory(new Map(stored === null ? [] : [['n:project-settings', JSON.stringify(stored)]])),
      captureThumbnail: () => null,
      pictureWaits: () => false,
      graphics: graphicsFixture().graphics,
      setPadStrength: (of, strength) => void (applied[of] = strength),
      disposed: () => false,
    });
    return applied;
  };
  it('applies the fields\' defaults at start and what the player chose over them: a checkbox is all or nothing', () => {
    expect(start(null)).toEqual({ rumble: 0.5, triggerEffects: 1 });
    expect(start({ shake: 0, triggers: false })).toEqual({ rumble: 0, triggerEffects: 0 });
  });
});

describe('the shell\'s setSetting', () => {
  /** A visit to the game: its shell and gamepads, with what the browser kept of the visits before. */
  const visit = (kv: Map<string, string>) => {
    const pads = createHostPads({});
    const nothing = (): undefined => undefined;
    const shell = createShellController({
      shell: {},
      showScreen: nothing,
      setHud: nothing,
      setPaused: nothing,
      setHold: nothing,
      restart: nothing,
      sceneOp: nothing,
      goToScene: nothing,
      listedScene: () => 0,
      saves: null,
      pauseAllowed: () => true,
      modePauseScreen: nothing,
      pausePanel: () => null,
      graphics: graphicsFixture().graphics,
      pads,
      storage: memory(kv),
      namespace: 'g',
      prompts: () => '',
      log: nothing,
    } as unknown as ShellDeps);
    return { pads, shell, set: (setting: 'rumble' | 'triggerEffects', how: object = {}) => shell.engine({ do: 'engine', action: 'setSetting', setting, ...how }) };
  };
  it('a value sets it, a step moves it by a tenth between nothing and all; it is shown, kept and applied again next time', () => {
    const kv = new Map<string, string>();
    const first = visit(kv);
    expect(first.shell.values()).toMatchObject({ rumble: 1, triggerEffects: 1 });
    first.set('rumble');
    expect(first.pads.strength('rumble')).toBe(1);
    first.set('rumble', { step: -1 });
    first.set('rumble', { step: -1 });
    first.set('triggerEffects', { value: 0 });
    expect(first.shell.values()).toMatchObject({ rumble: 0.8, triggerEffects: 0 });
    const next = visit(kv);
    expect([next.pads.strength('rumble'), next.pads.strength('triggerEffects')]).toEqual([0.8, 0]);
  });
});

describe('what scripts ask of the gamepads', () => {
  it('is felt by nobody while the game stands still; a script that asks for too much is told so once', () => {
    const played: [number, boolean][] = [];
    const pads = createHostPads({ playPads: (requests, still) => void played.push([requests.length, still]) });
    const shake: PadRequest = { op: 'rumble', strong: 1, weak: 1, seconds: 1, player: null };
    const runtime = (isPaused: boolean, asked: number, dropped = 0): Runtime => ({ isPaused, takePadRequests: () => ({ requests: Array.from({ length: asked }, () => shake), dropped }) }) as unknown as Runtime;
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pads.service(runtime(false, 2), null);
    pads.service(runtime(true, 0), null);
    pads.service(runtime(false, 64, 5), null);
    pads.service(runtime(false, 64, 5), null);
    expect(played).toEqual([[2, false], [0, true], [64, false], [64, false]]);
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });
});
