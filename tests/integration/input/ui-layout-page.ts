/**
 * A small page model with layout for the UI layer's pointer, clip, scroll and drag tests: every element flows in a
 * column (its height its own `height` style, else its children's sum; hidden by `display: none`), or in a grid's rows
 * (`display: grid` with `repeat(N, …)` columns), is cut by nothing and scrolls by `scrollTop` (`scrollHeight` its
 * children's sum, `clientHeight` its own height). Enough to place a stack, a list or a grid list of fixed-size widgets
 * the way a browser does, without one; and the game host started on it with an input exercise's relay wired as the
 * game page wires it.
 */
import { expect } from 'vitest';

import { RelayActionSource, RelayUiEdges, hitUiTargets, type RelayEffect } from '@thirdlight/game-host';
import { attachBrowserInput } from '@thirdlight/input';
import type { ActionFrame } from '@thirdlight/runtime';

import { behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
type Handler = (e: Any) => void;
const HZ = 120;
const FRAME = 1 / 30;

export const VIEW = { width: 1280, height: 720 };

export class LayoutPage {
  activeElement: LayoutEl | null = null;
  readonly body: LayoutEl = new LayoutEl(this, 'body');
  createElement(tag: string): LayoutEl {
    return new LayoutEl(this, tag);
  }
}

export class LayoutEl {
  textContent = '';
  value = '';
  tabIndex = -1;
  scrollTop = 0;
  scrollLeft = 0;
  children: LayoutEl[] = [];
  parent: LayoutEl | null = null;
  attrs: Record<string, string> = {};
  style: Record<string, unknown> = {};
  private readonly listeners = new Map<string, Handler[]>();
  constructor(
    private readonly page: LayoutPage,
    readonly tag: string,
  ) {}
  appendChild(c: LayoutEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: LayoutEl): void {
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
  /** A copy of the element and its children (attributes, styles and text; no listeners). */
  cloneNode(deep = false): LayoutEl {
    const c = new LayoutEl(this.page, this.tag);
    c.attrs = { ...this.attrs };
    c.style = { ...this.style };
    c.textContent = this.textContent;
    if (deep) for (const k of this.children) c.appendChild(k.cloneNode(true));
    return c;
  }
  all(): LayoutEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  private shown(): boolean {
    return this.style['display'] !== 'none';
  }
  private px(k: string): number | null {
    const v = this.style[k];
    return typeof v === 'string' && v.endsWith('px') ? Number.parseFloat(v) : null;
  }
  /** A grid's columns (`repeat(N, …)`; 0: not a grid). */
  private columns(): number {
    const m = this.style['display'] === 'grid' ? /^repeat\((\d+),/.exec(String(this.style['grid-template-columns'] ?? '')) : null;
    return m === null ? 0 : Number(m[1]);
  }
  /** The children's heights in flow (a grid: its rows, each as high as its first cell). */
  get scrollHeight(): number {
    const n = this.columns();
    if (n > 0) return this.children.filter((_, i) => i % n === 0).reduce((s, c) => s + c.height(), 0);
    return this.children.reduce((s, c) => s + c.height(), 0);
  }
  get clientHeight(): number {
    return this.height();
  }
  get scrollWidth(): number {
    return this.width();
  }
  get clientWidth(): number {
    return this.width();
  }
  height(): number {
    if (!this.shown() || this.tag === 'style') return 0;
    return this.px('height') ?? this.scrollHeight;
  }
  width(): number {
    const n = this.parent?.columns() ?? 0;
    return this.px('width') ?? (n > 0 ? this.parent!.width() / n : (this.parent?.width() ?? VIEW.width));
  }
  /** Placed in its parent's column, moved by the parent's scroll. */
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    const p = this.parent;
    let top = 0;
    let left = 0;
    if (p !== null) {
      const at = p.getBoundingClientRect();
      left = at.left - p.scrollLeft;
      top = at.top - p.scrollTop;
      const n = p.columns();
      const i = p.children.indexOf(this);
      // A grid places its cells in rows of n (each row as high as its first cell), else one column.
      if (n > 0) {
        left += (i % n) * this.width();
        for (let r = 0; r < Math.floor(i / n); r += 1) top += p.children[r * n]!.height();
      } else for (const s of p.children.slice(0, i)) top += s.height();
    }
    return { left, top, width: this.shown() ? this.width() : 0, height: this.height() };
  }
}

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
export async function startUiPage(doc: Any, script: string, modal: boolean) {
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
      for (const e of acts.splice(0)) {
        if (e.kind === 'click') hostRef.current?.clickUi?.(e.key);
        else if (e.kind === 'pointer') hostRef.current?.pointerUi?.(e.phase, e.x, e.y);
      }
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
  /** Run relay frames to their end (`each`: after every host frame). */
  const exercise = async (frames: Any[], each?: () => void): Promise<void> => {
    const d = await h.access.diagnostics();
    let done = false;
    expect(relay.beginTest(frames, (d.ok ? d.diagnostics.stepIndex : 0) + 1, () => void (done = true))).toBe(true);
    for (let i = 0; i < 60 && !done; i += 1) {
      await tick();
      each?.();
    }
    expect(done).toBe(true);
    await tick(2);
  };
  return { h, container, tick, exercise };
}

/** The element of a widget (`index`: in that list item). */
export function widgetEl(root: LayoutEl, id: string, index?: number): LayoutEl {
  return root.all().find((e) => e.attrs['data-widget'] === id && (index === undefined || e.attrs['data-index'] === String(index)))!;
}
