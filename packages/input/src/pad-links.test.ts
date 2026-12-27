/**
 * DualSense gamepads used directly, through the real browser binding: what
 * the game reads of them and what the hands on them feel, on a browser whose
 * own list of gamepads lacks both (Windows) and on one that has the rumble.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PadOutput } from '@thirdlight/runtime';

import type { InputActionLike } from './actions';
import { BUTTON, machine, SoftDualSense, type Side } from './dualsense-fixture';
import { FRAME, gamepadPage, type Asked } from './gamepad-page-fixture';

const ACTIONS: readonly InputActionLike[] = [
  { name: 'move', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadStick', x: 0, y: 1 }] },
  { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: BUTTON.cross }] },
  { name: 'next', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: BUTTON.right }] },
  { name: 'brake', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: BUTTON.L2 }] },
];
const TOUCHPAD: readonly InputActionLike[] = [
  ...(['up', 'down', 'left', 'right'] as const).map((direction): InputActionLike => ({ name: `swipe_${direction}`, type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadSwipe', direction }] })),
  { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadTouchMove' }] },
];
const SWIPES = ['swipe_up', 'swipe_down', 'swipe_left', 'swipe_right'];

const PUSHES: PadOutput = { op: 'trigger', side: 'right', effect: { kind: 'resistance', from: 0.5, strength: 1 } };
const rumble = (strong: number, weak: number, seconds: number): PadOutput => ({ op: 'rumble', strong, weak, seconds });

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => void vi.useRealTimers());

/** A page on such a machine, a host frame at a time; the gamepads report between two frames. */
function play(m: ReturnType<typeof machine>, pads: readonly SoftDualSense[], actions: readonly InputActionLike[] = ACTIONS) {
  const clock = { now: 1000 };
  const page = gamepadPage({ list: m.list, clock, config: { actions }, navigator: m.navigator });
  const p = {
    ...page,
    async frame(asked: readonly Asked[] = [], still = false) {
      for (const pad of pads) pad.report();
      const sampled = page.frame(asked, still);
      await vi.advanceTimersByTimeAsync(FRAME);
      return sampled;
    },
    async frames(n: number, asked: readonly Asked[] = [], still = false) {
      let last = await p.frame(asked, still);
      for (let i = 1; i < n; i += 1) last = await p.frame([], still);
      return last;
    },
    /** Somebody presses a button for a moment, as long as people do. */
    async press(pad: SoftDualSense, button: number, frames = 7) {
      pad.held.buttons.add(button);
      await p.frames(frames);
      pad.held.buttons.delete(button);
      await p.frames(2);
    },
    /** A finger goes over the touchpad in so many frames; the actions it pressed. */
    async drag(pad: SoftDualSense, from: readonly [number, number], to: readonly [number, number], frames: number) {
      const pressed: string[] = [];
      pad.held.fingers = [{ id: (p.touches += 1), x: from[0], y: from[1] }];
      for (let i = 0; i <= frames; i += 1) {
        const t = i / frames;
        Object.assign(pad.held.fingers[0]!, { x: from[0] + (to[0] - from[0]) * t, y: from[1] + (to[1] - from[1]) * t });
        const { actions: now } = await p.frame();
        pressed.push(...SWIPES.filter((name) => now?.[name]?.p === 'pressed'));
      }
      pad.held.fingers = [];
      await p.frame();
      return pressed;
    },
    touches: 0,
  };
  return p;
}
/** One player with one DualSense the page may use, who pressed a button on it. */
async function one(options: ConstructorParameters<typeof SoftDualSense>[0] = {}, actions = ACTIONS, system: 'windows' | 'linux' = 'windows') {
  const pad = new SoftDualSense(options);
  const m = machine(system, [pad], { allowed: [pad] });
  const p = play(m, [pad], actions);
  await p.press(pad, BUTTON.cross);
  return { pad, m, p };
}

describe.each([
  ['over a cable', {}],
  ['over Bluetooth', { bluetooth: true }],
] as const)('a DualSense %s', (_name, options) => {
  it('rumbles where the browser gives it no motors, for as long and as strongly as asked', async () => {
    const { pad, p } = await one(options);
    await p.frame([rumble(1, 0.5, 0.3)]);
    const felt: (readonly [number, number])[] = [];
    for (let i = 0; i < 40; i += 1) {
      await p.frame();
      felt.push(pad.rumble);
    }
    const [strong, weak] = felt[4]!;
    expect(strong).toBeCloseTo(1, 1);
    expect(weak).toBeCloseTo(0.5, 1);
    const ms = felt.filter(([s]) => s > 0).length * FRAME;
    expect(ms).toBeGreaterThan(200);
    expect(ms).toBeLessThan(360);
    expect(felt.at(-1)).toEqual([0, 0]);
  });

  it('shakes the older way with an older firmware, as strongly', async () => {
    const { pad, p } = await one({ ...options, firmware: 0x0154 });
    await p.frames(6, [rumble(1, 0.5, 1)]);
    expect(pad.rumble[0]).toBeCloseTo(1, 1);
    expect(pad.rumble[1]).toBeCloseTo(0.5, 1);
  });

  it('has its triggers push back, click and shake where a script says', async () => {
    const { pad, p } = await one(options);
    const at = (side: Side) => [0.1, 0.3, 0.5, 0.7, 0.95].map((pull) => pad.finger(side, pull));
    await p.frames(4, [{ op: 'trigger', side: 'right', effect: { kind: 'resistance', from: 0.45, strength: 0.5 } }]);
    expect(at('right').map((f) => f.push)).toEqual([0, 0, 0.5, 0.5, 0.5]);
    expect(at('left').map((f) => f.push)).toEqual([0, 0, 0, 0, 0]);
    await p.frames(4, [{ op: 'trigger', side: 'left', effect: { kind: 'click', from: 0.4, to: 0.6, strength: 1 } }]);
    // (It gives way: past it there is nothing, and the other one goes on as it was.)
    expect(at('left').map((f) => f.push)).toEqual([0, 0, 1, 0, 0]);
    expect(at('right').map((f) => f.push)).toEqual([0, 0, 0.5, 0.5, 0.5]);
    await p.frames(4, [{ op: 'trigger', side: 'both', effect: { kind: 'vibration', from: 0.2, strength: 0.25, frequency: 30 } }]);
    expect(at('left').map((f) => [f.push, f.shakes])).toEqual([[0, 0], [0.25, 30], [0.25, 30], [0.25, 30], [0.25, 30]]);
    await p.frames(4, [{ op: 'trigger', side: 'both', effect: null }]);
    expect([...at('left'), ...at('right')].every((f) => f.push === 0)).toBe(true);
  });

  it('is played on with every button, stick and trigger as before', async () => {
    const { pad, p } = await one(options);
    await p.frames(6, [PUSHES]);
    pad.held.sticks = [1, 0, 0, 0];
    pad.held.L2 = 0.5;
    pad.held.buttons.add(BUTTON.cross);
    const { actions } = await p.frame();
    expect(actions!['move']!.x).toBeCloseTo(1, 1);
    expect(actions!['brake']!.v).toBeGreaterThan(0.4);
    expect(actions!['brake']!.v).toBeLessThan(0.55);
    expect(actions!['jump']!.p).toBe('pressed');
    pad.held.buttons.clear();
    pad.held.sticks = [0, -1, 0, 0];
    pad.held.buttons.add(BUTTON.right);
    const next = await p.frame();
    expect(next.actions!['jump']!.p).toBe('released');
    expect(next.actions!['next']!.p).toBe('pressed');
    expect(next.actions!['move']!.y).toBeCloseTo(1, 1);
    expect(p.input.activeDeviceInfo().pad).toEqual({ rumble: true, triggers: true, touchpad: true });
  });

  it('a held button is no second press when the page takes it over', async () => {
    const { pad, p } = await one(options);
    pad.held.buttons.add(BUTTON.cross);
    const phases = [(await p.frame()).actions!['jump']!.p];
    phases.push((await p.frame([PUSHES])).actions!['jump']!.p);
    for (let i = 0; i < 12; i += 1) phases.push((await p.frame()).actions!['jump']!.p);
    expect(pad.finger('right', 0.8).push).toBe(1);
    expect(phases.filter((x) => x === 'pressed')).toHaveLength(1);
    expect(phases.slice(1).every((x) => x === 'held')).toBe(true);
  });
});

describe('what its triggers do', () => {
  it('is lifted while the game stands still or nobody looks, and comes back', async () => {
    const { pad, p } = await one();
    const push = (): number => pad.finger('right', 0.9).push;
    await p.frames(3, [PUSHES]);
    expect(push()).toBe(1);
    await p.frames(3, [], true);
    expect(push()).toBe(0);
    await p.frames(2);
    expect(push()).toBe(1);
    p.show(false);
    expect(push()).toBe(0);
    p.show(true);
    await p.frames(3);
    expect(push()).toBe(1);
    await p.frames(3, [{ op: 'newRun' }]);
    expect(push()).toBe(0);
    await p.frames(3, [PUSHES]);
    p.input.detach();
    expect(push()).toBe(0);
    expect(pad.opened).toBe(false);
  });

  it('is as strong as the player wants it, or nothing at all', async () => {
    const { pad, p } = await one();
    p.input.setPadStrength('triggerEffects', 0.5);
    await p.frames(3, [PUSHES]);
    expect(pad.finger('right', 0.9).push).toBe(0.5);
    p.input.setPadStrength('triggerEffects', 0);
    await p.frames(3);
    expect(pad.finger('right', 0.9).push).toBe(0);
    p.input.setPadStrength('triggerEffects', 1);
    await p.frames(3);
    expect(pad.finger('right', 0.9).push).toBe(1);
  });

  it('may be asked for at every step: the gamepad is told when it changes', async () => {
    const { pad, p } = await one();
    await p.frames(4, [PUSHES]);
    const before = pad.told;
    p.input.setPadStrength('triggerEffects', 0.8);
    for (let i = 0; i < 60; i += 1) await p.frame([PUSHES]);
    expect(pad.told - before).toBeLessThan(4);
  });

  it('ends with the player who goes to the keyboard', async () => {
    const { pad, p } = await one();
    await p.frames(3, [PUSHES, rumble(1, 0, 5)]);
    p.key();
    await p.frames(2);
    expect([pad.finger('right', 0.9).push, pad.rumble[0]]).toEqual([0, 0]);
    // The button about their gamepad is there for the mouse in their hand.
    expect(p.input.activeDeviceInfo()).toMatchObject({ device: 'keyboard', pad: { triggers: true } });
    await p.press(pad, BUTTON.circle);
    expect(pad.finger('right', 0.9).push).toBe(1);
  });
});

describe('the touchpad', () => {
  const actions = [...ACTIONS, ...TOUCHPAD];

  it.each([
    ['up', [0.5, 0.9], [0.5, 0.2]],
    ['down', [0.5, 0.1], [0.52, 0.8]],
    ['left', [0.8, 0.5], [0.4, 0.5]],
    ['right', [0.2, 0.5], [0.6, 0.6]],
  ] as const)('a swipe %s presses its action once', async (way, from, to) => {
    const { pad, p } = await one({ bluetooth: true }, actions);
    expect(await p.drag(pad, from, to, 8)).toEqual([`swipe_${way}`]);
    expect(await p.drag(pad, from, to, 8)).toEqual([`swipe_${way}`]);
  });

  it('a finger that rests, wanders or goes across swipes nothing', async () => {
    const { pad, p } = await one({}, actions);
    expect(await p.drag(pad, [0.5, 0.5], [0.52, 0.5], 60)).toEqual([]);
    expect(await p.drag(pad, [0.1, 0.5], [0.9, 0.5], 200)).toEqual([]);
    expect(await p.drag(pad, [0.2, 0.2], [0.45, 0.65], 8)).toEqual([]);
  });

  it('a swipe that is over before the game looks counts', async () => {
    const { pad, p } = await one({}, actions);
    for (const x of [0.2, 0.35, 0.5, 0.7]) {
      pad.held.fingers = [{ id: 40, x, y: 0.5 }];
      pad.report();
    }
    pad.held.fingers = [];
    expect((await p.frame()).actions!['swipe_right']!.p).toBe('pressed');
    expect((await p.frame()).actions!['swipe_right']!.p).toBe('released');
  });

  it('one made while nobody looked does not', async () => {
    const { pad, p } = await one({}, actions);
    p.show(false);
    for (const x of [0.2, 0.35, 0.5, 0.7]) {
      pad.held.fingers = [{ id: 41, x, y: 0.5 }];
      pad.report();
    }
    pad.held.fingers = [];
    await vi.advanceTimersByTimeAsync(5000);
    p.passed(5000);
    p.show(true);
    for (let i = 0; i < 4; i += 1) expect((await p.frame()).actions?.['swipe_right']?.p ?? 'none').toBe('none');
  });

  it('gives how far a finger moved, and where the fingers are', async () => {
    const { pad, p } = await one({}, actions);
    pad.held.fingers = [{ id: 7, x: 0.5, y: 0.5 }, { id: 8, x: 0.1, y: 0.1 }];
    await p.frame();
    pad.held.fingers = [{ id: 7, x: 0.53, y: 0.5 }, { id: 8, x: 0.1, y: 0.2 }];
    const { actions: now, touch } = await p.frame();
    // Percent of its width, like a mouse over the view; up is positive.
    expect(now!['look']).toMatchObject({ i: 1 });
    expect(now!['look']!.x).toBeCloseTo(3, 0);
    expect(now!['look']!.y).toBe(0);
    expect(touch!.map((t) => t.id)).toEqual([7, 8]);
    expect(touch![0]!.x).toBeCloseTo(0.53, 2);
    expect(touch![0]!.dx).toBeCloseTo(0.03, 2);
    expect(touch![1]!.dy).toBeCloseTo(0.1, 2);
    pad.held.fingers = [{ id: 8, x: 0.1, y: 0.1 }];
    // (The one that is left leads now.)
    const last = await p.frame();
    expect(last.actions!['look']!.y).toBeCloseTo(0.1 * (1080 / 1920) * 100, 0);
    pad.held.fingers = [];
    expect((await p.frame()).touch).toBeUndefined();
  });
});

describe('when a DualSense is used directly', () => {
  it('not before the game uses what only that gives', async () => {
    const { pad, m, p } = await one({ bluetooth: true });
    expect([pad.opened, pad.told]).toEqual([false, 0]);
    expect(p.input.activeDeviceInfo().pad).toEqual({ connectable: true });
    await p.frame([{ op: 'touchpad' }]);
    await p.frames(2);
    expect(pad.opened).toBe(true);
    expect(m.asked).toBe(0);
  });

  it('not for a rumble where the browser has its motors', async () => {
    const { pad, m, p } = await one({}, ACTIONS, 'linux');
    const motors: number[] = [];
    const list = m.list;
    m.list = () => list().map((gp) => (gp === null ? null : { ...gp, vibrationActuator: { playEffect: (_t: string, e: { strongMagnitude: number }) => void motors.push(e.strongMagnitude) } } as unknown as Gamepad));
    const q = play(m, [pad]);
    await q.press(pad, BUTTON.cross);
    await q.frames(3, [rumble(1, 1, 0.1)]);
    expect(motors[0]).toBe(1);
    expect(pad.opened).toBe(false);
    p.input.detach();
  });

  it('a game whose controls read the touchpad has it from the start', async () => {
    const { pad, p } = await one({ bluetooth: true }, [...ACTIONS, ...TOUCHPAD]);
    expect(pad.opened).toBe(true);
    expect(await p.drag(pad, [0.2, 0.5], [0.7, 0.5], 6)).toEqual(['swipe_right']);
  });

  it('one the page has no leave for stays the browser\'s, and is played on', async () => {
    const pad = new SoftDualSense();
    const p = play(machine('windows', [pad]), [pad]);
    await p.press(pad, BUTTON.cross);
    await p.frames(3, [PUSHES, rumble(1, 1, 1)]);
    expect(pad.told).toBe(0);
    pad.held.buttons.add(BUTTON.cross);
    expect((await p.frame()).actions!['jump']!.p).toBe('pressed');
  });

  it('one that Bluetooth keeps in its full reports from an earlier game is played on all the same', async () => {
    const pad = new SoftDualSense({ bluetooth: true, full: true });
    const m = machine('windows', [pad], { allowed: [pad] });
    const p = play(m, [pad]);
    await p.frames(2, [PUSHES]);
    await p.press(pad, BUTTON.cross, 40);
    pad.held.buttons.add(BUTTON.cross);
    expect((await p.frame()).actions!['jump']!.p).toBe('pressed');
    expect(p.input.activeDeviceInfo()).toMatchObject({ device: 'gamepad', pad: { triggers: true } });
    await p.frames(2);
    expect(pad.finger('right', 0.9).push).toBe(1);
  });

  it('goes and comes back', async () => {
    const { pad, m, p } = await one({ bluetooth: true });
    await p.frames(4, [PUSHES]);
    m.unplug(pad);
    await p.frames(3);
    expect(p.input.activeDeviceInfo().pad).toBeUndefined();
    m.plugIn(pad);
    await p.press(pad, BUTTON.cross, 40);
    pad.held.buttons.add(BUTTON.cross);
    expect((await p.frame()).actions!['jump']!.p).toBe('pressed');
    expect(pad.finger('right', 0.9).push).toBe(1);
  });
});

describe('two DualSenses', () => {
  /** Two players, each with their own; the page may use both. */
  async function two(options: ConstructorParameters<typeof SoftDualSense>[0]) {
    const pads = [new SoftDualSense(options), new SoftDualSense(options)] as const;
    const m = machine('windows', [...pads], { allowed: pads });
    const p = play(m, pads);
    p.input.setPlayers({ slots: [1], room: 1, joinAction: null });
    await p.press(pads[0], BUTTON.cross);
    await p.press(pads[1], BUTTON.options);
    expect(p.input.takeJoins()).toBe(1);
    p.input.setPlayers({ slots: [1, 2], room: 0, joinAction: null });
    await p.frames(3);
    return { pads, m, p };
  }

  it('each player feels what is meant for them', async () => {
    const { pads, p } = await two({ bluetooth: true });
    await p.frames(3, [{ ...PUSHES, player: 1 }, { op: 'trigger', side: 'left', effect: { kind: 'resistance', from: 0, strength: 1 }, player: 2 }]);
    // Nothing says yet whose is whose, so neither was told anything.
    expect(pads.map((x) => x.told)).toEqual([0, 0]);
    // Both press the same button: that tells nothing either.
    for (const x of pads) x.held.buttons.add(BUTTON.square);
    await p.frames(10);
    expect(pads.map((x) => x.told)).toEqual([0, 0]);
    for (const x of pads) x.held.buttons.clear();
    await p.frames(3);
    await p.press(pads[1], BUTTON.circle);
    await p.frames(3);
    expect(pads.map((x) => [x.finger('left', 0.5).push, x.finger('right', 0.9).push])).toEqual([[0, 1], [1, 0]]);
    // And each still plays their own.
    pads[1].held.buttons.add(BUTTON.cross);
    const now = await p.frame();
    expect([now.actions!['jump']!.p, now.players!['2']!.actions!['jump']!.p]).toEqual(['none', 'pressed']);
  });

  it('one after another: a button both hold when the second comes to it does not mix them up', async () => {
    const { pads, p } = await two({});
    await p.frame([{ ...PUSHES, player: 1 }]);
    await p.frame();
    pads[0].held.buttons.add(BUTTON.square);
    await p.frames(2);
    pads[1].held.buttons.add(BUTTON.square);
    await p.frames(10);
    for (const x of pads) x.held.buttons.clear();
    await p.frames(2);
    await p.press(pads[0], BUTTON.triangle);
    await p.frames(3);
    expect(pads.map((x) => x.finger('right', 0.9).push)).toEqual([1, 0]);
  });
});

describe('a game that ends without a word (a script\'s error)', () => {
  it('lets go of the gamepad: it neither shakes nor pushes back on', async () => {
    const { pad, p } = await one();
    await p.frames(4, [rumble(1, 1, 10), PUSHES]);
    expect([pad.rumble[0], pad.finger('right', 0.9).push]).toEqual([1, 1]);
    p.passed(2500);
    await vi.advanceTimersByTimeAsync(2500);
    expect([pad.rumble, pad.finger('right', 0.9).push]).toEqual([[0, 0], 0]);
  });
});

describe('the player lets the game use it', () => {
  /** A page that has no leave yet, whose player has a DualSense in hand. */
  async function without() {
    const pad = new SoftDualSense({ bluetooth: true });
    const m = machine('windows', [pad]);
    const p = play(m, [pad]);
    await p.press(pad, BUTTON.cross);
    await p.frames(2, [PUSHES]);
    return { pad, m, p, tells: () => p.input.activeDeviceInfo().pad };
  }

  it('with a click: the browser asks them, and what the game asked for is felt', async () => {
    const { pad, m, p, tells } = await without();
    expect(tells()).toEqual({ connectable: true });
    m.choice = pad;
    m.clicked();
    p.input.connectPad();
    await p.frames(8);
    expect(m.asked).toBe(1);
    expect(tells()).toEqual({ rumble: true, triggers: true, touchpad: true });
    expect(pad.finger('right', 0.9).push).toBe(1);
  });

  it('with a button of the gamepad: the browser asks at the next click or key', async () => {
    const { pad, m, p, tells } = await without();
    m.choice = pad;
    p.input.connectPad();
    await p.frames(3);
    expect([m.asked, tells()]).toEqual([0, { connectable: true, connecting: true }]);
    m.clicked();
    p.win.dispatch('keydown', { code: 'KeyE' });
    await p.frames(8);
    expect([m.asked, tells()?.triggers]).toEqual([1, true]);
  });

  it('who closes the browser\'s window, or never clicks, is where they were', async () => {
    const { m, p, tells } = await without();
    p.input.connectPad();
    await p.frames(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tells()).toEqual({ connectable: true });
    m.clicked();
    p.win.dispatch('keydown', { code: 'KeyE' });
    await p.frames(2);
    expect(m.asked).toBe(0);
    p.input.connectPad();
    await p.frames(4);
    expect([m.asked, tells()]).toEqual([1, { connectable: true }]);
  });

  it('one that cannot be opened is told as such, and may be tried again', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { pad, m, p, tells } = await without();
    Object.assign(m, { choice: pad });
    pad.busy = true;
    m.clicked();
    p.input.connectPad();
    await p.frames(4);
    expect(tells()).toEqual({ connectable: true, connectFailed: true });
    expect(said).toHaveBeenCalledOnce();
    pad.busy = false;
    p.input.connectPad();
    await p.frames(8);
    expect(tells()?.triggers).toBe(true);
    said.mockRestore();
  });

  it('a browser without a way to, or a page that may not, offers nothing', async () => {
    const pad = new SoftDualSense();
    const m = machine('windows', [pad]);
    const p = gamepadPage({ list: m.list, clock: { now: 0 }, navigator: {} });
    pad.held.buttons.add(BUTTON.cross);
    p.frame();
    p.frame();
    expect(p.input.activeDeviceInfo().pad).toBeUndefined();
    p.input.connectPad();
    expect(m.asked).toBe(0);
  });
});
