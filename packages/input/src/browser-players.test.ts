/**
 * Several players at one machine through the real browser binding, on fake
 * page and gamepad objects (as `browser.test.ts`): whose input lands where in
 * the frame, and whose presses the menus see.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_INPUT_CONFIG_3D } from './actions';
import { attachBrowserInput, type LocalPlayers, type UiSample } from './browser';

class FakeTarget {
  private readonly listeners = new Map<string, Set<(e: Event) => void>>();
  addEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn));
  }
  removeEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, preventDefault: () => undefined, ...event } as unknown as Event);
  }
}

const START = 9;
const A = 0;
const DOWN = 13;

/** A page with two gamepads and a game with players: `frame` is one host frame (the menus' look, then the step's input). */
function page(options: { readonly pads?: number; readonly players?: LocalPlayers | null } = {}) {
  const pads = Array.from({ length: options.pads ?? 2 }, (_, index) => ({ index, id: `Pad ${index}`, down: new Set<number>(), stick: 0, there: true }));
  const target = new FakeTarget();
  const doc = new FakeTarget();
  const list = (): (Gamepad | null)[] =>
    pads.map((p) => (p.there ? ({ id: p.id, index: p.index, mapping: 'standard', connected: true, axes: [p.stick, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: p.down.has(i), touched: false, value: p.down.has(i) ? 1 : 0 })) } as unknown as Gamepad) : null));
  let now = 0;
  const input = attachBrowserInput(target as unknown as EventTarget, {
    window: Object.assign(new FakeTarget(), { document: doc, isSecureContext: true }) as unknown as Window,
    document: doc as unknown as Document,
    navigator: { getGamepads: list } as unknown as Navigator,
    getGamepads: list,
    inputConfig: DEFAULT_INPUT_CONFIG_3D,
    now: () => now,
  });
  let step = 0;
  let players = options.players === undefined ? { slots: [1], room: 3, joinAction: null } : options.players;
  input.setPlayers(players);
  const t = {
    input,
    pads,
    key: (type: 'keydown' | 'keyup', code: string) => void target.dispatch(type, { code, repeat: false }),
    frame(): { readonly ui: string[]; readonly frame: ReturnType<typeof input.sample>; readonly joins: number } {
      now += 16;
      const ui: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const { player, ...edges }: UiSample = input.sampleUi(false);
        ui.push(...Object.entries(edges).filter(([, on]) => on).map(([k]) => (player === undefined ? k : `${player} ${k}`)));
      }
      const frame = input.sample(step);
      step += 1;
      return { ui, frame, joins: input.takeJoins() };
    },
    frames(n: number): void {
      for (let i = 0; i < n; i += 1) t.frame();
    },
    play(slots: readonly number[]): void {
      players = { slots, room: 4 - slots.length, joinAction: null };
      input.setPlayers(players);
    },
  };
  t.frame();
  return t;
}

describe('several players at one machine', () => {
  it('Start on a second gamepad joins and opens no menu; then each gamepad moves its own player', () => {
    const p = page();
    p.pads[0]!.stick = 1;
    p.frames(2);
    p.pads[1]!.down.add(START);
    const joined = p.frame();
    expect(joined.joins).toBe(1);
    expect(joined.ui).toEqual([]);
    expect(joined.frame.press).toBeUndefined();
    p.play([1, 2]);
    p.pads[1]!.down.delete(START);
    p.pads[1]!.stick = -1;
    const both = p.frame().frame;
    expect(both.actions!['move']!.x).toBe(1);
    expect(both.players![2]!.actions!['move']!.x).toBe(-1);
    expect(p.input.playerDevices()).toEqual([{ slot: 2, device: 'gamepad', gamepadId: 'Pad 1' }]);
  });

  it('the first player on the keyboard, the second on the only gamepad: the device in use stays the keyboard', () => {
    const p = page({ pads: 1 });
    p.key('keydown', 'KeyD');
    p.frames(200);
    p.pads[0]!.down.add(A); // Tried first, as anybody would.
    p.frame();
    p.pads[0]!.down.clear();
    p.frame();
    p.pads[0]!.down.add(START);
    const joined = p.frame();
    expect(joined).toMatchObject({ joins: 1, ui: [] });
    p.play([1, 2]);
    p.pads[0]!.down.clear();
    p.key('keyup', 'KeyD');
    p.key('keydown', 'KeyA');
    p.pads[0]!.stick = 1;
    const { frame } = p.frame();
    expect(frame.actions!['move']!.x).toBe(-1);
    expect(frame.players![2]!.actions!['move']!.x).toBe(1);
    expect(p.input.activeDevice()).toBe('keyboard');
  });

  it('a key held while the second player joins goes on moving the first', () => {
    const p = page({ pads: 1 });
    p.key('keydown', 'KeyD');
    p.frames(200);
    p.pads[0]!.down.add(START);
    p.frame();
    p.play([1, 2]);
    expect(p.frame().frame.actions!['move']!.x).toBe(1);
  });

  it('every player’s gamepad drives the menus and says whose it is, one that did not join drives none', () => {
    const p = page({ pads: 3 });
    p.pads[0]!.stick = 1;
    p.frames(2);
    p.pads[0]!.stick = 0;
    p.frame();
    p.play([1, 2]);
    p.pads[1]!.down.add(A);
    p.frame();
    p.pads[1]!.down.clear();
    p.frame();
    expect(p.input.playerDevices()[0]!.device).toBe('gamepad');
    p.pads[1]!.down.add(START);
    expect(p.frame().ui).toEqual(['2 pause']);
    p.pads[1]!.down = new Set([DOWN]);
    expect(p.frame().ui).toEqual(['2 down']);
    p.pads[2]!.down.add(DOWN);
    p.pads[0]!.down.add(A);
    expect(p.frame().ui).toEqual(['submit']);
  });

  it('an unplugged gamepad leaves its player standing until they press a button on a free one', () => {
    const p = page({ pads: 3 });
    p.key('keydown', 'KeyD');
    p.frames(200);
    p.pads[1]!.down.add(START);
    p.frame();
    p.play([1, 2]);
    p.pads[1]!.down.clear();
    p.pads[1]!.stick = 1;
    expect(p.frame().frame.players![2]!.actions!['move']!.x).toBe(1);
    p.pads[1]!.there = false;
    expect(p.frame().frame.players![2]!.actions!['move']!.x).toBe(0);
    expect(p.input.playerDevices()).toEqual([{ slot: 2, device: null, gamepadId: null }]);
    p.pads[2]!.down.add(A);
    p.frame();
    p.pads[2]!.down.clear();
    p.pads[2]!.stick = -1;
    const { frame } = p.frame();
    expect(frame.players![2]!.actions!['move']!.x).toBe(-1);
    expect(frame.actions!['move']!.x).toBe(1);
  });

  it('who waits for a gamepad gets the one whose stick is pushed, also beside a first player on the keyboard', () => {
    const p = page({ pads: 1, players: { slots: [1, 2], room: 2, joinAction: null } });
    p.key('keydown', 'KeyD');
    p.frames(5);
    p.pads[0]!.stick = -1;
    p.frame();
    const { frame } = p.frame();
    expect(frame.actions!['move']!.x).toBe(1);
    expect(frame.players![2]!.actions!['move']!.x).toBe(-1);
    expect(p.input.activeDevice()).toBe('keyboard');
  });

  it('a tab that is left lets go of everybody’s controls', () => {
    const p = page();
    p.pads[0]!.stick = 1;
    p.frames(2);
    p.play([1, 2]);
    p.pads[1]!.down.add(A);
    p.frame();
    p.frame();
    expect(p.frame().frame.players![2]!.actions!['jump']).toMatchObject({ p: 'held' });
    p.input.reset?.('test');
    expect(p.frame().frame.players).toBeUndefined();
    // Held through it: held again, never a new press.
    expect(p.frame().frame.players![2]!.actions!['jump']).toMatchObject({ p: 'held' });
  });

  /** Two players on a gamepad each. */
  const two = (): ReturnType<typeof page> => {
    const p = page();
    p.pads[0]!.stick = 1;
    p.frames(2);
    p.play([1, 2]);
    p.pads[1]!.down.add(A);
    p.frame();
    p.pads[1]!.down.clear();
    p.frame();
    return p;
  };
  type Frame = ReturnType<ReturnType<typeof page>['frame']>['frame'];
  const across = (f: Frame): (number | undefined)[] => [f.actions!['move']!.x, f.players![2]!.actions!['move']!.x];
  const jump = (f: Frame): (string | undefined)[] => [f.actions!['jump']!.p, f.players![2]!.actions!['jump']!.p];

  it('the first leaves and somebody joins with their number: both walk by the gamepad they had', () => {
    const p = two();
    p.play([2]);
    p.pads[0]!.stick = 0;
    p.pads[1]!.stick = -1;
    expect(p.frame().frame.actions!['move']!.x).toBe(-1);
    p.pads[0]!.down.add(START);
    expect(p.frame().joins).toBe(1);
    // (The game lists who has been there longest first.)
    p.play([2, 1]);
    p.pads[0]!.down.clear();
    p.frame();
    p.pads[0]!.stick = 1;
    const { frame } = p.frame();
    expect([frame.actions!['move']!.x, frame.players![1]!.actions!['move']!.x]).toEqual([-1, 1]);
    expect(p.input.playerDevices()).toEqual([{ slot: 1, device: 'gamepad', gamepadId: 'Pad 0' }]);
    p.pads[1]!.down.add(DOWN);
    expect(p.frame().ui).toEqual(['down']);
    p.pads[0]!.down.add(DOWN);
    expect(p.frame().ui).toEqual(['1 down']);
  });

  it('one of them alone may have other input maps, and what they hold as theirs come back is no press', () => {
    const p = two();
    p.pads[1]!.stick = -1;
    expect(across(p.frame().frame)).toEqual([1, -1]);
    p.input.setActiveMaps(['ui'], 2);
    expect(across(p.frame().frame)).toEqual([1, 0]);
    p.pads[1]!.down.add(A);
    expect(jump(p.frame().frame)).toEqual(['none', 'none']);
    p.input.setActiveMaps(null, 2);
    expect(jump(p.frame().frame)).toEqual(['none', 'none']);
    p.pads[1]!.down.clear();
    p.frame();
    p.pads[1]!.down.add(A);
    expect(jump(p.frame().frame)).toEqual(['none', 'pressed']);
    // What all of them have is for whoever has no others.
    p.input.setActiveMaps(['gameplay'], 1);
    p.input.setActiveMaps(['ui']);
    expect(across(p.frame().frame)).toEqual([1, 0]);
  });

  it('a keyboard that one of them types on holds their gamepad alone, each their own', () => {
    const p = two();
    p.input.holdPad(true, 2);
    for (const pad of p.pads) pad.down.add(A);
    expect(jump(p.frame().frame)).toEqual(['pressed', 'none']);
    p.input.holdPad(true, 1);
    expect(across(p.frame().frame)[0]).toBe(0);
    // Closed with the button still down: it acts once it was let go.
    p.input.holdPad(false, 2);
    expect(jump(p.frame().frame)).toEqual(['none', 'none']);
    p.pads[1]!.down.clear();
    p.frame();
    p.pads[1]!.down.add(A);
    p.pads[1]!.stick = 1;
    const { frame } = p.frame();
    expect([jump(frame)[1], across(frame)]).toEqual(['pressed', [0, 1]]);
  });

  it('the keyboard drives the menus for whoever has it', () => {
    const p = page({ pads: 1, players: { slots: [1], room: 3, joinAction: 'jump' } });
    p.key('keydown', 'ArrowDown');
    expect(p.frame().ui).toEqual(['down']);
    p.key('keyup', 'ArrowDown');
    p.pads[0]!.stick = 1;
    p.frames(400);
    p.key('keydown', 'Space');
    expect(p.frame().joins).toBe(1);
    p.play([1, 2]);
    p.key('keydown', 'ArrowDown');
    p.pads[0]!.stick = 0;
    p.pads[0]!.down.add(A);
    expect(p.frame().ui).toEqual(['2 down', 'submit']);
  });

  it('a game of one player reads every gamepad as before', () => {
    const p = page({ players: null });
    p.pads[1]!.stick = 1;
    expect(p.frame().frame.actions!['move']!.x).toBe(1);
    p.pads[1]!.stick = 0;
    p.pads[1]!.down.add(START);
    const { frame, joins } = p.frame();
    expect(joins).toBe(0);
    expect(frame.players).toBeUndefined();
    p.pads[0]!.stick = -1;
    expect(p.frame().frame.actions!['move']!.x).toBe(-1);
  });
});
