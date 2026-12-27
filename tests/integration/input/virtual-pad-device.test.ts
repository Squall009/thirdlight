/**
 * A virtual pad's steps act as a real pad's on the page that plays them: the
 * frames resolved on the page (`resolveRelayFrames`), the relay over the real
 * browser input owner (no pad plugged in), the page's effect sink as the game
 * page wires it, and the bindings controller that draws glyphs. Its fresh
 * button is the frame's press (`ctx.input.anyPressed`), the game's frame says a
 * pad is the device in use (once), and the page's last-used device and glyphs
 * turn to the pad until a key is pressed.
 */
import { describe, expect, it } from 'vitest';

import { createInputBindings, RelayActionSource, type RelayEffect } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import { VIRTUAL_PAD_ID } from '@thirdlight/project-model';

import { resolveRelayFrames } from '../../../packages/editor/src/preview/relay-frames';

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
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, preventDefault: () => undefined, ...event } as unknown as Event);
  }
}

describe('a virtual pad as a real pad', () => {
  it('sets anyPressed, the device in use and the glyphs; a key takes the device back', () => {
    // The page's browser input owner (no pad plugged in), its bindings, the relay with the page's effect sink.
    const target = new FakeTarget() as FakeTarget & { getBoundingClientRect: () => { left: number; top: number; width: number; height: number } };
    target.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
    const win = new FakeTarget() as FakeTarget & { document: FakeTarget; isSecureContext: boolean };
    win.document = new FakeTarget();
    win.isSecureContext = true;
    const config = { actions: [{ name: 'jump', type: 'button' as const, map: 'gameplay', bindings: [{ kind: 'key' as const, code: 'Space' }, { kind: 'gamepadButton' as const, button: 0 }] }] };
    const browser = attachBrowserInput(target as unknown as EventTarget, { window: win as unknown as Window, document: win.document as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: config });
    const bindings = createInputBindings({ defaults: config as never, input: browser });
    expect(bindings.glyph('jump')).toMatchObject({ label: 'Space' });
    const relay = new RelayActionSource(browser);
    const effects: RelayEffect[] = [];
    relay.setEffectSink((e) => {
      effects.push(e);
      if (e.kind === 'virtualPad') browser.useVirtualPad();
    });
    relay.beginTest(resolveRelayFrames([{ stepOffset: 0, steps: 2, gamepad: { buttons: [1] } }], config, 120), 0, () => undefined);
    const played = [relay.sample(0), relay.sample(1)];
    expect(played.map((f) => f.press ?? null)).toEqual([{ device: 'gamepad', code: 'button0' }, null]);
    expect(played[0]!.actions?.['jump']).toEqual({ v: 1, p: 'pressed' });
    // The game's frame says the pad is the device in use once; the page was told once.
    expect(played.map((f) => f.input?.device ?? null)).toEqual([{ kind: 'gamepad', id: VIRTUAL_PAD_ID, family: 'generic' }, null]);
    expect(effects).toEqual([{ kind: 'ui', edges: ['submit'] }, { kind: 'virtualPad' }]);
    // (It can do all a gamepad can: what a game asks of it is shown to who plays the exercise.)
    expect(browser.activeDeviceInfo()).toEqual({ device: 'gamepad', gamepadId: VIRTUAL_PAD_ID, pad: { rumble: true, triggers: true, touchpad: true } });
    bindings.tick();
    expect(bindings.device()).toEqual({ kind: 'gamepad', id: VIRTUAL_PAD_ID, family: 'generic', rumble: true, triggers: true, touchpad: true });
    expect(bindings.glyph('jump')).toMatchObject({ icon: 'pad-south' });
    expect(bindings.observe().glyphs['jump']).toMatchObject({ icon: 'pad-south' });
    // As with a real pad, a key makes the keyboard the device again.
    expect(relay.testActive).toBe(false);
    target.dispatch('keydown', { code: 'KeyK' });
    bindings.tick();
    expect(bindings.device()).toEqual({ kind: 'keyboardMouse' });
    expect(bindings.glyph('jump')).toMatchObject({ label: 'Space' });
  });
});
