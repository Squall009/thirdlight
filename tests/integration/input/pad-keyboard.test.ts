/**
 * A password typed on the pad keyboard with pad frames only, through the production game host: the frames are an
 * input exercise's virtual pad (resolved as the page resolves them), played by the relay over the real browser input
 * owner, its UI edges handed to the host's UI layer (drawn on a fake DOM) as the game page hands them. The pad's A on
 * the focused password field opens the keyboard; the stick and the D-pad move, A types, X shifts, Start is done. The
 * script gets the password once, in its submit step. Then the recording (written as text), the game observation, the
 * diagnostics and a save are searched for the password, and the recording for the pad's typing: while the keyboard is
 * open no frame carries the pad's actions or presses, nor after it closes until the pad is let go; before and after,
 * the pad's A is the game's jump.
 */
import { describe, expect, it } from 'vitest';

import { RelayActionSource, type RelayUiEdgeName } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import { recordingText, type ActionFrame } from '@thirdlight/runtime';

import { resolveRelayFrames } from '../../../packages/editor/src/preview/relay-frames';
import { FakeNode, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** What the pad types: q, down by the stick to a, up twice by the D-pad to 1, shift, then ! . */
const SECRET = 'qa1!';
const SUM = [...SECRET].reduce((s, c) => s + c.charCodeAt(0), 0);

/** The game's actions on the pad's buttons and stick: any of them leaking into a frame shows. */
const CONFIG = {
  actions: [
    { name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 0 }] },
    { name: 'back', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 1 }] },
    { name: 'act', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 2 }, { kind: 'gamepadButton', button: 3 }, { kind: 'gamepadButton', button: 9 }] },
    { name: 'look', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 12 }, { kind: 'gamepadButton', button: 13 }] },
    { name: 'move', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'gamepadAxis', axis: 1 }] },
  ],
} as Any;

/** Shows the login (hidden once submitted), keeps the submitted password's length and character sum only, and saves them. */
const SCRIPT = `
export default {
  instantiate() { return { len: 0, sum: 0, submits: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) ctx.ui.show('login');
    for (const e of ctx.ui.events()) {
      if (e.kind !== 'submit' || e.secret !== true || typeof e.value !== 'string') continue;
      s.submits += 1;
      ctx.ui.hide('login');
      s.len = e.value.length;
      s.sum = 0;
      for (let i = 0; i < e.value.length; i += 1) s.sum += e.value.charCodeAt(i);
    }
    ctx.save.set('login', { len: s.len, sum: s.sum, submits: s.submits });
  },
};
`;

const LOGIN = { uiDocumentId: 'login', name: 'Login', modal: true, root: { type: 'stack', children: [{ id: 'pass', type: 'input', password: true, maxLength: 16, onSubmit: { do: 'event', name: 'login' } }] } };

/** The pad: each press held 2 steps, then 6 at rest (an edge a host frame). */
const PRESSES: { buttons?: number[]; axes?: number[] }[] = [
  { buttons: [1] }, // A: opens the keyboard on the field (q focused)
  { buttons: [1] }, // q
  { axes: [0, 0.9] }, // stick down: a
  { buttons: [1] }, // a
  { buttons: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] }, // D-pad up: q
  { buttons: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1] }, // D-pad up: 1
  { buttons: [1] }, // 1
  { buttons: [0, 0, 1] }, // X: shift
  { buttons: [1] }, // !
  { buttons: [0, 0, 0, 0, 0, 0, 0, 0, 0, 1] }, // Start: done
  { buttons: [1] }, // A after the keyboard: the game's jump again
];
const EVERY = 8;
const DONE_AT = 9 * EVERY;

function find(n: Any, id: string): Any {
  if (n.attrs?.['data-widget'] === id) return n;
  for (const c of n.children ?? []) {
    const hit = find(c, id);
    if (hit !== null) return hit;
  }
  return null;
}

describe('the pad keyboard: a password typed with pad frames only', () => {
  it('reaches the script once; no recording, observation, diagnostics or save holds it or the pad typing', async () => {
    const target = { addEventListener: () => undefined, removeEventListener: () => undefined };
    const win = { ...target, document: target, isSecureContext: true };
    const browser = attachBrowserInput(target as unknown as EventTarget, { window: win as unknown as Window, document: target as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: CONFIG });
    const relay = new RelayActionSource(browser);
    const edges: RelayUiEdgeName[] = [];
    relay.setEffectSink((e) => {
      if (e.kind === 'ui') edges.push(...e.edges);
      else if (e.kind === 'virtualPad') browser.useVirtualPad();
    });
    const NO = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
    const holds: boolean[] = [];
    // The game page's input over the relay (relayedInput): one relayed edge a frame, the hold to both.
    const input = {
      sample: (s: number) => relay.sample(s),
      record: (f: ActionFrame) => relay.record(f),
      sampleMenu: () => browser.sampleMenu(),
      markConfirmConsumed: () => browser.markConfirmConsumed(),
      dispose: () => browser.dispose(),
      sampleUi: () => {
        const physical = browser.sampleUi();
        const edge = edges.shift();
        return edge === undefined ? physical : { ...NO, [edge]: true };
      },
      holdPad: (on: boolean) => {
        holds.push(on);
        browser.holdPad(on);
        relay.holdPad(on);
      },
      activeDevice: () => browser.activeDevice(),
      activeDeviceInfo: () => browser.activeDeviceInfo(),
    };
    const container = new FakeNode();
    const snapshot = {
      snapshotId: 'osk@r1',
      projectId: 'osk',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
        { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
        { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
      ] },
      uiDocuments: [{ uiDocumentId: 'login', layer: 0, modal: true }],
    };
    const h = await startHarness('single', { snapshot, settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT)], storage: true, input, host: { container, ui: { documents: [LOGIN] } } });
    try {
      let now = 0;
      const tick = async (): Promise<void> => {
        now += FRAME;
        await h.tick(now);
      };
      for (let i = 0; i < 4; i += 1) await tick();
      expect(h.host.observe().ok && (h.host.observe() as Any).observation.ui.focus).toEqual({ doc: 'login', widget: 'pass' });
      // The tool's recording, then the exercise from the next step.
      expect(relay.recorder.command('start', false).ok).toBe(true);
      const d = await h.access.diagnostics();
      const first = (d.ok ? d.diagnostics.stepIndex : 0) + 1;
      const frames = resolveRelayFrames(PRESSES.map((p, i) => ({ stepOffset: i * EVERY, steps: 2, gamepad: p })), CONFIG, HZ);
      let done = false;
      expect(relay.beginTest(frames, first, () => void (done = true))).toBe(true);
      let open: Any = null;
      for (let i = 0; i < 40 && !done; i += 1) {
        await tick();
        const o = h.host.observe() as Any;
        if (o.observation.ui.keyboard !== undefined) open = o.observation.ui;
        // The field holds the text, masked; the observation never does.
        expect(JSON.stringify(o).includes(SECRET)).toBe(false);
      }
      for (let i = 0; i < 4; i += 1) await tick();
      expect(done).toBe(true);
      expect(open?.keyboard).toEqual({ doc: 'login', widget: 'pass' });
      expect(holds).toEqual([true, false]);
      expect(find(container, 'pass').value).toBe('');
      const rec = relay.recorder.command('stop', false);
      const recorded = (rec.ok ? rec.recording?.frames : undefined) ?? [];

      // The script got it once, in its submit step.
      const save = await h.storage();
      expect(save['login']).toEqual({ len: SECRET.length, sum: SUM, submits: 1 });
      const text = recordingText(recorded);
      const observed = h.host.observe();
      const diagnostics = await h.access.diagnostics();
      for (const [what, value] of [['recording', text], ['observation', JSON.stringify(observed)], ['diagnostics', JSON.stringify(diagnostics)], ['save', JSON.stringify(save)]] as const) expect(value.includes(SECRET), what).toBe(false);
      // The submit rode in a frame by its length only.
      const submits = recorded.flatMap((f) => (f.ui ?? []).filter((e) => e.kind === 'submit'));
      expect(submits).toEqual([{ kind: 'submit', doc: 'login', widget: 'pass', name: 'login', secret: SECRET.length }]);

      // The pad's typing is in no frame: from the first typing press to after Start was let go, no action and no press.
      const at = (f: ActionFrame): number => f.stepIndex - first;
      const engaged = (f: ActionFrame): boolean => f.press !== undefined || Object.values(f.actions ?? {}).some((a) => a.v !== 0 || a.p !== 'none');
      const typing = recorded.filter((f) => at(f) >= EVERY && at(f) < DONE_AT + EVERY);
      expect(typing.length).toBe(DONE_AT);
      expect(typing.filter(engaged).length).toBe(0);
      // Before and after, the pad's A is the game's jump (the same frames carry the pad's actions).
      const jumps = recorded.filter((f) => f.actions?.['jump']?.p === 'pressed').map(at);
      expect(jumps).toEqual([0, DONE_AT + EVERY]);
      const presses = recorded.filter((f) => f.press !== undefined).map((f) => f.press!.code);
      expect(presses).toEqual(['button0', 'button0']);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
