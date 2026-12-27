/**
 * Named input actions — composites, gamepad buttons/axes,
 * processors and phases from synthetic device state, and the browser owner
 * with a project's bindings (fake window, synthetic key events; no gamepad).
 */
import { describe, expect, it } from 'vitest';
import { viewSource } from './test-frame-view';

import { createActionEvaluator, DEFAULT_INPUT_CONFIG, type InputConfigLike, type RawDeviceState } from './actions';
import { attachBrowserInput } from './browser';

const raw = (keys: string[] = [], pressed: string[] = [], gamepad: RawDeviceState['gamepad'] = null): RawDeviceState => ({ keys: new Set(keys), pressedKeys: new Set(pressed), gamepad });
const pad = (buttons: number[] = [], axes: number[] = [0, 0, 0, 0]): RawDeviceState['gamepad'] => ({ buttons: Array.from({ length: 17 }, (_, i) => buttons.includes(i)), axes });

describe('input actions', () => {
  it('evaluates composites: two keys → a 1D axis, four keys → a 2D axis', () => {
    const e = createActionEvaluator(DEFAULT_INPUT_CONFIG);
    let a = e.sample(raw(['KeyD']));
    expect(a['move']).toEqual({ v: 1, p: 'pressed' });
    a = e.sample(raw(['KeyD', 'KeyA']));
    expect(a['move']!.v).toBe(0); // both held: no contribution
    a = e.sample(raw(['ArrowUp', 'ArrowRight']));
    expect(a['navigate']!.x).toBeCloseTo(Math.SQRT1_2, 3);
    expect(a['navigate']!.y).toBeCloseTo(Math.SQRT1_2, 3);
    expect(a['navigate']!.v).toBeCloseTo(1, 3);
  });

  it('gives buttons their phases, counts a tap between samples, and reads gamepad buttons and sticks', () => {
    const e = createActionEvaluator(DEFAULT_INPUT_CONFIG);
    expect(e.sample(raw([], ['KeyJ']))['attack']).toEqual({ v: 1, p: 'pressed' }); // tapped and released before the sample
    expect(e.sample(raw())['attack']).toEqual({ v: 0, p: 'released' });
    expect(e.sample(raw())['attack']).toEqual({ v: 0, p: 'none' });
    expect(e.sample(raw([], [], pad([2])))['attack']!.p).toBe('pressed');
    expect(e.sample(raw([], [], pad([2])))['attack']!.p).toBe('held');
    // Stick: dead zone 0.2, rescaled; y is up-positive.
    const s = e.sample(raw([], [], pad([], [0.1, -0.6, 0, 0])));
    expect(s['move']!.v).toBe(0);
    expect(s['navigate']!.y).toBeCloseTo(0.503, 2); // radial: |(0.1, 0.6)| = 0.608 → (0.608 − 0.2) / 0.8
  });

  it('applies invert and scale; the strongest binding wins', () => {
    const cfg: InputConfigLike = { actions: [{ name: 'look', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 2 }, { kind: 'keys1d', negative: 'KeyQ', positive: 'KeyE' }], invert: true, scale: 2 }] };
    const e = createActionEvaluator(cfg);
    expect(e.sample(raw(['KeyE'], [], pad([], [0, 0, 0.5, 0])))['look']!.v).toBe(-2);
    expect(e.sample(raw([], [], pad([], [0, 0, 0.6, 0])))['look']!.v).toBe(-1);
  });

  it('a stick axis: the dead zone is zero on its boundary and rescaled past it, held to [-1, 1]; a non-finite axis reads 0', () => {
    const cfg: InputConfigLike = { actions: [{ name: 'steer', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 0 }] }] };
    const e = createActionEvaluator(cfg);
    const at = (x: number): number => e.sample(raw([], [], pad([], [x, 0, 0, 0])))['steer']!.v;
    expect(at(0.2)).toBe(0);
    expect(at(-0.2)).toBe(0);
    expect(at(0)).toBe(0);
    expect(at(0.6)).toBe(0.5);
    expect(at(-0.6)).toBe(-0.5);
    expect(at(1)).toBe(1);
    expect(at(-1)).toBe(-1);
    // Just past the boundary: one step of the 1e-4 grid.
    expect(at(0.2001)).toBe(0.0001);
    expect(at(2)).toBe(1);
    expect(at(-2)).toBe(-1);
    expect(at(Number.NaN)).toBe(0);
    expect(at(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('an axis on a gamepad\'s trigger follows how far it is pulled; a button action is down or up', () => {
    const [LT, RT] = [6, 7];
    const cfg: InputConfigLike = {
      actions: [
        { name: 'gas', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: RT }, { kind: 'key', code: 'KeyW' }] },
        { name: 'drive', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadButtons1d', negative: LT, positive: RT }] },
        { name: 'late', type: 'axis1d', map: 'gameplay', deadZone: 0.5, bindings: [{ kind: 'gamepadButton', button: RT }] },
        { name: 'fire', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: RT }] },
      ],
    };
    const e = createActionEvaluator(cfg);
    /** Both triggers pulled so far; a browser takes one for pressed soon after it leaves its place. */
    const pull = (left: number, right: number, keys: string[] = []): number[] => {
      const values = Array.from({ length: 17 }, (_, i) => (i === LT ? left : i === RT ? right : 0));
      const a = e.sample(raw(keys, [], { buttons: values.map((v) => v > 0.1), values, axes: [0, 0, 0, 0] }));
      return ['gas', 'drive', 'late', 'fire'].map((name) => a[name]!.v);
    };
    expect(pull(0, 0)).toEqual([0, 0, 0, 0]);
    // (A trigger at rest may stand a little off its place.)
    expect(pull(0.04, 0.04)).toEqual([0, 0, 0, 0]);
    expect(pull(0, 0.525)).toEqual([0.5, 0.5, 0.05, 1]);
    expect(pull(0.525, 0)).toEqual([0, -0.5, 0, 0]);
    expect(pull(1, 0.525)).toEqual([0.5, -0.5, 0.05, 1]);
    expect(pull(0, 1)).toEqual([1, 1, 1, 1]);
    // The strongest binding wins: a key is a pull all the way.
    expect(pull(0, 0.525, ['KeyW'])[0]).toBe(1);
    // A gamepad that only tells up from down: nothing or all the way.
    expect(e.sample(raw([], [], pad([RT])))['gas']!.v).toBe(1);
  });

  it('values sit on the 1e-4 grid and a zero is never -0 (inverted or not)', () => {
    const cfg: InputConfigLike = {
      actions: [
        { name: 'fine', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 0 }], deadZone: 0 },
        { name: 'flipped', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 0 }], deadZone: 0, invert: true },
        { name: 'aim', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadStick', x: 0, y: 1 }], deadZone: 0, invert: true },
      ],
    };
    const e = createActionEvaluator(cfg);
    const s = (x: number): Record<string, { v: number; x?: number; y?: number }> => e.sample(raw([], [], pad([], [x, 0, 0, 0])));
    expect(s(0.123456)['fine']!.v).toBe(0.1235);
    expect(s(0.00005)['fine']!.v).toBe(0.0001);
    for (const x of [0, -0, 0.00001, -0.00001]) {
      const out = s(x);
      for (const v of [out['fine']!.v, out['flipped']!.v, out['aim']!.v, out['aim']!.x!, out['aim']!.y!]) expect(Object.is(v, 0), `${x}: ${String(v)}`).toBe(true);
    }
    // A sample is a pure function of the state it reads: the same state gives the same values.
    expect(createActionEvaluator(cfg).sample(raw([], [], pad([], [0.37, 0, 0, 0])))).toEqual(createActionEvaluator(cfg).sample(raw([], [], pad([], [0.37, 0, 0, 0]))));
  });

  it('a binding naming a pad reads that pad only (each co-op player on their own pad); without one, the pad used last', () => {
    const cfg: InputConfigLike = {
      actions: [
        { name: 'move', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadStick', x: 0, y: 1, pad: 0 }] },
        { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0, pad: 0 }] },
        { name: 'move_p2', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadStick', x: 0, y: 1, pad: 1 }] },
        { name: 'jump_p2', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0, pad: 1 }] },
        { name: 'menu', type: 'button', map: 'ui', bindings: [{ kind: 'gamepadButton', button: 0 }] },
      ],
    };
    const e = createActionEvaluator(cfg);
    const first = pad([], [1, 0, 0, 0]);
    const second = pad([0], [-1, 0, 0, 0]);
    // The second pad is the one used last (the active pad); its stick and button drive only the second player.
    const a = e.sample({ ...raw([], [], second), pads: [first, second] });
    expect(a['move']!.x).toBe(1);
    expect(a['jump']!.p).toBe('none');
    expect(a['move_p2']!.x).toBe(-1);
    expect(a['jump_p2']!.p).toBe('pressed');
    // A binding without a pad reads the active pad.
    expect(a['menu']!.p).toBe('pressed');
    // A slot with no pad reads as released.
    expect(e.sample({ ...raw(), pads: [first, null] })['move_p2']!.x).toBe(0);
  });

  it('a fresh activation reads a control already down as held, and its release as none', () => {
    const e = createActionEvaluator(DEFAULT_INPUT_CONFIG);
    e.freshActivation();
    expect(e.sample(raw(['Space']))['jump']).toMatchObject({ v: 1, p: 'held' });
    expect(e.sample(raw(['Space']))['jump']!.p).toBe('held');
    expect(e.sample(raw())['jump']!.p).toBe('none');
    expect(e.sample(raw(['Space']))['jump']!.p).toBe('pressed');
  });

  it('the game state hides a press from every action but the ui map', () => {
    const e = createActionEvaluator(DEFAULT_INPUT_CONFIG);
    const out = e.sample(raw([], [], { buttons: [true], axes: [] }), undefined, raw());
    expect(out['jump']!.p).toBe('none');
    expect(out['submit']!.p).toBe('pressed');
  });

  it('the browser owner jumps with a rebound key and reports named actions in the frame', () => {
    const cfg: InputConfigLike = {
      actions: DEFAULT_INPUT_CONFIG.actions.map((a) => (a.name === 'jump' ? { ...a, bindings: [{ kind: 'key', code: 'KeyW' }] } : a)),
    };
    const listeners = new Map<string, ((e: Event) => void)[]>();
    const target = {
      addEventListener: (t: string, h: (e: Event) => void) => listeners.set(t, [...(listeners.get(t) ?? []), h]),
      removeEventListener: () => undefined,
    };
    const fire = (type: string, code: string): void => {
      for (const h of listeners.get(type) ?? []) h({ type, code, repeat: false, target, preventDefault: () => undefined } as unknown as Event);
    };
    const source = viewSource(attachBrowserInput(target as unknown as EventTarget, { window: null, document: null, navigator: null, getGamepads: null, inputConfig: cfg }));
    fire('keydown', 'Space');
    expect(source.sample(0).jump).toBe('none'); // Space no longer jumps
    fire('keyup', 'Space');
    fire('keydown', 'KeyW');
    const f = source.sample(1);
    expect(f.jump).toBe('pressed');
    expect(f.actions?.['jump']).toEqual({ v: 1, p: 'pressed' });
    fire('keydown', 'KeyJ');
    expect(source.sample(2).actions?.['attack']).toEqual({ v: 1, p: 'pressed' });
    source.dispose();
  });

  it('menu edges from the ui keys, runtime rebinding, and a one-shot key capture', () => {
    const listeners = new Map<string, ((e: Event) => void)[]>();
    const target = {
      addEventListener: (t: string, h: (e: Event) => void) => listeners.set(t, [...(listeners.get(t) ?? []), h]),
      removeEventListener: () => undefined,
    };
    const fire = (type: string, code: string, repeat = false): void => {
      for (const h of listeners.get(type) ?? []) h({ type, code, repeat, target, preventDefault: () => undefined } as unknown as Event);
    };
    const source = viewSource(attachBrowserInput(target as unknown as EventTarget, { window: null, document: null, navigator: null, getGamepads: null, inputConfig: DEFAULT_INPUT_CONFIG }));
    fire('keydown', 'ArrowDown');
    fire('keydown', 'ArrowDown', true); // held: navigation repeats
    fire('keydown', 'Escape');
    // One edge per sample, in arrival order: down, down (the repeat), pause.
    expect(source.sampleUi()).toEqual({ up: false, down: true, left: false, right: false, submit: false, cancel: false, pause: false });
    expect(source.sampleUi().down).toBe(true);
    expect(source.sampleUi().pause).toBe(true);
    expect(source.sampleUi()).toEqual({ up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false });
    fire('keydown', 'Enter', true);
    expect(source.sampleUi().submit).toBe(false); // a repeat is not a new submit
    // Rebind jump to KeyK: Space stops jumping.
    source.configure({ actions: DEFAULT_INPUT_CONFIG.actions.map((a) => (a.name === 'jump' ? { ...a, bindings: [{ kind: 'key', code: 'KeyK' }] } : a)) });
    fire('keydown', 'Space');
    expect(source.sample(0).jump).toBe('none');
    fire('keydown', 'KeyK');
    expect(source.sample(1).jump).toBe('pressed');
    // Capture: the next key goes to the callback only.
    const got: (string | null)[] = [];
    source.captureKey((c) => got.push(c));
    fire('keydown', 'KeyQ');
    fire('keydown', 'Escape');
    expect(got).toEqual(['KeyQ']);
    expect(source.sampleUi().pause).toBe(true); // the second Escape was not captured
    source.dispose();
  });
});
