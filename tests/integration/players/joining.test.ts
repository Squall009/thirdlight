/**
 * Players who come to a machine while the game runs, through the production
 * composition with a live input: a press that joins (the devices' own rule
 * says which) puts the next player in, the devices are told who plays here
 * and how many more may, every player reads their own device and labels, and
 * who the page lets go leaves. The same with the simulation on the page and
 * in its worker.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { LocalPlayers, PlayerDeviceInfo } from '@thirdlight/input';
import type { ActionFrame, InputStatusEntry, PlayerInput } from '@thirdlight/runtime';

import { MODES, type Harness } from '../m22-worker/harness';
import { DT, level, start, stepOf, stick, T, type Any } from './kit';

/** Notes who plays, what the second holds and what each reads as their own device. */
const LOOK = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    for (const p of ctx.players.joined) note(ctx, 'joined', [p.slot, p.local]);
    for (const p of ctx.players.left) note(ctx, 'left', p.slot);
    const read = (p) => [p.slot, p.input.device().family ?? p.input.device().kind, p.input.device().missing === true, p.input.glyphLabel('jump')];
    ctx.save.set('at', ctx.players.list.map((p) => spot(ctx, p.entityId)[0]));
    ctx.save.set('now', ctx.players.list.map(read));
  },
};
`;
const looker = { id: 'looker', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'look', values: {} } } };
const INPUT = { actions: [{ name: 'move', type: 'axis2d', map: 'gameplay', bindings: [] }, { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'Space' }, { kind: 'gamepadButton', button: 0 }] }] };
const DUALSENSE = 'DualSense Wireless Controller (Vendor: 054c)';

/** The devices of a machine: the first player on the keyboard, every further one walking to the right on a gamepad. */
function devices() {
  const d = { here: null as LocalPlayers | null, asks: 0, pads: [] as PlayerDeviceInfo[], entry: null as (() => InputStatusEntry | undefined) | null };
  return Object.assign(d, {
    input: {
      sample(stepIndex: number): ActionFrame {
        const more = (d.here?.slots ?? []).slice(1);
        const players: Record<string, PlayerInput> = Object.fromEntries(more.map((slot) => [slot, { actions: { move: stick(1), jump: { v: 0, p: 'none' } } }]));
        const input = d.entry?.();
        return { stepIndex, actions: { move: stick(0), jump: { v: 0, p: 'none' } }, ...(more.length > 0 ? { players } : {}), ...(input !== undefined ? { input } : {}) };
      },
      sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
      markConfirmConsumed: () => undefined,
      dispose: () => undefined,
      configure: () => undefined,
      activeDeviceInfo: () => ({ device: 'keyboard' as const, gamepadId: null }),
      setFrameInput: (f: (() => InputStatusEntry | undefined) | null) => void (d.entry = f),
      setPlayers: (p: LocalPlayers | null) => void (d.here = p),
      takeJoins: () => d.asks-- > 0 ? 1 : ((d.asks = 0), 0),
      playerDevices: () => d.pads,
    },
  });
}

let running: Harness | null = null;
afterEach(async () => {
  await running?.dispose();
  running = null;
});

describe.each(MODES)('a player comes to a running game (%s)', (mode) => {
  it('by a press, on a gamepad of their own with its labels, and goes again', async () => {
    const d = devices();
    const h = (running = await start(mode, { entities: level([looker]), players: { max: 3, local: 2, character: 'friend' }, scripts: { look: LOOK }, harness: { input: d.input, host: { inputConfig: INPUT } } }));
    let now = 10;
    const run = async (steps: number): Promise<void> => {
      for (const until = stepOf(h) + steps; stepOf(h) < until; ) await h.tick((now += DT));
    };
    const seats = (): Any[] => (h.rt as Any).players.view().map((p: Any) => [p.slot, p.local, p.entityId]);
    await run(30);
    expect(seats()).toEqual([[1, true, 'hero-1']]);
    expect(d.here).toEqual({ slots: [1], room: 1, joinAction: null });
    // Two presses at once: there is room for one more at this machine.
    d.asks = 2;
    await run(10);
    expect(seats()).toEqual([[1, true, 'hero-1'], [2, true, 'hero-2']]);
    expect(d.here).toEqual({ slots: [1, 2], room: 0, joinAction: null });
    const [x1, x2] = ((await h.storage()) as Any)['at'];
    d.pads.push({ slot: 2, device: 'gamepad', gamepadId: DUALSENSE });
    await run(60);
    const then = (await h.storage()) as Any;
    expect(then['now']).toEqual([[1, 'keyboardMouse', false, 'Space'], [2, 'playstation', false, 'Cross']]);
    // The second walks by their own stick, the first stands.
    expect(then['at'][0]).toBeCloseTo(x1, 2);
    expect(then['at'][1]).toBeGreaterThan(x2 + 0.6);
    // The unplugged gamepad's player waits, and is not somebody else.
    d.pads[0] = { slot: 2, device: null, gamepadId: DUALSENSE };
    await run(10);
    expect(((await h.storage()) as Any)['now'][1]).toEqual([2, 'playstation', true, 'Cross']);
    expect((h.rt as Any).players.queue({ op: 'leave', slot: 2 })).toBeNull();
    d.pads.length = 0;
    await run(10);
    expect(seats()).toEqual([[1, true, 'hero-1']]);
    expect(d.here).toEqual({ slots: [1], room: 1, joinAction: null });
    const notes = (await h.storage()) as Any;
    expect([notes['joined'], notes['left']]).toEqual([[[2, true]], [2]]);
  }, 60_000);

  it('with the number the first gave back: who stayed goes on as the first, with the main view', async () => {
    const d = devices();
    const level1 = level([looker]);
    const h = (running = await start(mode, { entities: level1, players: { max: 2, start: 2, screen: { mode: 'split' } }, scripts: { look: LOOK }, harness: { input: d.input, host: { inputConfig: INPUT } } }));
    let now = 10;
    const run = async (steps: number): Promise<void> => {
      for (const until = stepOf(h) + steps; stepOf(h) < until; ) await h.tick((now += DT));
    };
    const players = (h.rt as Any).players;
    const views = (): Any[] => players.views().map((v: Any) => [v.id, v.slot]);
    await run(20);
    expect([d.here!.slots, players.here(), views()]).toEqual([[1, 2], [1, 2], [['main', 1], ['player-2', 2]]]);
    expect(players.queue({ op: 'leave', slot: 1 })).toBeNull();
    await run(20);
    expect([d.here!.slots, views()]).toEqual([[2], [['main', 2]]]);
    const alone = players.here();
    d.asks = 1;
    await run(20);
    expect([d.here!.slots, players.here(), views()]).toEqual([[2, 1], [2, 1], [['main', 2], ['player-1', 1]]]);
    expect(players.view().map((p: Any) => [p.slot, p.entityId])).toEqual([[1, 'hero-1'], [2, 'hero-2']]);
    expect(alone).toEqual([2]);
    // Who sat down later walks by the gamepad they joined with, the first stands: their devices did not change hands.
    const [x1, x2] = ((await h.storage()) as Any)['at'];
    await run(60);
    const [y1, y2] = ((await h.storage()) as Any)['at'];
    expect(y1).toBeGreaterThan(x1 + 0.6);
    expect(y2).toBeCloseTo(x2, 2);
  }, 60_000);
});
