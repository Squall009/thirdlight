/**
 * A menu press belongs to what had the focus when it went down, through the production game host and its UI layer
 * (on a fake DOM): the host reads the menu edges every frame and drops them while no document has the focus. Over an
 * input exercise's virtual pad (the relay and the page's relayed edges, as the game page wires them): twenty Bs, each
 * after a stick walk, close a focused modal document twenty times, each in the same step after its press; and an A
 * held while a document opens and focuses a button does not click it, a later press does. The same hold with a
 * physical pad (a polled one) does not click either.
 */
import { describe, expect, it } from 'vitest';

import { RelayActionSource, RelayUiEdges } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import type { ActionFrame } from '@thirdlight/runtime';

import { resolveRelayFrames } from '../../../packages/editor/src/preview/relay-frames';
import { FakeNode, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
/** One step a host frame: the step an event lands in is exact. */
const FRAME = 1 / HZ;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

const CONFIG = {
  actions: [
    { name: 'talk', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0 }] },
    { name: 'move', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 0 }] },
    { name: 'submit', type: 'button', map: 'ui', bindings: [{ kind: 'gamepadButton', button: 0 }] },
    { name: 'cancel', type: 'button', map: 'ui', bindings: [{ kind: 'gamepadButton', button: 1 }] },
  ],
} as Any;

const DLG = { uiDocumentId: 'dlg', name: 'Dialogue', modal: true, focus: true, actionMap: 'ui', onCancel: { do: 'event', name: 'dlg-close' }, root: { type: 'stack', children: [{ id: 'b0', type: 'button', text: 'One', onClick: { do: 'event', name: 'pick' } }, { id: 'b1', type: 'button', text: 'Two', onClick: { do: 'event', name: 'pick' } }] } };

/**
 * After a walk (move back to rest) shows the dialogue and focuses its second button; with `holdOpen`, instead shows it
 * on the second step `talk` is held. Keeps the steps of the cancel presses, the closes and the clicks.
 */
const SCRIPT = (holdOpen: boolean): string => `
export default {
  instantiate() { return { walked: false, held: 0, open: false, presses: [], closes: [], picks: [] }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    for (const e of ctx.ui.events()) {
      if (e.name === 'dlg-close') { s.closes.push(ctx.stepIndex); ctx.ui.hide('dlg'); s.open = false; }
      if (e.name === 'pick') s.picks.push(ctx.stepIndex);
    }
    if (ctx.input.pressed('cancel')) s.presses.push(ctx.stepIndex);
    const show = () => { ctx.ui.show('dlg'); ctx.ui.focus('dlg', 'b1'); s.open = true; };
    if (${holdOpen}) {
      s.held = ctx.input.held('talk') ? s.held + 1 : 0;
      if (s.held === 2 && !s.open) show();
    } else {
      const moving = Math.abs(ctx.input.value('move')) > 0.5;
      if (moving) s.walked = true;
      else if (s.walked && !s.open) { s.walked = false; show(); }
    }
    ctx.save.set('log', { presses: s.presses, closes: s.closes, picks: s.picks });
  },
};
`;

function snapshot() {
  return {
    snapshotId: 'edges@r1',
    projectId: 'edges',
    revision: 1,
    scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
      { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
      { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
    ] },
    uiDocuments: [{ uiDocumentId: 'dlg', layer: 0, modal: true }],
  };
}

function fakeWindow() {
  const target = { addEventListener: () => undefined, removeEventListener: () => undefined };
  return { target, win: { ...target, document: target, isSecureContext: true } };
}

/** The production host over the relay, its UI edges handed over as the game page hands them. */
async function relayHarness(holdOpen: boolean) {
  const { target, win } = fakeWindow();
  const browser = attachBrowserInput(target as unknown as EventTarget, { window: win as unknown as Window, document: target as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: CONFIG });
  const relay = new RelayActionSource(browser);
  const edges = new RelayUiEdges();
  relay.setEffectSink((e) => {
    if (e.kind === 'ui') edges.push(e.edges);
    else if (e.kind === 'virtualPad') browser.useVirtualPad();
  });
  const input = {
    sample: (s: number) => relay.sample(s),
    record: (f: ActionFrame) => relay.record(f),
    sampleMenu: () => browser.sampleMenu(),
    markConfirmConsumed: () => browser.markConfirmConsumed(),
    dispose: () => browser.dispose(),
    sampleUi: (drop?: boolean) => edges.sample(browser.sampleUi(drop), drop === true),
    activeDevice: () => browser.activeDevice(),
    activeDeviceInfo: () => browser.activeDeviceInfo(),
  };
  const h = await startHarness('single', { snapshot: snapshot(), settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT(holdOpen))], storage: true, input, host: { container: new FakeNode(), ui: { documents: [DLG] } } });
  let now = 0;
  const tick = async (): Promise<void> => {
    now += FRAME;
    await h.tick(now);
  };
  for (let i = 0; i < 4; i += 1) await tick();
  const d = await h.access.diagnostics();
  const first = (d.ok ? d.diagnostics.stepIndex : 0) + 1;
  /** Play pad frames from the next step until the exercise is done. */
  const play = async (pads: { stepOffset: number; steps: number; gamepad: { buttons?: number[]; axes?: number[] } }[], total: number): Promise<void> => {
    let done = false;
    expect(relay.beginTest(resolveRelayFrames(pads, CONFIG, HZ), first, () => void (done = true))).toBe(true);
    for (let i = 0; i < total + 8 && !done; i += 1) await tick();
    for (let i = 0; i < 4; i += 1) await tick();
    expect(done).toBe(true);
  };
  return { h, first, play };
}

const log = async (h: Any): Promise<{ presses: number[]; closes: number[]; picks: number[] }> => (await h.storage())['log'];

describe('menu edges belong to the focus they went down in', () => {
  it('twenty Bs after stick walks close the focused dialogue twenty times, each in the step after its press', async () => {
    const { h, play } = await relayHarness(false);
    try {
      const CYCLE = 40;
      const pads: { stepOffset: number; steps: number; gamepad: { buttons?: number[]; axes?: number[] } }[] = [];
      for (let c = 0; c < 20; c += 1) {
        const at = c * CYCLE;
        // The walk: the stick swung left and right eight times (sixteen menu edges while nothing has the focus).
        for (let k = 0; k < 16; k += 1) pads.push({ stepOffset: at + k, steps: 1, gamepad: { axes: [k % 2 === 0 ? 0.9 : -0.9, 0] } });
        // The stick at rest (the dialogue opens), then B for one step.
        pads.push({ stepOffset: at + 24, steps: 1, gamepad: { buttons: [0, 1] } });
      }
      await play(pads, 20 * CYCLE);
      const { presses, closes } = await log(h);
      expect(presses.length).toBe(20);
      expect(closes.length).toBe(20);
      expect(closes.map((s, i) => s - presses[i]!)).toEqual(new Array(20).fill(1));
    } finally {
      await h.dispose();
    }
  }, 60_000);

  it('an A held while a dialogue opens and focuses a button does not click it; a later press clicks once (virtual pad)', async () => {
    const { h, first, play } = await relayHarness(true);
    try {
      await play([{ stepOffset: 0, steps: 10, gamepad: { buttons: [1] } }, { stepOffset: 20, steps: 2, gamepad: { buttons: [1] } }], 24);
      const { picks } = await log(h);
      expect(picks.length).toBe(1);
      expect(picks[0]! - first).toBeGreaterThanOrEqual(20);
    } finally {
      await h.dispose();
    }
  }, 60_000);

  it('the same hold on a physical pad does not click; a later press clicks once', async () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
    const pad = { id: 'Pad (STANDARD GAMEPAD)', index: 0, connected: true, mapping: 'standard', timestamp: 0, axes: [0, 0, 0, 0], buttons };
    const { target, win } = fakeWindow();
    const browser = attachBrowserInput(target as unknown as EventTarget, { window: win as unknown as Window, document: target as unknown as Document, navigator: {} as Navigator, getGamepads: () => [pad as unknown as Gamepad], inputConfig: CONFIG });
    const h = await startHarness('single', { snapshot: snapshot(), settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT(true))], storage: true, input: browser, host: { container: new FakeNode(), ui: { documents: [DLG] } } });
    try {
      let now = 0;
      const steps = async (n: number, a: boolean): Promise<void> => {
        buttons[0]!.pressed = a;
        buttons[0]!.value = a ? 1 : 0;
        for (let i = 0; i < n; i += 1) {
          now += FRAME;
          await h.tick(now);
        }
      };
      await steps(4, false);
      await steps(10, true);
      expect((await log(h)).picks).toEqual([]);
      await steps(10, false);
      await steps(2, true);
      await steps(4, false);
      expect((await log(h)).picks.length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
