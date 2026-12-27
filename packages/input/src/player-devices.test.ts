/**
 * Which device is whose with several players at one machine, on plain device
 * states and a clock of the test's own.
 */
import { describe, expect, it } from 'vitest';
import type { InputConfigLike } from './actions';
import { createPlayerDevices, type LocalPlayers } from './player-devices';

const CONFIG: InputConfigLike = {
  actions: [
    { name: 'move', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'gamepadStick', x: 0, y: 1 }, { kind: 'keys2d', up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD' }] },
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0 }, { kind: 'key', code: 'Space' }] },
    { name: 'comeIn', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 3 }, { kind: 'key', code: 'KeyJ' }] },
  ],
} as InputConfigLike;

const A = 0;
const Y = 3;
const START = 9;
const HAND = { keys: new Set<string>(), pressedKeys: new Set<string>(), pointer: null, sample: null };
const only = (slots: readonly number[], more: Partial<LocalPlayers> = {}): LocalPlayers => ({ slots, room: 4 - slots.length, joinAction: null, ...more });

/** A table with gamepads on it: `press`, `push` and `unplug` change them, `look` is a poll 16 ms later. */
function table(pads: number, players: LocalPlayers | null = only([1])) {
  const d = createPlayerDevices(CONFIG);
  const state = Array.from({ length: pads }, () => ({ down: new Set<number>(), x: 0, there: true }));
  let now = 0;
  const list = () => state.map((p) => (p.there ? { buttons: Array.from({ length: 17 }, (_, i) => p.down.has(i)), axes: [p.x, 0, 0, 0] } : null));
  const t = {
    d,
    list,
    look(ms = 16): void {
      now += ms;
      d.look(list(), now, false);
    },
    /** A button goes down (seen at once) and up again. */
    press(i: number, button: number): void {
      state[i]!.down.add(button);
      t.look();
      state[i]!.down.delete(button);
      t.look();
    },
    down: (i: number, button: number) => void state[i]!.down.add(button),
    up: (i: number, button: number) => void state[i]!.down.delete(button),
    push: (i: number, x: number) => void (state[i]!.x = x),
    plug: (i: number, there: boolean) => void (state[i]!.there = there),
    /** The first player plays on a device for a while. */
    firstPlays(on: number | 'keyboard', ms: number): void {
      for (let at = 0; at < ms; at += 16) {
        now += 16;
        d.firstPlaysOn(on, now);
      }
    },
    key: (code: string) => d.key(code, now),
    sample: () => d.sample(list(), HAND, now, () => undefined),
    /** The game lets everybody in who asked. */
    letIn(from: LocalPlayers): LocalPlayers {
      const n = d.takeRequests();
      const next = only([...from.slots, ...Array.from({ length: n }, (_, i) => (from.slots.at(-1) ?? 0) + 1 + i)], { joinAction: from.joinAction });
      d.set(next);
      return next;
    },
  };
  d.set(players);
  t.look();
  return t;
}

describe('a game of one player', () => {
  it('has every device and asks for nobody', () => {
    const t = table(2, null);
    t.press(0, START);
    t.press(1, START);
    expect(t.d.on).toBe(false);
    expect([t.d.isTaken(0), t.d.isTaken(1), t.d.keyboardTaken]).toEqual([false, false, false]);
    expect(t.d.takeRequests()).toBe(0);
    expect(t.sample()).toBeNull();
  });

  it('that nobody may join by a press keeps every gamepad too', () => {
    const t = table(2, only([1], { room: 0 }));
    t.firstPlays(0, 100);
    t.press(1, START);
    expect(t.d.takeRequests()).toBe(0);
    expect(t.d.isTaken(1)).toBe(false);
  });
});

describe('joining', () => {
  it('Start on another gamepad asks for a player, who plays on it from then on', () => {
    const t = table(2);
    t.firstPlays(0, 100);
    t.down(1, START);
    t.look();
    expect(t.d.isTaken(1)).toBe(true);
    expect(t.d.playerOf(1)).toBe(null); // The game has not let them in yet.
    t.letIn(only([1]));
    expect(t.d.devices()).toEqual([{ slot: 2, device: 1 }]);
    expect(t.d.playerOf(1)).toBe(2);
    t.up(1, START);
    t.push(1, 1);
    t.look();
    expect(t.sample()).toMatchObject({ 2: { actions: { move: { x: 1 }, jump: { p: 'none' } } } });
  });

  it('the press a browser first shows a gamepad for counts, what one holds from before the game does not', () => {
    const t = table(3);
    t.firstPlays('keyboard', 3000);
    t.plug(1, false);
    t.look();
    t.plug(1, true);
    t.down(1, START);
    t.look();
    expect(t.d.takeRequests()).toBe(1);
    const pads = [{ buttons: Array.from({ length: 17 }, (_, i) => i === START), axes: [0, 0, 0, 0] }];
    const d = createPlayerDevices(CONFIG);
    d.set(only([]));
    d.look(pads, 16, false);
    d.look(pads, 32, false);
    expect(d.takeRequests()).toBe(0);
  });

  it('what a new player holds is held, not pressed', () => {
    const t = table(2);
    t.firstPlays(0, 100);
    t.down(1, A);
    t.down(1, START);
    t.look();
    t.letIn(only([1]));
    expect(t.sample()![2]!.actions!['jump']).toMatchObject({ v: 1, p: 'held' });
    t.up(1, A);
    t.look();
    t.sample();
    t.down(1, A);
    t.look();
    expect(t.sample()![2]).toMatchObject({ actions: { jump: { p: 'pressed' } }, press: { device: 'gamepad', code: 'button0' } });
  });

  it('other buttons ask for nobody and leave the first player alone', () => {
    const t = table(2);
    t.firstPlays(0, 100);
    t.press(1, A);
    expect(t.d.takeRequests()).toBe(0);
    expect(t.d.isTaken(1)).toBe(true); // Theirs is the first gamepad they used.
    expect(t.d.isTaken(0)).toBe(false);
  });

  it('the first player pauses with their own Start', () => {
    const t = table(1);
    t.press(0, START); // The very first press of the game is theirs.
    expect(t.d.takeRequests()).toBe(0);
    t.firstPlays(0, 100);
    t.press(0, START);
    expect(t.d.takeRequests()).toBe(0);
  });

  it('a gamepad tried beside the keyboard still lets somebody in, until the first player has played on it for a while', () => {
    const tried = table(1);
    tried.firstPlays('keyboard', 5000);
    tried.firstPlays(0, 300); // Somebody presses a few buttons.
    tried.press(0, START);
    expect(tried.d.takeRequests()).toBe(1);
    const moved = table(1);
    moved.firstPlays('keyboard', 5000);
    moved.firstPlays(0, 2500);
    moved.press(0, START);
    expect(moved.d.takeRequests()).toBe(0);
    // Back on the keyboard, the gamepad is free again.
    moved.firstPlays('keyboard', 3000);
    moved.press(0, START);
    expect(moved.d.takeRequests()).toBe(1);
  });

  it('a click or a key before playing on a gamepad does not make the gamepad somebody else’s', () => {
    const t = table(1);
    t.firstPlays('keyboard', 100);
    t.firstPlays(0, 100);
    t.press(0, START);
    expect(t.d.takeRequests()).toBe(0);
  });

  it('no more ask than the game has room for', () => {
    const t = table(3, only([1], { room: 1 }));
    t.firstPlays(0, 100);
    t.press(1, START);
    t.press(2, START);
    expect(t.d.takeRequests()).toBe(1);
  });

  it('a gamepad the game let nobody in with plays along again once it is let go', () => {
    const t = table(2);
    t.firstPlays('keyboard', 5000);
    t.down(1, START);
    t.look();
    t.d.takeRequests();
    t.look(4000);
    expect(t.d.isTaken(1)).toBe(true);
    t.look(2000);
    expect(t.d.isTaken(1)).toBe(true); // Still held.
    t.up(1, START);
    t.look();
    expect(t.d.isTaken(1)).toBe(false);
  });

  it('with nobody at the machine any gamepad or Enter joins, and the first plays on what they joined with', () => {
    const nobody = only([]);
    const t = table(2, nobody);
    t.press(1, A);
    expect(t.d.takeRequests()).toBe(0);
    t.down(1, START);
    t.look();
    const one = t.letIn(nobody);
    expect(t.d.first()).toBe(1);
    expect(t.d.isTaken(1)).toBe(true); // The press that joined is let go first.
    t.up(1, START);
    t.look();
    expect([t.d.isTaken(0), t.d.isTaken(1)]).toEqual([true, false]);
    expect(t.key('Enter')).toBe('first'); // One key no longer lets another in.
    t.press(0, START);
    t.letIn(one);
    expect(t.d.devices()).toEqual([{ slot: 2, device: 0 }]);
    const u = table(1, nobody);
    expect(u.key('Enter')).toBe('joins');
    u.letIn(nobody);
    u.press(0, START);
    expect(u.d.takeRequests()).toBe(1);
  });

  it('by the action the project names, also with a key while the first player is on a gamepad', () => {
    const start = only([1], { joinAction: 'comeIn' });
    const t = table(2, start);
    expect(t.key('KeyJ')).toBe('first'); // Nobody used anything yet: this is the first player.
    t.firstPlays(0, 200);
    t.press(1, START);
    expect(t.d.takeRequests()).toBe(0);
    t.press(1, Y);
    const two = t.letIn(start);
    expect(t.key('KeyJ')).toBe('joins');
    t.letIn(two);
    expect(t.d.keyboardTaken).toBe(true);
    expect(t.key('Space')).toBe('another');
    const frame = t.d.sample(t.list(), { ...HAND, keys: new Set(['KeyD']), sample: { x: 0.5, y: 0.5 } }, 10_000, () => undefined);
    expect(frame).toMatchObject({ 3: { actions: { move: { x: 1 } }, pointer: { x: 0.5, y: 0.5 }, press: { device: 'keyboard', code: 'Space' } } });
    expect(frame![2]!.pointer).toBeUndefined();
  });
});

describe('gamepads coming and going', () => {
  it('who loses theirs waits, standing still, for the next free one pressed', () => {
    const t = table(3);
    t.firstPlays(0, 3000);
    t.press(1, START);
    t.letIn(only([1]));
    t.push(1, 1);
    t.look();
    expect(t.sample()![2]!.actions!['move']!.x).toBe(1);
    t.plug(1, false);
    t.look();
    expect(t.d.devices()).toEqual([{ slot: 2, device: null }]);
    expect(t.sample()![2]!.actions!['move']!.x).toBe(0);
    t.press(0, A); // The first player's own.
    expect(t.d.devices()[0]!.device).toBeNull();
    t.press(2, A);
    expect(t.d.devices()).toEqual([{ slot: 2, device: 2 }]);
    expect(t.d.takeRequests()).toBe(0);
  });

  it('the first player gets the next one pressed too, Start included', () => {
    const t = table(2);
    t.firstPlays(0, 3000);
    t.plug(0, false);
    t.look();
    expect(t.d.isTaken(1)).toBe(false);
    t.press(1, START);
    expect(t.d.takeRequests()).toBe(0);
    t.firstPlays(1, 100);
    t.plug(0, true);
    t.look();
    t.press(0, START);
    expect(t.d.takeRequests()).toBe(1);
  });

  it('a player who leaves gives theirs back once nothing on it is held', () => {
    const t = table(2);
    t.firstPlays('keyboard', 3000);
    t.press(1, START);
    t.letIn(only([1]));
    t.down(1, A);
    t.look();
    t.d.set(only([1]));
    expect(t.d.devices()).toEqual([]);
    expect(t.d.isTaken(1)).toBe(true);
    t.up(1, A);
    t.look();
    expect(t.d.isTaken(1)).toBe(false);
  });

  it('when the first player leaves, the next one goes on as the first on their own gamepad', () => {
    const t = table(2);
    t.firstPlays(0, 3000);
    t.press(1, START);
    t.letIn(only([1]));
    t.d.set(only([2]));
    expect(t.d.first()).toBe(2);
    expect([t.d.isTaken(0), t.d.isTaken(1)]).toEqual([true, false]);
    t.press(1, START);
    expect(t.d.takeRequests()).toBe(0);
    t.press(0, START);
    expect(t.d.takeRequests()).toBe(1);
  });

  it('who joins then with the number they gave back has the gamepad they joined with, and the first keeps theirs', () => {
    const t = table(3);
    t.firstPlays('keyboard', 3000);
    t.press(1, START);
    t.letIn(only([1]));
    t.d.set(only([2]));
    // On another gamepad than theirs; and with the keyboard's owner gone, that is the first's too.
    t.press(2, START);
    expect(t.d.takeRequests()).toBe(1);
    t.d.set(only([2, 1]));
    expect(t.d.first()).toBe(2);
    expect(t.d.devices()).toEqual([{ slot: 1, device: 2 }]);
    expect([t.d.isTaken(1), t.d.isTaken(2), t.d.keyboardTaken]).toEqual([false, true, false]);
    t.push(2, 1);
    t.push(1, -1);
    t.look();
    // (What the first does is in the frame's own part, never here.)
    expect(t.sample()).toEqual({ 1: expect.objectContaining({ actions: expect.objectContaining({ move: expect.objectContaining({ x: 1 }) }) }) });
  });
});
