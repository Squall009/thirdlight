/**
 * Clipped and scrolled UI boxes through the production game host, its UI layer on a page model with column layout
 * (`ui-layout-page.ts`), an input exercise's relay and the runtime.
 *
 * A log: a 300×100 clipped list of 30 px lines that sticks to its end shows its last lines; the observation lists
 * only what the box shows, cut to it; a bound scroll moves it back from the end, and lines arriving at the end keep
 * the newest in view. A menu: a clipped list of ten buttons under a heading; a press where a scrolled-out button lies
 * clicks nothing (the hit list is cut to the box), a press on a shown one clicks it; focus moved down by the relay's UI
 * edges scrolls the list just enough to show the focused button, and the position holds until the script moves the
 * bound value.
 */
import { describe, expect, it } from 'vitest';

import { RelayActionSource, RelayUiEdges, hitUiTargets, type RelayEffect } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import type { ActionFrame } from '@thirdlight/runtime';

import { behaviorModule, startHarness } from '../m22-worker/harness';
import { LayoutPage, VIEW, widgetEl, type LayoutEl } from './ui-layout-page';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const SCENE = (id: string, doc: string, modal: boolean) => ({
  snapshotId: `${id}@r1`,
  projectId: id,
  revision: 1,
  scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
  ] },
  uiDocuments: [{ uiDocumentId: doc, layer: 0, modal }],
});

/** A page with the relay wired as the game page wires it (hit test on the host's targets; clicks and edges at the next host frame). */
async function start(doc: Any, script: string, modal: boolean) {
  const page = new LayoutPage();
  const canvas = page.createElement('canvas');
  const container = page.createElement('div');
  const win = { addEventListener: () => undefined, removeEventListener: () => undefined, document: page, isSecureContext: true };
  const browser = attachBrowserInput(canvas as unknown as EventTarget, { window: win as unknown as Window, document: page as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: { actions: [] } as Any });
  const relay = new RelayActionSource(browser);
  const edges = new RelayUiEdges();
  const hostRef: { current: Any } = { current: null };
  const acts: RelayEffect[] = [];
  relay.setUiHit((x, y) => hitUiTargets(hostRef.current?.uiHitTargets?.() ?? [], x, y)?.key ?? null);
  relay.setEffectSink((e: RelayEffect) => {
    if (e.kind === 'ui') edges.push(e.edges);
    else acts.push(e);
  });
  const input = {
    sample: (s: number) => relay.sample(s),
    record: (f: ActionFrame) => relay.record(f),
    sampleMenu: () => {
      for (const e of acts.splice(0)) if (e.kind === 'click') hostRef.current?.clickUi?.(e.key);
      return browser.sampleMenu();
    },
    markConfirmConsumed: () => browser.markConfirmConsumed(),
    dispose: () => browser.dispose(),
    sampleUi: (drop?: boolean) => edges.sample(browser.sampleUi(drop), drop === true),
    activeDevice: () => browser.activeDevice(),
    activeDeviceInfo: () => browser.activeDeviceInfo(),
  };
  const h = await startHarness('single', { snapshot: SCENE(doc.uiDocumentId, doc.uiDocumentId, modal), settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', script)], storage: true, input, host: { container, document: page, ui: { documents: [doc] } } });
  hostRef.current = h.host;
  let now = 0;
  const tick = async (n = 1): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      now += FRAME;
      await h.tick(now);
    }
  };
  /** Run relay frames to their end. */
  const exercise = async (frames: Any[]): Promise<void> => {
    const d = await h.access.diagnostics();
    let done = false;
    expect(relay.beginTest(frames, (d.ok ? d.diagnostics.stepIndex : 0) + 1, () => void (done = true))).toBe(true);
    for (let i = 0; i < 60 && !done; i += 1) await tick();
    expect(done).toBe(true);
    await tick(2);
  };
  return { h, container, tick, exercise };
}

/** A left press and release at (x, y) view px, then a rest. */
const click = (at: number, x: number, y: number) => [
  { stepOffset: at, pointer: { x: x / VIEW.width, y: y / VIEW.height, buttons: 1 } },
  { stepOffset: at + 2, pointer: { x: x / VIEW.width, y: y / VIEW.height, buttons: 0 } },
];
/** The observed rect of a widget's item in view px ([top, height]; null: not listed). */
const seen = (h: Any, widget: string, index: number): [number, number] | null => {
  const e = (h.host.uiElements(256) as Any[]).find((x) => x.widget === widget && x.index === index);
  return e === undefined ? null : [Math.round(e.rect[1] * VIEW.height), Math.round(e.rect[3] * VIEW.height)];
};

describe('a clipped, scrolling UI box', () => {
  it('a log sticks to its end, is observed cut to its box, scrolls back by its bound value and keeps new lines in view', async () => {
    const LOG = {
      uiDocumentId: 'log',
      name: 'Log',
      root: { id: 'lines', type: 'list', size: [300, 100], clip: true, stickToEnd: true, scroll: { bind: 'log.back' }, items: { bind: 'log.lines' }, template: { id: 'line', type: 'text', size: [300, 30], text: '{$item}' } },
    };
    const SCRIPT = `
export default {
  instantiate() { return {}; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    const lines = (n) => Array.from({ length: n }, (_, i) => 'line ' + i);
    if (ctx.stepIndex === 2) { ctx.ui.set('log', { lines: lines(10), back: 0 }); ctx.ui.show('log'); }
    if (ctx.stepIndex === 40) ctx.ui.set('log.back', 60);
    if (ctx.stepIndex === 80) ctx.ui.set('log', { lines: lines(12), back: 0 });
  },
};
`;
    const t = await start(LOG, SCRIPT, false);
    try {
      await t.tick(4);
      const list = widgetEl(t.container, 'lines') as LayoutEl;
      expect(list.attrs['class']?.split(' ')).toContain('tl-ui-clip');
      // Ten lines of 30 px in 100 px: the end shows (scrolled by 200), the lines above the box are not listed.
      expect(list.scrollTop).toBe(200);
      expect([5, 6, 7, 8, 9].map((i) => seen(t.h, 'line', i))).toEqual([null, [0, 10], [10, 30], [40, 30], [70, 30]]);
      // Back 60 px from the end.
      await t.tick(10);
      expect(list.scrollTop).toBe(140);
      expect(seen(t.h, 'line', 4)).toEqual([0, 10]);
      expect(seen(t.h, 'line', 9)).toBeNull();
      // Two more lines at the end, the value back to 0: the newest shows.
      await t.tick(10);
      expect(list.scrollTop).toBe(260);
      expect(seen(t.h, 'line', 11)).toEqual([70, 30]);
    } finally {
      await t.h.dispose();
    }
  }, 60_000);

  it('a menu: a press on a scrolled-out button clicks nothing, focus moved by edges scrolls it into view and holds until the bound value moves', async () => {
    const MENU = {
      uiDocumentId: 'menu',
      name: 'Menu',
      modal: true,
      initialFocus: 'older',
      root: {
        type: 'stack',
        size: [300, 140],
        children: [
          { id: 'older', type: 'button', size: [300, 40], text: 'Older', onClick: { do: 'event', name: 'older' } },
          { id: 'opts', type: 'list', size: [300, 100], clip: true, scroll: { bind: 'menu.back' }, items: { bind: 'menu.opts' }, template: { id: 'opt', type: 'button', size: [300, 30], text: '{$item}', onClick: { do: 'event', name: 'pick' } } },
        ],
      },
    };
    const SCRIPT = `
export default {
  instantiate() { return { picks: [], back: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) { ctx.ui.set('menu', { opts: [0,1,2,3,4,5,6,7,8,9], back: 0 }); ctx.ui.show('menu'); }
    for (const e of ctx.ui.events()) {
      if (e.kind !== 'click') continue;
      s.picks.push(e.name + (e.index === undefined ? '' : ':' + e.index));
      if (e.name === 'older') { s.back += 30; ctx.ui.set('menu.back', s.back); }
    }
    ctx.save.set('menu', { picks: s.picks });
  },
};
`;
    const t = await start(MENU, SCRIPT, true);
    try {
      await t.tick(4);
      const list = widgetEl(t.container, 'opts') as LayoutEl;
      const picks = async (): Promise<string[]> => (((await t.h.storage())['menu'] as { picks?: string[] } | undefined)?.picks ?? []);
      // The box is y 40–140: button 5 lies at 190–220, outside it; button 1 at 70–100.
      expect(list.scrollTop).toBe(0);
      expect(seen(t.h, 'opt', 5)).toBeNull();
      await t.exercise([...click(0, 150, 205), ...click(8, 150, 85)]);
      expect(await picks()).toEqual(['pick:1']);
      // The click left the focus on button 1; five downs: button 6 (220–250) is focused and scrolled just into view (its bottom at the box's).
      await t.exercise(Array.from({ length: 5 }, (_, i) => ({ stepOffset: i * 4, ui: ['down'] })));
      expect((t.h.host.observe() as Any).observation.ui.focus).toEqual({ doc: 'menu', widget: 'opt', index: 6 });
      expect(list.scrollTop).toBe(110);
      expect(seen(t.h, 'opt', 6)).toEqual([110, 30]);
      // The nudge holds while the bound value stays; a press on button 6 where it shows now clicks it.
      await t.tick(6);
      expect(list.scrollTop).toBe(110);
      await t.exercise(click(0, 150, 125));
      expect(await picks()).toEqual(['pick:1', 'pick:6']);
      // The heading's click moves the bound value: the list goes where it says.
      await t.exercise(click(0, 150, 20));
      await t.tick(2);
      expect(await picks()).toEqual(['pick:1', 'pick:6', 'older']);
      expect(list.scrollTop).toBe(30);
      expect(seen(t.h, 'opt', 0)).toBeNull();
      expect(seen(t.h, 'opt', 4)).toEqual([130, 10]);
    } finally {
      await t.h.dispose();
    }
  }, 60_000);
});
