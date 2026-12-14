/**
 * The page resolves a relay's virtual gamepad through the
 * bindings, step by step: each step of a pad frame becomes its own frame (the
 * pad's actions apart from the frame's own, which win by name), the pad is at rest in gaps and in frames without
 * one, frames without a pad pass through unchanged; a pad step carries the
 * button that went down and whether the pad was in use.
 */
import { describe, expect, it } from 'vitest';

import { resolveRelayFrames } from './relay-frames';

/** A frame's actions as the relay applies them while no pad keyboard holds the pad. */
const merged = (f: { actions?: object; padActions?: object }): object => ({ ...f.padActions, ...f.actions });

const CONFIG: Parameters<typeof resolveRelayFrames>[1] = {
  actions: [
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0 }] },
    { name: 'fire', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 7 }] },
  ],
};

describe('relay frames with a virtual gamepad', () => {
  it('passes frames without a pad through', () => {
    const frames = [{ stepOffset: 0, steps: 4, actions: { jump: { v: 1, p: 'pressed' as const } }, ui: ['submit'], text: 'pilot' }];
    expect(resolveRelayFrames(frames, CONFIG, 120)).toEqual(frames);
  });

  it('a pad frame\'s typed text rides on its first step only', () => {
    const out = resolveRelayFrames([{ stepOffset: 0, steps: 3, gamepad: { buttons: [1] }, text: 'ab' }], CONFIG, 120);
    expect(out.map((f) => f.text ?? null)).toEqual(['ab', null, null]);
  });

  it('expands pad frames per step, keeps explicit actions over the pad, the pad at rest in gaps', () => {
    const out = resolveRelayFrames(
      [
        { stepOffset: 0, steps: 3, gamepad: { buttons: [1, 0, 0, 0, 0, 0, 0, 1] }, actions: { fire: { v: 0, p: 'none' } } },
        { stepOffset: 5, gamepad: { buttons: [1] }, ui: ['cancel'] },
        { stepOffset: 6, steps: 10, actions: { fire: { v: 1, p: 'held' } } },
      ],
      CONFIG,
      120,
    );
    expect(out.map((f) => f.stepOffset)).toEqual([0, 1, 2, 5, 6]);
    expect(merged(out[0]!)).toEqual({ jump: { v: 1, p: 'pressed' }, fire: { v: 0, p: 'none' } });
    expect(merged(out[1]!)).toEqual({ jump: { v: 1, p: 'held' }, fire: { v: 0, p: 'none' } });
    // The pad's own actions ride apart (a pad keyboard holds them out).
    expect(out[0]!.actions).toEqual({ fire: { v: 0, p: 'none' } });
    expect(out[0]!.padActions).toEqual({ jump: { v: 1, p: 'pressed' }, fire: { v: 1, p: 'pressed' } });
    expect(out[0]!.ui).toEqual(['submit']);
    expect(out[1]!.ui).toBeUndefined();
    // After the gap (pad at rest) the button is a fresh press again; the frame's own ui first.
    expect(merged(out[3]!)).toEqual({ jump: { v: 1, p: 'pressed' } });
    expect(out[3]!.ui).toEqual(['cancel', 'submit']);
    expect(out[4]).toEqual({ stepOffset: 6, steps: 10, actions: { fire: { v: 1, p: 'held' } } });
  });

  it('a pad step carries its fresh button (anyPressed) and its use (the device in use)', () => {
    const frames = resolveRelayFrames([{ stepOffset: 0, steps: 2, gamepad: { buttons: [1] } }, { stepOffset: 3, gamepad: { axes: [0.9, 0] } }], CONFIG, 120);
    expect(frames.map((f) => [f.stepOffset, f.press?.code ?? null, f.pad === true])).toEqual([
      [0, 'button0', true],
      [1, null, true],
      [3, null, true],
    ]);
  });
});
