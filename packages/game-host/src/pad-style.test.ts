/**
 * The pad button style a player chooses: the one resolver (each style over a
 * detected pad), the bindings controller (labels, the device's family and
 * detected family, the actions sent again, indices untouched; the keyboard
 * and the auto path exactly as without a style), an input exercise's virtual
 * pad, the saved setting that applies it and the shell's setSetting.
 */
import { describe, expect, it } from 'vitest';
import { PAD_STYLES, VIRTUAL_PAD_ID, type PadStyle, type SaveSchema } from '@thirdlight/project-model';
import { validateInputStatus, type InputStatusEntry, type Runtime } from '@thirdlight/runtime';

import { bindingGlyph, gamepadFamily, padButtonGlyph, padFamily } from './glyphs';
import { graphicsFixture } from './graphics-fixture';
import { startHostSaves } from './host-saves';
import type { ConfigData } from './input-bindings';
import { createInputBindings, createPadStyleHolder } from './rebind';
import { RelayActionSource } from './relay-input';
import { createShellController, type ShellDeps } from './shell';

const CONFIG: ConfigData = {
  actions: [
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'Space' }, { kind: 'gamepadButton', button: 0 }] },
    { name: 'back', type: 'button', map: 'ui', bindings: [{ kind: 'key', code: 'Escape' }, { kind: 'gamepadButton', button: 1 }] },
  ],
};
/** A DualSense as Steam Input presents it on Windows: an XInput pad. */
const STEAM_PAD = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)';
const DUALSENSE = 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)';
const SOUTH: Readonly<Record<string, string>> = { xbox: 'A', playstation: 'Cross', switch: 'B', generic: 'A' };

function owner() {
  const o = { device: 'keyboard' as 'keyboard' | 'gamepad', padId: null as string | null, frame: null as (() => InputStatusEntry | undefined) | null, configured: 0 };
  return Object.assign(o, {
    input: {
      configure: () => void (o.configured += 1),
      activeDeviceInfo: () => ({ device: o.device, gamepadId: o.padId }),
      setFrameInput: (f: (() => InputStatusEntry | undefined) | null) => void (o.frame = f),
    },
  });
}

describe('padFamily', () => {
  it('auto is the detected family; every other style is its own family, over any detected pad', () => {
    expect(PAD_STYLES).toEqual(['auto', 'xbox', 'playstation', 'switch', 'generic']);
    for (const id of [STEAM_PAD, DUALSENSE, null]) expect(padFamily('auto', id)).toBe(gamepadFamily(id));
    for (const style of PAD_STYLES.filter((s) => s !== 'auto')) {
      expect(padFamily(style, STEAM_PAD)).toBe(style);
      expect(padButtonGlyph(0, padFamily(style, STEAM_PAD)).label).toBe(SOUTH[style]);
    }
  });
});

describe('the bindings controller with a pad style', () => {
  it('each style over a Steam-presented pad: labels and family follow, detectedFamily stays, button indices and bindings do not move', () => {
    for (const style of PAD_STYLES) {
      const f = owner();
      const b = createInputBindings({ defaults: CONFIG, input: f.input });
      f.device = 'gamepad';
      f.padId = STEAM_PAD;
      b.tick();
      f.frame!();
      const rev = b.revision();
      const configured = f.configured;
      b.setPadStyle(style);
      const shown = style === 'auto' ? 'xbox' : style;
      if (style === 'auto') {
        // The same style again changes nothing.
        expect(b.revision()).toBe(rev);
        expect(f.frame!()).toBeUndefined();
      } else {
        expect(b.revision()).toBeGreaterThan(rev);
        const entry = f.frame!()!;
        expect(validateInputStatus(entry).ok).toBe(true);
        // The actions go again (prompts refresh without a device change) and the device says what is shown.
        expect(entry.actions!.find((a) => a.name === 'jump')!.bindings[1]!.label).toBe(SOUTH[shown]);
        expect(entry.device).toEqual({ kind: 'gamepad', id: STEAM_PAD, family: shown, detectedFamily: 'xbox' });
      }
      expect(b.device().family).toBe(shown);
      expect(b.glyph('jump')!.label).toBe(SOUTH[shown]);
      expect(b.observe()).toMatchObject({ padStyle: style, family: shown, detectedFamily: 'xbox' });
      // Display only: the bindings (button indices, which button is back) and the input owner's config are untouched.
      expect(b.config()).toBe(CONFIG);
      expect(f.configured).toBe(configured);
      expect(b.glyph('back')!.icon).toBe('pad-east');
    }
  });

  it('the keyboard carries no family: a style changes no key label and no keyboard device field', () => {
    const f = owner();
    const b = createInputBindings({ defaults: CONFIG, input: f.input, padStyle: 'playstation' });
    const first = f.frame!()!;
    expect(first.device).toEqual({ kind: 'keyboardMouse' });
    expect(b.glyph('jump')).toMatchObject({ label: 'Space', icon: 'key' });
    b.setPadStyle('switch');
    expect(b.device()).toEqual({ kind: 'keyboardMouse' });
    expect(b.glyph('jump')).toMatchObject({ label: 'Space', icon: 'key' });
    const entry = f.frame!()!;
    expect(entry.device).toBeUndefined();
    // The runtime takes a detected family on a gamepad only.
    expect(validateInputStatus({ device: { kind: 'keyboardMouse', detectedFamily: 'xbox' } } as never).ok).toBe(false);
    // The pad labels a keyboard player's settings screen lists follow the style.
    expect(entry.actions!.find((a) => a.name === 'jump')!.bindings[1]!.label).toBe('B');
  });

  it('auto is today\'s behaviour byte for byte: the same frames as the detected family, and back to them after a forced style', () => {
    const steps: [('keyboard' | 'gamepad'), string | null][] = [['keyboard', null], ['gamepad', DUALSENSE], ['keyboard', null], ['gamepad', STEAM_PAD]];
    // What the controller sent before a style existed: the device with the detected family, every glyph of that family.
    const expected = (device: 'keyboard' | 'gamepad', id: string | null, last: string | null): string =>
      JSON.stringify({
        device: device === 'gamepad' ? { kind: 'gamepad', id: id!.slice(0, 64), family: gamepadFamily(id) } : { kind: 'keyboardMouse' },
        actions: CONFIG.actions.map((a) => ({ name: a.name, type: a.type, map: a.map, bindings: a.bindings.map((x) => bindingGlyph(x as never, gamepadFamily(last))) })),
      });
    for (const start of [undefined, 'auto'] as const) {
      const f = owner();
      const b = createInputBindings({ defaults: CONFIG, input: f.input, ...(start !== undefined ? { padStyle: start } : {}) });
      f.frame!();
      let last: string | null = null;
      for (const [device, id] of steps) {
        f.device = device;
        f.padId = id;
        if (id !== null) last = id;
        b.tick();
        expect(JSON.stringify({ device: b.device(), actions: b.actions() })).toBe(expected(device, id, last));
        const e = f.frame!();
        if (e?.device !== undefined) expect(JSON.stringify(e.device)).toBe(JSON.stringify(b.device()));
      }
      // Forced and back to auto: the device is exactly the detected one again (no detectedFamily key).
      b.setPadStyle('playstation');
      expect(b.device()).toEqual({ kind: 'gamepad', id: STEAM_PAD, family: 'playstation', detectedFamily: 'xbox' });
      b.setPadStyle('auto');
      expect(JSON.stringify(b.device())).toBe(JSON.stringify({ kind: 'gamepad', id: STEAM_PAD, family: 'xbox' }));
    }
  });

  it('the host\'s holder: a style set before the bindings exist reaches them, and the input owner hears every change', () => {
    const heard: PadStyle[] = [];
    const holder = createPadStyleHolder({ setPadStyle: (s) => void heard.push(s) });
    holder.set('switch');
    const f = owner();
    const b = createInputBindings({ defaults: CONFIG, input: f.input });
    holder.attach(b);
    expect(b.padStyle()).toBe('switch');
    holder.set('generic');
    expect(b.padStyle()).toBe('generic');
    expect(heard).toEqual(['switch', 'generic']);
  });
});

describe('an input exercise\'s virtual pad', () => {
  const physical = { sample: (i: number) => ({ stepIndex: i }) };
  const padDevice = (src: RelayActionSource): unknown => {
    src.beginTest([{ stepOffset: 0, steps: 1, pad: true, padActions: { jump: { v: 1, p: 'pressed' } } }], 0, () => undefined);
    return src.sample(0).input?.device;
  };
  it('reports the detected family under auto (as before) and the forced one with what was detected', () => {
    expect(JSON.stringify(padDevice(new RelayActionSource(physical)))).toBe(JSON.stringify({ kind: 'gamepad', id: VIRTUAL_PAD_ID, family: gamepadFamily(VIRTUAL_PAD_ID) }));
    const forced = new RelayActionSource(physical);
    forced.setPadStyle('playstation');
    expect(padDevice(forced)).toEqual({ kind: 'gamepad', id: VIRTUAL_PAD_ID, family: 'playstation', detectedFamily: gamepadFamily(VIRTUAL_PAD_ID) });
    expect(validateInputStatus({ device: padDevice(forced) as never }).ok).toBe(true);
  });
});

describe('the saved setting', () => {
  const schema: SaveSchema = { version: 1, slots: 1, settings: [{ key: 'pads', type: 'enum', values: [...PAD_STYLES], default: 'playstation', engine: 'padStyle' }] };
  const start = (stored: string | null): PadStyle[] => {
    const applied: PadStyle[] = [];
    const kv = new Map<string, string>(stored !== null ? [['n:project-settings', stored]] : []);
    startHostSaves({
      schema,
      runtime: {} as Runtime,
      namespace: 'n',
      settingsStorage: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v), remove: (k) => void kv.delete(k) },
      captureThumbnail: () => null,
      pictureWaits: () => false,
      graphics: graphicsFixture().graphics,
      setPadStyle: (s) => void applied.push(s),
      disposed: () => false,
    });
    return applied;
  };
  it('applies the field\'s default at start and the player\'s stored choice over it', () => {
    expect(start(null)).toEqual(['playstation']);
    expect(start(JSON.stringify({ pads: 'switch' }))).toEqual(['switch']);
  });
});

describe('the shell\'s setSetting', () => {
  it('a value sets the style, a step walks the list; kept and applied again next time', () => {
    const kv = new Map<string, string>();
    const make = () => {
      const holder = createPadStyleHolder({});
      const deps = {
        shell: {},
        showScreen: () => undefined,
        setHud: () => undefined,
        setPaused: () => undefined,
        setHold: () => undefined,
        restart: () => undefined,
        sceneOp: () => undefined,
        goToScene: () => undefined,
        listedScene: () => 0,
        saves: null,
        pauseAllowed: () => true,
        modePauseScreen: () => undefined,
        pausePanel: () => null,
        graphics: graphicsFixture().graphics,
        padStyle: holder,
        storage: { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v), remove: (k: string) => void kv.delete(k) },
        namespace: 'g',
        prompts: () => '',
        log: () => undefined,
      } as unknown as ShellDeps;
      return { ctl: createShellController(deps), holder };
    };
    const a = make();
    expect(a.ctl.values()['padStyle']).toBe('auto');
    a.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'padStyle' });
    expect(a.holder.now()).toBe('xbox');
    a.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'padStyle', step: -1 });
    a.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'padStyle', step: -1 });
    expect(a.holder.now()).toBe('generic');
    a.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'padStyle', value: 'playstation' });
    a.ctl.engine({ do: 'engine', action: 'setSetting', setting: 'padStyle', value: 'sega' });
    expect(a.ctl.values()['padStyle']).toBe('playstation');
    const b = make();
    expect(b.holder.now()).toBe('playstation');
  });
});
