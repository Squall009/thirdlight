/**
 * A game played with a DualSense, the whole way: a browser on Windows (which
 * gives it no motors and tells nothing of its touchpad), the page's direct
 * connection to it, the game host with the player's settings, and the game's
 * scripts, which run on the page or in the worker. The gamepad is one in
 * software: the test holds it, and feels what a hand on it would.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { BUTTON, machine, SoftDualSense } from '../../../packages/input/src/dualsense-fixture';
import { gamepadPage } from '../../../packages/input/src/gamepad-page-fixture';
import { behaviorModule, MODES, startHarness, type Harness, type Mode } from '../m22-worker/harness';

const HZ = 60;
const CONFIG = {
  actions: [
    { name: 'fire', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: BUTTON.cross }] },
    { name: 'gas', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: BUTTON.R2 }] },
    { name: 'dash', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadSwipe', direction: 'right' }] },
  ],
};
const SCRIPT = `export default {
  instantiate() { return {}; },
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const { input, save } = ctx;
    if (input.pressed('fire')) {
      input.rumble(1, 0.5, 9);
      input.setTriggerResistance('right', 0.3, 1);
    }
    if (input.pressed('dash')) save.set('dashes', (save.get('dashes') ?? 0) + 1);
    save.set('gas', input.value('gas'));
    save.set('fingers', input.touches().map((f) => [f.x, f.y]));
    save.set('triggers', input.device().triggers === true);
  },
};`;
const SNAPSHOT = {
  snapshotId: 'pad@r1',
  projectId: 'pad',
  revision: 1,
  scene: {
    schemaVersion: 4,
    sceneId: 'scene-main',
    revision: 1,
    entities: [
      { id: 'cam-main', components: { transform: { position: [0, 0, 10], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
      { id: 'logic-0001', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, behavior: { behaviorId: 'logic', values: {} } } },
    ],
  },
  // The player chose to feel half of every rumble.
  saveSchema: { version: 1, slots: 1, sections: ['storage'], settings: [{ key: 'shake', type: 'number', default: 0.5, engine: 'rumble' }] },
};
/** Two play at the machine, each with their own gamepad; when somebody leaves, who is the first one now feels it in their left hand. */
const FOR_TWO = { ...SNAPSHOT, players: { max: 3, local: 2, start: 2 } };
const SCRIPT_FOR_TWO = `export default {
  instantiate() { return {}; },
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    for (const { input } of ctx.players.list) if (input.pressed('fire')) {
      input.rumble(1, 0.5, 9);
      input.setTriggerResistance('right', 0.3, 1);
    }
    if (ctx.players.left.length > 0) ctx.players.local[0].input.setTriggerResistance('left', 0.3, 1);
  },
};`;

let game: Harness | null = null;
afterEach(async () => {
  await game?.dispose();
  game = null;
});

/** The game runs, with DualSenses its browser lets it use. */
async function start(mode: Mode, snapshot: object, script: string, pads: SoftDualSense[]) {
  const browser = machine('windows', pads, { allowed: pads });
  const clock = { now: 0 };
  const page = gamepadPage({ list: browser.list, clock, config: CONFIG as never, navigator: browser.navigator });
  const h = await startHarness(mode, { snapshot, settings: { fixed_step_hz: HZ }, physics: null, input: page.input, behaviors: [behaviorModule('logic', script)], storage: true, host: { inputConfig: CONFIG } });
  game = h;
  const frames = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      clock.now += 1000 / HZ;
      for (const pad of pads) pad.report();
      await h.tick(clock.now / 1000);
    }
  };
  await frames(10);
  return { page, h, frames };
}

async function play(mode: Mode) {
  const pad = new SoftDualSense();
  return { pad, ...(await start(mode, SNAPSHOT, SCRIPT, [pad])) };
}

const halved = [expect.closeTo(0.5, 1), expect.closeTo(0.25, 1)];

describe.each(MODES)('a DualSense in a game (%s)', (mode) => {
  it('shakes as strongly as the player wants and pushes back with its trigger, but not while the game is paused', async () => {
    const { pad, page, h, frames } = await play(mode);
    pad.held.buttons.add(BUTTON.cross);
    await frames(8);
    expect(pad.rumble).toEqual(halved);
    expect([pad.finger('right', 0.1).push, pad.finger('right', 0.6).push, pad.finger('left', 0.6).push]).toEqual([0, 1, 0]);

    h.rt.setPaused(true);
    await frames(4);
    expect([pad.rumble, pad.finger('right', 0.6).push]).toEqual([[0, 0], 0]);
    h.rt.setPaused(false);
    await frames(4);
    expect([pad.rumble, pad.finger('right', 0.6).push]).toEqual([halved, 1]);

    page.input.dispose();
    expect([pad.rumble, pad.finger('right', 0.6).push]).toEqual([[0, 0], 0]);
  }, 60_000);

  it('tells how far its trigger is pulled, where the fingers on its touchpad are and which way they swipe', async () => {
    const { pad, h, frames } = await play(mode);
    pad.held.buttons.add(BUTTON.cross);
    await frames(6);
    pad.held.R2 = 0.5;
    pad.held.fingers.push({ id: 1, x: 0.2, y: 0.5 });
    await frames(3);
    for (const x of [0.4, 0.6, 0.8]) {
      pad.held.fingers[0]!.x = x;
      await frames(1);
    }
    await frames(3);
    const { gas, dashes, fingers, triggers } = await h.storage();
    expect([gas, dashes, fingers, triggers]).toEqual([expect.closeTo(0.5, 1), 1, [[expect.closeTo(0.8, 2), expect.closeTo(0.5, 2)]], true]);
  }, 60_000);

  it('of two, one leaves and another gets their number at once: that one begins at rest, the other goes on', async () => {
    const pads = [new SoftDualSense(), new SoftDualSense()];
    const [one, two] = pads as [SoftDualSense, SoftDualSense];
    const { h, frames } = await start(mode, FOR_TWO, SCRIPT_FOR_TWO, pads);
    const fire = async (pad: SoftDualSense): Promise<void> => {
      pad.held.buttons.add(BUTTON.cross);
      // (Of two alike, which is which shows by what is pressed for a moment.)
      await frames(10);
      pad.held.buttons.clear();
      await frames(4);
    };
    const felt = (pad: SoftDualSense): unknown[] => [pad.rumble, pad.finger('right', 0.6).push, pad.finger('left', 0.6).push];
    await fire(one);
    // (The first press on a gamepad says whose it is.)
    await fire(two);
    expect([felt(one), felt(two)]).toEqual([[halved, 1, 0], [[0, 0], 0, 0]]);
    await fire(two);
    expect([felt(one), felt(two)]).toEqual([[halved, 1, 0], [halved, 1, 0]]);

    const { players } = h.rt;
    expect([players!.queue({ op: 'leave', slot: 1 }), players!.queue({ op: 'join', slot: 1, id: 'new', name: '', local: true })]).toEqual([null, null]);
    await frames(6);
    expect([felt(one), felt(two)]).toEqual([[[0, 0], 0, 0], [halved, 1, 1]]);
    // They take up the gamepad that was put down.
    await fire(one);
    expect([felt(one), felt(two)]).toEqual([[[0, 0], 0, 0], [halved, 1, 1]]);
    await fire(one);
    expect([felt(one), felt(two)]).toEqual([[halved, 1, 0], [halved, 1, 1]]);
  }, 60_000);
});
