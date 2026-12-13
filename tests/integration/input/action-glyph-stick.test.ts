/**
 * `{action:…}` in a UI text names a pad axis's stick, through the production game host: a document's text
 * `{action:look_x} Camera` reads "Right stick" once a (virtual) pad is the device used last, while the player's
 * bindings (the controls screen, `ctx.input.glyph`) keep the axis, "Right stick X".
 */
import { describe, expect, it } from 'vitest';

import { bindingGlyph } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';

import { FakeNode, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 60;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const CONFIG = { actions: [{ name: 'look_x', type: 'axis1d', map: 'gameplay', bindings: [{ kind: 'pointerAxis', axis: 'x' }, { kind: 'gamepadAxis', axis: 2 }] }] } as Any;
const HINT = { uiDocumentId: 'hint', name: 'Hint', root: { type: 'panel', children: [{ id: 'cam', type: 'text', text: '{action:look_x} Camera' }] } };
const SCRIPT = `export default { instantiate() { return {}; }, step(s, ctx) { if (ctx.phase === 'intent' && ctx.stepIndex === 1) ctx.ui.show('hint'); } };`;

function glyphSpans(n: Any): Any[] {
  return [...(n.attrs?.['data-glyph'] !== undefined ? [n] : []), ...(n.children ?? []).flatMap(glyphSpans)];
}

describe('{action:…} for a pad axis', () => {
  it('names the stick in a UI text; the bindings keep the axis', async () => {
    const target = { addEventListener: () => undefined, removeEventListener: () => undefined };
    const win = { ...target, document: target, isSecureContext: true };
    const browser = attachBrowserInput(target as unknown as EventTarget, { window: win as unknown as Window, document: target as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: CONFIG });
    const container = new FakeNode();
    const snapshot = {
      snapshotId: 'glyph@r1',
      projectId: 'glyph',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
        { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
        { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
      ] },
      uiDocuments: [{ uiDocumentId: 'hint', layer: 0, modal: false }],
    };
    const h = await startHarness('single', { snapshot, settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT)], input: browser, host: { container, inputConfig: CONFIG, ui: { documents: [HINT] } } });
    try {
      let now = 0;
      const tick = async (n: number): Promise<void> => {
        for (let i = 0; i < n; i += 1) {
          now += 1 / HZ;
          await h.tick(now);
        }
      };
      await tick(4);
      expect(glyphSpans(container).map((s) => s.attrs['data-glyph'])).toEqual(['Mouse X']);
      browser.useVirtualPad();
      await tick(2);
      // The text was drawn again (the fake node keeps the old span: the newest is last).
      const span = glyphSpans(container).at(-1);
      expect([span.attrs['data-glyph'], span.attrs['aria-label']]).toEqual(['Right stick', 'Right stick']);
      // The bindings (the controls screen, ctx.input.glyph) keep the axis.
      const o = h.host.observe() as Any;
      expect(o.observation.inputBindings.glyphs['look_x'].label).toBe('Right stick X');
      expect(bindingGlyph({ kind: 'gamepadAxis', axis: 2 }, 'generic').label).toBe('Right stick X');
      expect(bindingGlyph({ kind: 'gamepadStick', x: 2, y: 3 }, 'generic').label).toBe('Right stick');
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
