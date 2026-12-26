/** The input of a play tools may drive: what goes to the browser's devices, what to the exercise, and what waits for the page's next frame. */
import { describe, expect, it } from 'vitest';
import type { LocalPlayers } from '@thirdlight/input';
import { createRelayPageInput, type PageBrowserInput } from './relay-page';

function page() {
  const calls: unknown[][] = [];
  let joins = 0;
  const browser = new Proxy({} as PageBrowserInput, {
    get: (_t, name) => (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (name !== 'takeJoins') return undefined;
      const n = joins;
      joins = 0;
      return n;
    },
  });
  const access = { inputTestActive: false, relayIdle: () => void calls.push(['idle']), relayHoldPad: () => undefined, relayPadStyle: () => undefined };
  const made = createRelayPageInput({ sample: (stepIndex) => ({ stepIndex }), record: () => undefined, setPadStyle: () => undefined }, browser, {
    host: { current: { clickUi: (key: string) => void calls.push(['clicked', key]), playState: () => 'running' } as never },
    access: { current: access },
    problem: (code) => void calls.push(['problem', code]),
    configured: () => undefined,
  });
  return { ...made, access, calls, pressStart: () => (joins += 1) };
}

describe('the input of a play tools may drive', () => {
  it('tells the devices who plays here, and a press on another one lets somebody in', () => {
    const p = page();
    const players: LocalPlayers = { slots: [1], room: 3, joinAction: null };
    p.input.setPlayers(players);
    expect(p.calls).toEqual([['setPlayers', players]]);
    p.pressStart();
    expect(p.input.takeJoins()).toBe(1);
    expect(p.input.takeJoins()).toBe(0);
  });

  it('nobody comes in by a press while an exercise runs: its frames say who does', () => {
    const p = page();
    p.access.inputTestActive = true;
    p.pressStart();
    expect(p.input.takeJoins()).toBe(0);
    p.access.inputTestActive = false;
    expect(p.input.takeJoins()).toBe(0);
  });

  it('a relayed click and typed text wait for the next look at the menus', () => {
    const p = page();
    p.effect({ kind: 'click', key: 'menu/play' });
    p.effect({ kind: 'text', text: 'Ada' });
    expect(p.calls).toEqual([]);
    p.input.sampleMenu();
    expect(p.calls).toEqual([['clicked', 'menu/play'], ['problem', 'relay_text_unfocused'], ['sampleMenu']]);
  });
});
