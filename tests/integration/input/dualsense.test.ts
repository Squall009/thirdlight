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

let game: Harness | null = null;
afterEach(async () => {
  await game?.dispose();
  game = null;
});

/** The game runs, with a DualSense its browser lets it use. */
async function play(mode: Mode) {
  const pad = new SoftDualSense();
  const browser = machine('windows', [pad], { allowed: [pad] });
  const clock = { now: 0 };
  const page = gamepadPage({ list: browser.list, clock, config: CONFIG as never, navigator: browser.navigator });
  const h = await startHarness(mode, { snapshot: SNAPSHOT, settings: { fixed_step_hz: HZ }, physics: null, input: page.input, behaviors: [behaviorModule('logic', SCRIPT)], storage: true, host: { inputConfig: CONFIG } });
  game = h;
  const frames = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      clock.now += 1000 / HZ;
      pad.report();
      await h.tick(clock.now / 1000);
    }
  };
  await frames(10);
  return { pad, page, h, frames };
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
});
