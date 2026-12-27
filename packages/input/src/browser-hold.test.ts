/**
 * The pad a pad keyboard holds, through the real browser input owner over fake pads: while held, the frames see that
 * pad at rest (no action, no press) while the menus still read it and another pad still plays; after the hold a
 * button still down stays released until it is let go. The pad's left and top face buttons are menu edges too.
 */
import { describe, expect, it } from 'vitest';

import type { ActionFrame } from '@thirdlight/runtime';
import { attachBrowserInput } from './browser';
import type { InputConfigLike } from './actions';
import { createVirtualPad } from './virtual-pad';

type Handler = (event: Event) => void;
class FakeTarget {
  private readonly listeners = new Map<string, Set<Handler>>();
  addEventListener(type: string, handler: EventListenerOrEventListenerObject): void {
    const set = this.listeners.get(type) ?? new Set<Handler>();
    set.add(handler as unknown as Handler);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, handler: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(handler as unknown as Handler);
  }
}

/** A gamepad's right trigger in the standard layout. */
const TRIGGER = 7;

function pad(index: number, pressed: readonly number[] = [], axes: readonly number[] = [0, 0, 0, 0], pull = 0): Gamepad {
  return {
    id: `pad-${index}`,
    index,
    mapping: 'standard',
    connected: true,
    axes,
    buttons: Array.from({ length: 17 }, (_, i) => {
      const value = i === TRIGGER ? pull : pressed.includes(i) ? 1 : 0;
      return { pressed: value > 0.1, touched: value > 0, value };
    }),
  } as unknown as Gamepad;
}

/** Jump on A of any pad, move on the left stick, gas on the right trigger, and jump2 on the second pad's A (local co-op). */
const CONFIG: InputConfigLike = {
  actions: [
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0 }] },
    { name: 'move', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 0 }] },
    { name: 'gas', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: TRIGGER }] },
    { name: 'jump2', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0, pad: 1 }] },
  ],
} as unknown as InputConfigLike;

function setup() {
  let pads: (Gamepad | null)[] = [pad(0), pad(1)];
  const win = Object.assign(new FakeTarget(), { document: new FakeTarget(), isSecureContext: true });
  const source = attachBrowserInput(new FakeTarget() as unknown as EventTarget, { window: win as unknown as Window, document: win.document as unknown as Document, navigator: {} as Navigator, getGamepads: () => pads, inputConfig: CONFIG });
  let step = 0;
  const frame = (): ActionFrame => source.sample(step++);
  return { source, frame, set: (p: (Gamepad | null)[]) => void (pads = p) };
}

const engaged = (f: ActionFrame, name: string): boolean => {
  const a = f.actions?.[name];
  return a !== undefined && (a.v !== 0 || a.p !== 'none');
};

describe('a pad held by a pad keyboard', () => {
  it('is at rest in the frames while held; the menus still read it; another pad plays', () => {
    const { source, frame, set } = setup();
    frame();
    // The menus read pad 0: its edge, then the hold.
    set([pad(0, [0]), pad(1)]);
    expect(source.sampleUi().submit).toBe(true);
    source.holdPad(true);
    let leaked = 0;
    let menus = 0;
    const presses: string[] = [];
    const seq: [readonly number[], readonly number[]][] = [[[12], [0, 0]], [[], [0.9, 0]], [[0], [0, 0]], [[2], [0, 0]], [[3], [0, 0]], [[], [0, 0]]];
    for (const [buttons, axes] of seq) {
      set([pad(0, buttons, [...axes, 0, 0]), pad(1, [0])]);
      const f = frame();
      if (engaged(f, 'jump') || engaged(f, 'move')) leaked += 1;
      if (f.press !== undefined) presses.push(f.press.code);
      // The second pad's A still acts (its own binding).
      expect(engaged(f, 'jump2')).toBe(true);
      const ui = source.sampleUi();
      if (Object.values(ui).some((v) => v === true)) menus += 1;
    }
    expect(leaked).toBe(0);
    // Only the second pad's A was a press (the held pad's D-pad, A, X and Y were not).
    expect(presses).toEqual(['button0']);
    // Up, right, A, X (west), Y (north) gave menu edges; the rest frame none.
    expect(menus).toBe(5);
  });

  it('after the hold a button still down stays released until it is let go', () => {
    const { source, frame, set } = setup();
    frame();
    set([pad(0, [0]), pad(1)]);
    source.sampleUi();
    source.holdPad(true);
    frame();
    // Start (done) closes the keyboard while A is still down.
    set([pad(0, [0, 9]), pad(1)]);
    frame();
    source.holdPad(false);
    const held = [frame(), frame()];
    expect(held.filter((f) => engaged(f, 'jump')).length).toBe(0);
    set([pad(0, [9]), pad(1)]);
    frame();
    // Let go and pressed again: it acts.
    set([pad(0, [0]), pad(1)]);
    expect(frame().actions?.['jump']).toMatchObject({ v: 1, p: 'pressed' });
  });

  it('a trigger pulled while it is held pulls nothing, nor after it before it is let go', () => {
    const { source, frame, set } = setup();
    const gas = (pull: number): number => {
      set([pad(0, [], [0, 0, 0, 0], pull), pad(1)]);
      source.sampleUi();
      return frame().actions!['gas']!.v;
    };
    expect(gas(1)).toBe(1);
    source.holdPad(true);
    expect(gas(0.8)).toBe(0);
    source.holdPad(false);
    expect(gas(0.8)).toBe(0);
    expect(gas(0)).toBe(0);
    expect(gas(1)).toBe(1);
  });

  it('the menus see west and north from X and Y, a virtual pad too', () => {
    const { source, set } = setup();
    set([pad(0, [2]), pad(1)]);
    expect(source.sampleUi().west).toBe(true);
    set([pad(0, [3]), pad(1)]);
    expect(source.sampleUi().north).toBe(true);
    const v = createVirtualPad(CONFIG, 1000 / 120);
    expect(v.step({ buttons: [0, 0, 1] }).ui).toEqual(['west']);
    expect(v.step({ buttons: [0, 0, 0, 1] }).ui).toEqual(['north']);
  });
});
