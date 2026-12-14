/**
 * A UI form through the production game host, its UI layer on a small page model (focus moves as a browser moves it,
 * keys go to the focused element) and the runtime.
 *
 * A log-in form filled by an input exercise: typed text (a relay frame's `text`, typed through the pad keyboard's
 * write path into the focused field), the UI edges moving the focus, and a "Log in" button whose submit actions submit
 * both fields. The account's change events reach the script, which mirrors them into the bound value; the account
 * keeps what was typed when the focus leaves it; the click gives the account's text and the password, once and
 * secret. The recording (as text), the observation, the diagnostics and a save are searched for the password: none
 * holds it; the recording holds the password's change and submit by length only and no typed text.
 *
 * A chat line typed in on the page: Escape gives the field's cancel (not the document's), a listed key (ArrowUp) a key
 * event, and a script setting the text while the field has the page's focus shows it at once.
 */
import { describe, expect, it } from 'vitest';

import { RelayActionSource, RelayUiEdges, type RelayEffect } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import { recordingText, type ActionFrame } from '@thirdlight/runtime';

import { behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const FRAME = 1 / 30;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

type Handler = (e: Any) => void;
class Page {
  activeElement: PageEl | null = null;
  readonly body: PageEl = new PageEl(this, 'body');
  createElement(tag: string): PageEl {
    return new PageEl(this, tag);
  }
  /** A key goes to the focused element only. */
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
  constructor(
    private readonly page: Page,
    readonly tag: string,
  ) {}
  appendChild(c: PageEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: PageEl): void {
    this.appendChild(c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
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
  /** As a browser's: an event object goes to the listeners of its type. */
  dispatchEvent(e: { type: string }): boolean {
    this.dispatch(e.type);
    return true;
  }
  focus(): void {
    const prev = this.page.activeElement;
    if (prev === this) return;
    this.page.activeElement = this;
    if (prev !== null && prev !== this.page.body) prev.dispatch('blur', { relatedTarget: this });
    this.dispatch('focus', { relatedTarget: prev });
  }
  blur(): void {
    if (this.page.activeElement !== this) return;
    this.page.activeElement = this.page.body;
    this.dispatch('blur', { relatedTarget: null });
  }
  all(): PageEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

const SECRET = 'hunter2!';
const SUM = [...SECRET].reduce((s, c) => s + c.charCodeAt(0), 0);
const SCENE = (id: string, doc: string) => ({
  snapshotId: `${id}@r1`,
  projectId: id,
  revision: 1,
  scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [
    { id: 'cam-main', components: { transform: T([0, 4, 10]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 100 } } },
    { id: 'logic-0001', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'logic', values: {} } } },
  ] },
  uiDocuments: [{ uiDocumentId: doc, layer: 0, modal: true }],
});

const LOGIN = {
  uiDocumentId: 'login',
  name: 'Login',
  modal: true,
  root: {
    type: 'stack',
    children: [
      { id: 'account', type: 'input', value: { bind: 'login.user' }, onSubmit: { do: 'event', name: 'account' }, onChange: { do: 'event', name: 'user' } },
      { id: 'pass', type: 'input', password: true, maxLength: 32, onSubmit: { do: 'event', name: 'login' }, onChange: { do: 'event', name: 'pw' } },
      { id: 'go', type: 'button', text: 'Log in', onClick: [{ do: 'submit', input: 'account' }, { do: 'submit', input: 'pass' }] },
    ],
  },
};

/** Mirrors the account into its bound value; keeps the account, the password's length and character sum, and every password change's length. */
const LOGIN_SCRIPT = `
export default {
  instantiate() { return { account: null, len: 0, sum: 0, submits: 0, pw: [], pwValues: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) { ctx.ui.set('login', { user: '' }); ctx.ui.show('login'); }
    for (const e of ctx.ui.events()) {
      if (e.kind === 'change' && e.name === 'user') ctx.ui.set('login.user', e.value);
      if (e.kind === 'change' && e.name === 'pw') { s.pw.push(e.length); if (e.value !== undefined) s.pwValues += 1; }
      if (e.kind === 'submit' && e.name === 'account') s.account = e.value;
      if (e.kind === 'submit' && e.name === 'login' && e.secret === true && typeof e.value === 'string') {
        s.submits += 1;
        s.len = e.value.length;
        s.sum = 0;
        for (let i = 0; i < e.value.length; i += 1) s.sum += e.value.charCodeAt(i);
      }
    }
    ctx.save.set('login', { account: s.account, len: s.len, sum: s.sum, submits: s.submits, pw: s.pw, pwValues: s.pwValues, bound: ctx.ui.get('login.user') });
  },
};
`;

function find(root: PageEl, id: string): PageEl {
  return root.all().find((e) => e.attrs['data-widget'] === id)!;
}

describe('a UI form', () => {
  it('an input exercise types the account and the password and clicks Log in: both reach the script, the password once and secret, and nowhere else', async () => {
    const page = new Page();
    const canvas = page.createElement('canvas');
    const container = page.createElement('div');
    const win = { addEventListener: () => undefined, removeEventListener: () => undefined, document: page, isSecureContext: true };
    const browser = attachBrowserInput(canvas as unknown as EventTarget, { window: win as unknown as Window, document: page as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: { actions: [] } as Any });
    const relay = new RelayActionSource(browser);
    const edges = new RelayUiEdges();
    // The game page's sink: edges one a host frame, typed text at the next host frame (in order with clicks).
    const typed: string[] = [];
    relay.setEffectSink((e: RelayEffect) => {
      if (e.kind === 'ui') edges.push(e.edges);
      else if (e.kind === 'text') typed.push(e.text);
    });
    const hostRef: { current: Any } = { current: null };
    const misses: number[] = [];
    const input = {
      sample: (s: number) => relay.sample(s),
      record: (f: ActionFrame) => relay.record(f),
      sampleMenu: () => {
        for (const text of typed.splice(0)) if (hostRef.current?.typeUi?.(text) !== true) misses.push(text.length);
        return browser.sampleMenu();
      },
      markConfirmConsumed: () => browser.markConfirmConsumed(),
      dispose: () => browser.dispose(),
      sampleUi: (drop?: boolean) => edges.sample(browser.sampleUi(drop), drop === true),
      activeDevice: () => browser.activeDevice(),
      activeDeviceInfo: () => browser.activeDeviceInfo(),
    };
    const h = await startHarness('single', { snapshot: SCENE('form', 'login'), settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', LOGIN_SCRIPT)], storage: true, input, host: { container, document: page, ui: { documents: [LOGIN] } } });
    hostRef.current = h.host;
    try {
      let now = 0;
      const tick = async (): Promise<void> => {
        now += FRAME;
        await h.tick(now);
      };
      for (let i = 0; i < 4; i += 1) await tick();
      expect((h.host.observe() as Any).observation.ui.focus).toEqual({ doc: 'login', widget: 'account' });
      expect(relay.recorder.command('start', false).ok).toBe(true);
      const d = await h.access.diagnostics();
      const first = (d.ok ? d.diagnostics.stepIndex : 0) + 1;
      // Type the account, move to the password (the account keeps its text), type it, move to Log in and press it.
      const frames = [{ stepOffset: 0, text: 'pilot' }, { stepOffset: 12, ui: ['down' as const] }, { stepOffset: 24, text: SECRET }, { stepOffset: 36, ui: ['down' as const] }, { stepOffset: 48, ui: ['submit' as const] }, { stepOffset: 60, steps: 12 }];
      let done = false;
      expect(relay.beginTest(frames, first, () => void (done = true))).toBe(true);
      let accountAfterMove: string | null = null;
      for (let i = 0; i < 40 && !done; i += 1) {
        await tick();
        const o = h.host.observe() as Any;
        if (o.observation.ui.focus?.widget === 'pass' && accountAfterMove === null) accountAfterMove = find(container, 'account').value;
        expect(JSON.stringify(o).includes(SECRET)).toBe(false);
      }
      for (let i = 0; i < 4; i += 1) await tick();
      expect(done).toBe(true);
      expect(misses).toEqual([]);
      expect(accountAfterMove).toBe('pilot');
      expect(find(container, 'account').value).toBe('pilot');
      expect(find(container, 'pass').value).toBe('');
      const rec = relay.recorder.command('stop', false);
      const recorded = (rec.ok ? rec.recording?.frames : undefined) ?? [];

      const save = await h.storage();
      // The click gave the account's text and the password once, secret; the bound account reads what was typed.
      expect(save['login']).toMatchObject({ account: 'pilot', len: SECRET.length, sum: SUM, submits: 1, bound: 'pilot', pwValues: 0 });
      // The password's changes carried its length only (one a host frame: typed at once here).
      expect((save['login'] as { pw: number[] }).pw).toEqual([SECRET.length]);
      const text = recordingText(recorded);
      const observed = h.host.observe();
      const diagnostics = await h.access.diagnostics();
      for (const [what, value] of [['recording', text], ['observation', JSON.stringify(observed)], ['diagnostics', JSON.stringify(diagnostics)], ['save', JSON.stringify(save)]] as const) expect(value.includes(SECRET), what).toBe(false);
      const uiEvents = recorded.flatMap((f) => f.ui ?? []);
      expect(uiEvents.filter((e) => e.widget === 'pass' && e.kind !== 'focus')).toEqual([
        { kind: 'change', doc: 'login', widget: 'pass', name: 'pw', length: SECRET.length },
        { kind: 'submit', doc: 'login', widget: 'pass', name: 'login', secret: SECRET.length },
      ]);
      // Only the events the typing made are recorded, never the typed text as such.
      expect(uiEvents.filter((e) => e.kind === 'change' && e.widget === 'account')).toEqual([{ kind: 'change', doc: 'login', widget: 'account', name: 'user', value: 'pilot' }]);
      expect(recorded.some((f) => 'text' in (f as object))).toBe(false);
    } finally {
      await h.dispose();
    }
  }, 60_000);

  it('a chat line: Escape is its cancel (not the document\'s), a listed key a key event, a script\'s text shows at once while it is typed in', async () => {
    const CHAT = {
      uiDocumentId: 'chat',
      name: 'Chat',
      focus: true,
      onCancel: { do: 'event', name: 'docCancel' },
      root: { type: 'stack', children: [{ id: 'line', type: 'input', value: { bind: 'chat.line' }, keys: ['ArrowUp'], onSubmit: { do: 'event', name: 'send' }, onCancel: { do: 'event', name: 'esc' } }] },
    };
    // Keeps the events it saw; on a key event sets the line's text (the last line sent).
    const SCRIPT = `
export default {
  instantiate() { return { seen: [] }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) ctx.ui.show('chat');
    for (const e of ctx.ui.events()) {
      if (e.kind === 'focus' || e.kind === 'show') continue;
      s.seen.push(e.kind + ':' + e.widget + ':' + e.name + ':' + (e.value === undefined ? '' : e.value));
      if (e.kind === 'key' && e.value === 'ArrowUp') ctx.ui.setText('chat', 'line', '/last line');
    }
    ctx.save.set('chat', { seen: s.seen });
  },
};
`;
    const page = new Page();
    const canvas = page.createElement('canvas');
    const container = page.createElement('div');
    const win = { addEventListener: () => undefined, removeEventListener: () => undefined, document: page, isSecureContext: true };
    const browser = attachBrowserInput(canvas as unknown as EventTarget, { window: win as unknown as Window, document: page as unknown as Document, navigator: {} as Navigator, getGamepads: () => [], inputConfig: { actions: [] } as Any });
    const h = await startHarness('single', { snapshot: SCENE('chat', 'chat'), settings: { fixed_step_hz: HZ }, physics: null, behaviors: [behaviorModule('logic', SCRIPT)], storage: true, input: browser, host: { container, document: page, ui: { documents: [CHAT] }, focusGame: () => canvas.focus() } });
    try {
      let now = 0;
      const tick = async (n: number): Promise<void> => {
        for (let i = 0; i < n; i += 1) {
          now += FRAME;
          await h.tick(now);
        }
      };
      await tick(4);
      const line = find(container, 'line');
      line.focus();
      line.value = 'hello';
      line.dispatch('input');
      page.key('Escape');
      expect(page.activeElement).not.toBe(line);
      await tick(3);
      line.focus();
      page.key('ArrowUp');
      // The script's text arrives while the field holds the page's focus, and shows.
      await tick(3);
      expect(page.activeElement).toBe(line);
      expect(line.value).toBe('/last line');
      const seen = ((await h.storage())['chat'] as { seen: string[] }).seen;
      expect(seen).toEqual(['cancel:line:esc:hello', 'key:line::ArrowUp']);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
