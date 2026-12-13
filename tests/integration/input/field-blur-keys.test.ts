/**
 * A UI text field gives the keyboard back to the game when it lets the focus go, through the production game host,
 * its UI layer and the browser input owner on a small page model (focus moves as a browser moves it: `focus`/`blur`
 * and `focusin`/`focusout` with their `relatedTarget`, keys go to the focused element only, a removed element's focus
 * falls to the body without a blur). The player types in a field, then the field lets go (Enter, a script moving the
 * UI focus to a button, the script hiding the document): a key bound to a gameplay action is pressed in the next step,
 * with no click on the game.
 */
import { describe, expect, it } from 'vitest';

import { attachBrowserInput } from '@thirdlight/input';

import { behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / HZ;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

type Handler = (e: Any) => void;
class Page {
  activeElement: PageEl | null = null;
  readonly body: PageEl = new PageEl(this, 'body');
  createElement(tag: string): PageEl {
    return new PageEl(this, tag);
  }
  /** A key goes to the focused element only (the game listens on its canvas). */
  key(code: string, key = code): void {
    const at = this.activeElement ?? this.body;
    at.dispatch('keydown', { code, key, repeat: false });
    at.dispatch('keyup', { code, key });
  }
}
class PageEl {
  textContent = '';
  value = '';
  tabIndex = -1;
  children: PageEl[] = [];
  parent: PageEl | null = null;
  attrs: Record<string, string> = {};
  style: Record<string, unknown> = {};
  private readonly listeners = new Map<string, Handler[]>();
  readonly tagName: string;
  constructor(
    private readonly page: Page,
    tag: string,
  ) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(c: PageEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: PageEl, ref: PageEl | null): void {
    this.appendChild(c);
    if (ref !== null) {
      this.children.pop();
      this.children.splice(Math.max(0, this.children.indexOf(ref)), 0, c);
    }
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
    // A removed element's focus falls to the body, with no blur.
    for (let n = this.page.activeElement; n !== null; n = n.parent) if (n === this) this.page.activeElement = this.page.body;
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string): void {
    delete this.attrs[k];
  }
  addEventListener(t: string, h: Handler): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]);
  }
  removeEventListener(t: string, h: Handler): void {
    this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h));
  }
  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const h of [...(this.listeners.get(type) ?? [])]) h({ type, target: this, preventDefault() {}, ...extra });
  }
  focus(): void {
    const prev = this.page.activeElement;
    if (prev === this) return;
    this.page.activeElement = this;
    if (prev !== null && prev !== this.page.body) {
      prev.dispatch('blur', { relatedTarget: this });
      prev.dispatch('focusout', { relatedTarget: this });
    }
    this.dispatch('focus', { relatedTarget: prev });
    this.dispatch('focusin', { relatedTarget: prev });
  }
  blur(): void {
    if (this.page.activeElement !== this) return;
    this.page.activeElement = this.page.body;
    this.dispatch('blur', { relatedTarget: null });
    this.dispatch('focusout', { relatedTarget: null });
  }
  all(): PageEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

const CONFIG = { actions: [{ name: 'jump', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyJ' }] }] } as Any;
const LOGIN = { uiDocumentId: 'login', name: 'Login', focus: true, root: { type: 'stack', children: [{ id: 'user', type: 'input', onSubmit: { do: 'event', name: 'user' } }, { id: 'go', type: 'button', text: 'Go', onClick: { do: 'event', name: 'go' } }] } };

/** Shows the login at step 2; `then` at step 20: moves the UI focus to the button, or hides the login. Keeps the steps `jump` was pressed in and the last step run. */
const SCRIPT = (then: 'none' | 'move' | 'hide'): string => `
export default {
  instantiate() { return { jumps: [], last: -1 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) ctx.ui.show('login');
    if (ctx.stepIndex === 20 && '${then}' === 'move') ctx.ui.focus('login', 'go');
    if (ctx.stepIndex === 20 && '${then}' === 'hide') ctx.ui.hide('login');
    if (ctx.input.pressed('jump')) s.jumps.push(ctx.stepIndex);
    s.last = ctx.stepIndex;
    ctx.save.set('log', { jumps: s.jumps, last: s.last });
  },
};
`;

async function run(then: 'none' | 'move' | 'hide', focusGame: boolean): Promise<{ jumps: number[]; keyStep: number }> {
  const page = new Page();
  const canvas = page.createElement('canvas');
  const container = page.createElement('div');
  const win = { addEventListener: () => undefined, removeEventListener: () => undefined, document: page, isSecureContext: true };
  const browser = attachBrowserInput(canvas as unknown as EventTarget, { window: win as unknown as Window, document: page as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: CONFIG });
  const snapshot = {
    snapshotId: 'field@r1',
    projectId: 'field',
    revision: 1,
    scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
      { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
      { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
    ] },
    uiDocuments: [{ uiDocumentId: 'login', layer: 0, modal: false }],
  };
  const host = { container, document: page, ui: { documents: [LOGIN] }, ...(focusGame ? { focusGame: () => canvas.focus() } : {}) };
  const h = await startHarness('single', { snapshot, settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT(then))], storage: true, input: browser, host });
  try {
    canvas.focus();
    let now = 0;
    const tick = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i += 1) {
        now += FRAME;
        await h.tick(now);
      }
    };
    await tick(8);
    const field = container.all().find((e) => e.attrs['data-widget'] === 'user')!;
    expect(field).toBeDefined();
    // The player clicks the field and types.
    field.focus();
    page.key('KeyA', 'a');
    page.key('KeyJ', 'j');
    if (then === 'none') page.key('Enter', 'Enter');
    await tick(20);
    // The step that ran last before the key: the key is the next one's.
    const keyStep = ((await h.storage())['log'] as { last: number }).last + 1;
    page.key('KeyJ', 'j');
    await tick(2);
    const log = (await h.storage())['log'] as { jumps: number[] };
    return { jumps: log.jumps, keyStep };
  } finally {
    await h.dispose();
  }
}

describe('a text field gives the keyboard back to the game', () => {
  for (const then of ['none', 'move', 'hide'] as const) {
    const how = then === 'none' ? 'Enter' : then === 'move' ? 'a script moving the UI focus' : 'the document hidden';
    it(`after ${how}, a gameplay key is pressed in the next step with no click`, async () => {
      const { jumps, keyStep } = await run(then, true);
      expect(jumps).toEqual([keyStep]);
    }, 60_000);
  }

  it('without a game surface to give it to, the key goes nowhere (the page keeps the focus on its body)', async () => {
    const { jumps } = await run('none', false);
    expect(jumps).toEqual([]);
  }, 60_000);
});
