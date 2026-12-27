/**
 * What the players' gamepads are made to do, through the real browser binding
 * on fake page and gamepad objects. The fake motors keep a browser's rules
 * (an effect ends the one before it, and ends by itself), so the tests ask
 * what a hand on the gamepad feels, frame by frame, not what was called.
 */
import { describe, expect, it } from 'vitest';
import type { PadOutput } from '@thirdlight/runtime';

import { FRAME, gamepadPage, type Asked } from './gamepad-page-fixture';

/** A gamepad's motors as a browser drives them. */
class FakeMotors {
  readonly effects = ['dual-rumble'];
  told = 0;
  /** The gamepad does not take part. */
  refuses: 'throws' | 'rejects' | null = null;
  private playing: { readonly strong: number; readonly weak: number; readonly until: number } | null = null;
  constructor(private readonly now: () => number) {}
  playEffect(_type: string, e: { startDelay: number; duration: number; strongMagnitude: number; weakMagnitude: number }): Promise<string> {
    if (this.refuses === 'throws') throw new TypeError('no such effect');
    if (this.refuses === 'rejects') return Promise.reject(new Error('gone'));
    this.told += 1;
    if (e.duration > 5000) throw new TypeError('a browser plays 5 seconds at most');
    this.playing = { strong: e.strongMagnitude, weak: e.weakMagnitude, until: this.now() + e.startDelay + e.duration };
    return Promise.resolve('complete');
  }
  reset(): Promise<string> {
    this.told += 1;
    this.playing = null;
    return Promise.resolve('complete');
  }
  get felt(): readonly [number, number] {
    return this.playing !== null && this.playing.until > this.now() ? [this.playing.strong, this.playing.weak] : [0, 0];
  }
}

/** A page with gamepads (the first player holds the first one), a frame at a time. */
function page(options: { readonly pads?: number; readonly motors?: boolean } = {}) {
  const clock = { now: 1000 };
  const pads = Array.from({ length: options.pads ?? 1 }, (_, i) => ({ id: `Pad ${i}`, down: new Set<number>(), there: true, motors: options.motors === false ? null : new FakeMotors(() => clock.now) }));
  const list = (): (Gamepad | null)[] =>
    pads.map((p, index) =>
      p.there ? ({ id: p.id, index, mapping: 'standard', connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: p.down.has(i), touched: false, value: p.down.has(i) ? 1 : 0 })), vibrationActuator: p.motors } as unknown as Gamepad) : null,
    );
  const on = gamepadPage({ list, clock });
  const p = {
    ...on,
    pads,
    frame: (asked: readonly Asked[] = [], still = false): void => void on.frame(asked, still),
    /** What a hand on a gamepad feels in each of the next frames. */
    feel(frames: number, still = false, hand = 0): (readonly [number, number])[] {
      return Array.from({ length: frames }, () => {
        p.frame([], still);
        return pads[hand]!.motors!.felt;
      });
    },
    /** A button of a gamepad goes down and up: whoever plays plays on it. */
    use(pad: number): void {
      pads[pad]!.down.add(0);
      p.frame();
      pads[pad]!.down.clear();
      p.frame();
    },
    key(): void {
      on.key();
      p.frame();
    },
  };
  p.frame();
  p.use(0);
  return p;
}

const rumble = (strong: number, weak: number, seconds: number): PadOutput => ({ op: 'rumble', strong, weak, seconds });
/** The frames something is felt in, as milliseconds. */
const felt = (frames: readonly (readonly [number, number])[], level?: readonly [number, number]): number => frames.filter(([s, w]) => (level === undefined ? s + w > 0 : s === level[0] && w === level[1])).length * FRAME;
/** Whether a time is right to within the frames a page works in. */
const about = (ms: number, want: number): boolean => Math.abs(ms - want) <= 2 * FRAME;

describe('a gamepad that shakes', () => {
  it('does so as strongly and as long as asked', () => {
    const p = page();
    p.frame([rumble(1, 0.5, 0.2)]);
    const [now] = [p.pads[0]!.motors!.felt];
    const then = p.feel(30);
    expect(now).toEqual([1, 0.5]);
    expect(about(felt(then, [1, 0.5]) + FRAME, 200)).toBe(true);
    expect(felt(then)).toBe(felt(then, [1, 0.5]));
  });

  it('is felt as the strongest of what overlaps: no sum, and the longer one goes on after the stronger', () => {
    const p = page();
    p.frame([rumble(0.25, 0, 1), rumble(1, 0, 0.1)]);
    p.frame([rumble(0, 0.5, 0.3)]);
    const then = p.feel(80);
    expect(about(felt(then, [1, 0.5]), 100)).toBe(true);
    expect(about(felt(then, [0.25, 0.5]), 200)).toBe(true);
    expect(about(felt(then), 1000)).toBe(true);
    expect(then.every(([s, w]) => s <= 1 && w <= 0.5)).toBe(true);
  });

  it('goes on past the longest effect a browser plays, without a gap', () => {
    const p = page();
    p.frame([rumble(0.5, 0.5, 10)]);
    const then = p.feel(700);
    const end = then.findIndex(([s]) => s === 0);
    expect(about(end * FRAME, 10_000)).toBe(true);
    expect(felt(then.slice(end))).toBe(0);
    expect(p.pads[0]!.motors!.told).toBeLessThan(6);
  });

  it('a script may ask at every step: the motors are not told at each', () => {
    const p = page();
    const { motors } = p.pads[0]!;
    let gaps = 0;
    for (let i = 0; i < 300; i += 1) {
      p.frame([rumble(0.5, 0.25, 0.15)]);
      if (motors!.felt[0] !== 0.5) gaps += 1;
    }
    expect(gaps).toBe(0);
    expect(motors!.told).toBeLessThan(80);
    // One that swells tells them a little more often, never at every frame.
    const before = motors!.told;
    for (let i = 0; i < 100; i += 1) p.frame([rumble(i / 100, 0, 0.05)]);
    expect(motors!.told - before).toBeLessThan(60);
  });

  it('stops when a script says so, and with a new run', () => {
    const p = page();
    p.frame([rumble(1, 1, 5)]);
    p.frame([{ op: 'stopRumble' }]);
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
    p.frame([rumble(1, 1, 5)]);
    p.frame([{ op: 'newRun' }]);
    expect(felt(p.feel(10))).toBe(0);
  });

  it('stands still while the game does, and then goes on for what was left', () => {
    const p = page();
    p.frame([rumble(1, 0, 0.5)]);
    const before = felt(p.feel(10));
    expect(felt(p.feel(100, true))).toBe(0);
    expect(p.input.padsNow()).toEqual([]);
    expect(about(before + felt(p.feel(100)), 500)).toBe(true);
  });

  it('stands still on a hidden page and when the page goes', () => {
    const p = page();
    p.frame([rumble(1, 0, 1)]);
    p.show(false);
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
    // (A game others play on with goes on behind it.)
    expect(felt(p.feel(20))).toBe(0);
    p.show(true);
    expect(felt(p.feel(5))).toBeGreaterThan(0);
    p.win.dispatch('pagehide');
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
    p.feel(5);
    p.input.detach();
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
  });

  it('shakes as strongly as its player wants it to', () => {
    const p = page();
    p.input.setPadStrength('rumble', 0.5);
    p.frame([rumble(1, 0.5, 1)]);
    expect(p.pads[0]!.motors!.felt).toEqual([0.5, 0.25]);
    p.input.setPadStrength('rumble', 0);
    expect(felt(p.feel(5))).toBe(0);
    p.input.setPadStrength('rumble', 1);
    // (The game asked for as much all along.)
    expect(p.feel(2).at(-1)).toEqual([1, 0.5]);
  });

  it('a gamepad that refuses, or has no motors, costs the game nothing', async () => {
    const p = page();
    for (const how of ['throws', 'rejects'] as const) {
      p.pads[0]!.motors!.refuses = how;
      p.frame([rumble(1, 1, 0.1)]);
      p.feel(10);
    }
    await Promise.resolve();
    expect(p.input.activeDeviceInfo()).toEqual({ device: 'gamepad', gamepadId: 'Pad 0', pad: { rumble: true } });
    const none = page({ motors: false });
    none.frame([rumble(1, 1, 0.1)]);
    expect(none.input.activeDeviceInfo()).toEqual({ device: 'gamepad', gamepadId: 'Pad 0' });
  });
});

describe('whose gamepad shakes', () => {
  it('is the one in the player\'s hand: none while they play on the keyboard', () => {
    const p = page({ pads: 2 });
    p.frame([rumble(1, 0, 2)]);
    p.key();
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
    // (What it could do is told all the same: a button about it is clicked with the mouse.)
    expect(p.input.activeDeviceInfo()).toEqual({ device: 'keyboard', gamepadId: 'Pad 0', pad: { rumble: true } });
    p.use(0);
    expect(p.pads[0]!.motors!.felt).toEqual([1, 0]);
    // It runs empty and they take the other: the rest is felt there.
    p.pads[0]!.there = false;
    p.use(1);
    expect(p.pads[1]!.motors!.felt).toEqual([1, 0]);
  });

  it('another one plugged in where theirs was is not theirs before they use it', () => {
    const p = page();
    p.frame([rumble(1, 0, 5)]);
    p.pads[0]!.there = false;
    p.frame();
    Object.assign(p.pads[0]!, { there: true, id: 'Another' });
    void p.pads[0]!.motors!.reset();
    expect(felt(p.feel(5))).toBe(0);
    p.use(0);
    expect(p.pads[0]!.motors!.felt).toEqual([1, 0]);
  });

  it('with several players at the machine each has their own, and what was asked for goes with whoever leaves', () => {
    const p = page({ pads: 2 });
    const START = 9;
    p.input.setPlayers({ slots: [2], room: 1, joinAction: null });
    p.use(0);
    p.pads[1]!.down.add(START);
    p.frame();
    expect(p.input.takeJoins()).toBe(1);
    p.input.setPlayers({ slots: [2, 5], room: 0, joinAction: null });
    p.pads[1]!.down.clear();
    p.frame();
    p.frame([{ ...rumble(1, 0, 3), player: 2 }, { ...rumble(0, 0.5, 3), player: 5 }]);
    expect(p.pads.map((x) => x.motors!.felt)).toEqual([[1, 0], [0, 0.5]]);
    expect(p.input.playerDevices()).toEqual([{ slot: 5, device: 'gamepad', gamepadId: 'Pad 1', pad: { rumble: true } }]);
    expect(p.input.padsNow().map((x) => [x.player, x.rumble])).toEqual([[2, { strong: 1, weak: 0 }], [5, { strong: 0, weak: 0.5 }]]);
    // One leaves, and somebody gets their number and gamepad at once.
    p.frame([{ op: 'gone', player: 5 }]);
    p.input.setPlayers({ slots: [2, 5], room: 0, joinAction: null });
    p.use(1);
    expect(p.pads.map((x) => x.motors!.felt)).toEqual([[1, 0], [0, 0]]);
    p.frame([{ ...rumble(0, 0.5, 3), player: 5 }]);
    // The first one leaves: the other goes on with theirs, before they touch it again.
    p.frame([{ op: 'gone', player: 2 }, { ...rumble(0.25, 0, 3), player: 5 }]);
    p.input.setPlayers({ slots: [5], room: 1, joinAction: null });
    p.frame();
    expect(p.pads.map((x) => x.motors!.felt)).toEqual([[0, 0], [0.25, 0.5]]);
    expect(p.input.activeDeviceInfo()).toMatchObject({ device: 'gamepad', gamepadId: 'Pad 1' });
  });

  it('what is asked for whoever comes first is felt on the gamepad at hand, and theirs once they are there', () => {
    const p = page({ pads: 2 });
    p.input.setPlayers({ slots: [], room: 2, joinAction: null });
    p.frame([rumble(1, 0, 3)]);
    expect(p.pads.map((x) => x.motors!.felt)).toEqual([[1, 0], [0, 0]]);
    p.input.setPlayers({ slots: [1], room: 1, joinAction: null });
    p.use(0);
    expect(p.input.padsNow().map((x) => x.player)).toEqual([1]);
    p.frame([{ op: 'gone', player: 1 }]);
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
  });

  it('a virtual gamepad feels nothing: observers are told what it is made to do', () => {
    const p = page();
    p.input.useVirtualPad();
    p.frame([rumble(1, 0, 2), { op: 'trigger', side: 'right', effect: { kind: 'resistance', from: 0.5, strength: 1 } }]);
    expect(p.pads[0]!.motors!.felt).toEqual([0, 0]);
    expect(p.input.activeDeviceInfo().pad).toEqual({ rumble: true, triggers: true, touchpad: true });
    expect(p.input.padsNow()).toEqual([{ player: null, rumble: { strong: 1, weak: 0 }, left: null, right: { kind: 'resistance', from: 0.5, strength: 1 } }]);
  });
});
