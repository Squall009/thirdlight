/**
 * Performance regressions for the UI layer: coalesced and scoped image-arrival
 * stylesheet rebuilds, texture preloading (`preloadImages`), and dirty-tracked
 * 9-sliced widgets performing zero layout/style reads during idle frames.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { UiDocument, UiWidget } from '@thirdlight/runtime';

import { createUiLayer } from './ui-layer';

class FakeStyleSheet {
  text = '';
  replaces: string[] = [];
  replaceSync(t: string): void {
    this.text = t;
    this.replaces.push(t);
  }
}

class FakeClassList {
  private readonly set = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) if (n) this.set.add(n);
  }
  remove(...names: string[]): void {
    for (const n of names) this.set.delete(n);
  }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.set.has(name);
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

class FakeEl {
  children: FakeEl[] = [];
  attrs: Record<string, string> = {};
  props = new Map<string, string>();
  classList = new FakeClassList();
  textContent = '';
  parent: FakeEl | null = null;
  listeners = new Map<string, ((e?: unknown) => void)[]>();
  private w = 64;
  private h = 64;
  onSizeRead?: () => void;
  style = {
    setProperty: (k: string, v: string) => void this.props.set(k, v),
    removeProperty: (k: string) => void this.props.delete(k),
    getPropertyValue: (k: string) => this.props.get(k) ?? '',
  };
  constructor(readonly tag: string) {}
  get offsetWidth(): number {
    this.onSizeRead?.();
    return this.w;
  }
  get offsetHeight(): number {
    this.onSizeRead?.();
    return this.h;
  }
  setSize(w: number, h: number): void {
    this.w = w;
    this.h = h;
  }
  appendChild(c: FakeEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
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
  addEventListener(t: string, h: (e?: unknown) => void): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]);
  }
  removeEventListener(t: string, h: (e?: unknown) => void): void {
    this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h));
  }
  fire(t: string): void {
    for (const h of this.listeners.get(t) ?? []) h({ preventDefault() {} });
  }
  all(): FakeEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

const g = globalThis as Record<string, unknown>;
const savedGlobals = new Map<string, unknown>();
function setGlobal(name: string, value: unknown): void {
  if (!savedGlobals.has(name)) savedGlobals.set(name, g[name]);
  g[name] = value;
}

afterEach(() => {
  for (const [k, v] of savedGlobals) {
    if (v === undefined) delete g[k];
    else g[k] = v;
  }
  savedGlobals.clear();
});

const flushMicrotasks = async (rounds = 12): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};

function makeDom() {
  const adoptedStyleSheets: FakeStyleSheet[] = [];
  return {
    adoptedStyleSheets,
    createElement: (t: string) => new FakeEl(t),
    querySelector: () => null,
  };
}

function fakeUrlApi() {
  let n = 0;
  return {
    createObjectURL: () => `blob:ui-${++n}`,
    revokeObjectURL: () => undefined,
  };
}

describe('UI image-arrival batching, scoping, and preloading', () => {
  it('coalesces 48 rect-cropped slots across 8 sprite sheets with zero style rebuilds on unrelated docs and zero pre-onload flushes', async () => {
    const dom = makeDom();
    const pendingReads = new Map<string, (b: ArrayBuffer) => void>();
    const pendingImgs: { src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null }[] = [];
    setGlobal('CSSStyleSheet', FakeStyleSheet);
    setGlobal('URL', fakeUrlApi());
    setGlobal(
      'Image',
      class {
        src = '';
        naturalWidth = 256;
        naturalHeight = 256;
        onload: (() => void) | null = null;
        constructor() {
          pendingImgs.push(this);
        }
      },
    );

    const sheets = Array.from({ length: 8 }, (_, i) => `sheet-${i}`);
    const assetPaths = Object.fromEntries(sheets.map((id) => [id, `${id}.png`]));
    const slots: UiWidget[] = Array.from({ length: 48 }, (_, i) => ({
      id: `slot-${i}`,
      type: 'image',
      image: sheets[i % sheets.length]!,
      rect: [(i % 8) * 32, 0, 32, 32],
      size: [32, 32],
    }));
    const hudDoc: UiDocument = {
      uiDocumentId: 'hud',
      name: 'HUD',
      styles: { box: { background: '#112233' } },
      root: { type: 'panel', style: 'box', children: [{ id: 't', type: 'text', text: 'HP' }] },
    };
    const bagDoc: UiDocument = {
      uiDocumentId: 'bag',
      name: 'Bag',
      styles: { slotBg: { background: '#222222' } },
      root: { type: 'grid', columns: 8, children: slots },
    };

    const container = new FakeEl('div');
    const l = createUiLayer({
      dom: dom as never,
      container: container as never,
      documents: [hudDoc, bagDoc],
      assetPaths,
      readArtifact: (p) => new Promise<ArrayBuffer>((resolve) => pendingReads.set(p, resolve)),
      queueEvent: () => undefined,
      engineAction: () => undefined,
      viewport: () => ({ width: 1280, height: 720 }),
    });
    l.setHud(['hud']);
    l.applyOutput({ set: [], commands: [], shown: [{ doc: 'bag', layer: 1, modal: false }] });
    l.frame();

    // baseSheet, hud sheet, bag sheet (1 initial replaceSync each).
    expect(dom.adoptedStyleSheets).toHaveLength(3);
    const hudSheet = dom.adoptedStyleSheets[1]!;
    const bagSheet = dom.adoptedStyleSheets[2]!;
    hudSheet.replaces = [];
    bagSheet.replaces = [];

    // Resolve all 8 sprite sheets together.
    await flushMicrotasks(2);
    expect(pendingReads.size).toBe(8);
    for (const id of sheets) pendingReads.get(`${id}.png`)!(new Uint8Array([1, 2, 3]).buffer);
    await flushMicrotasks();

    // Rect-only sheets must not trigger pre-onload refreshes or any stylesheet rebuilds.
    expect(hudSheet.replaces).toHaveLength(0);
    expect(bagSheet.replaces).toHaveLength(0);
    expect(pendingImgs).toHaveLength(8);
    expect(container.all().filter((e) => e.attrs['class']?.includes('tl-ui-image__region'))).toHaveLength(0);

    // Fire all 8 onload callbacks together and run one frame: all 48 slots draw, 0 stylesheet rebuilds.
    for (const img of pendingImgs) img.onload?.();
    await flushMicrotasks();
    l.frame();
    expect(hudSheet.replaces).toHaveLength(0);
    expect(bagSheet.replaces).toHaveLength(0);
    expect(container.all().filter((e) => e.attrs['class']?.includes('tl-ui-image__region'))).toHaveLength(48);
    l.dispose();
  });

  it('coalesces 5 style background images arriving together into a single replaceSync only on the referencing doc', async () => {
    const dom = makeDom();
    const pendingReads = new Map<string, (b: ArrayBuffer) => void>();
    setGlobal('CSSStyleSheet', FakeStyleSheet);
    setGlobal('URL', fakeUrlApi());
    setGlobal(
      'Image',
      class {
        src = '';
        naturalWidth = 64;
        naturalHeight = 64;
        onload: (() => void) | null = null;
      },
    );

    const ids = Array.from({ length: 5 }, (_, i) => `bg-${i}`);
    const styles = Object.fromEntries(ids.map((id) => [id, { backgroundImage: id }]));
    const styledDoc: UiDocument = {
      uiDocumentId: 'hub',
      name: 'Hub',
      styles,
      root: { type: 'panel', children: ids.map((id) => ({ id, type: 'panel', style: id })) },
    };
    const otherDoc: UiDocument = {
      uiDocumentId: 'other',
      name: 'Other',
      styles: { plain: { background: '#000000' } },
      root: { type: 'panel', style: 'plain' },
    };
    const container = new FakeEl('div');
    const l = createUiLayer({
      dom: dom as never,
      container: container as never,
      documents: [styledDoc, otherDoc],
      assetPaths: Object.fromEntries(ids.map((id) => [id, `${id}.png`])),
      readArtifact: (p) => new Promise<ArrayBuffer>((resolve) => pendingReads.set(p, resolve)),
      queueEvent: () => undefined,
      engineAction: () => undefined,
      viewport: () => ({ width: 1280, height: 720 }),
    });
    l.setHud(['other']);
    l.applyOutput({ set: [], commands: [], shown: [{ doc: 'hub', layer: 1, modal: false }] });
    l.frame();
    const otherSheet = dom.adoptedStyleSheets[1]!;
    const hubSheet = dom.adoptedStyleSheets[2]!;
    otherSheet.replaces = [];
    hubSheet.replaces = [];

    await flushMicrotasks(2);
    expect(pendingReads.size).toBe(5);
    for (const id of ids) pendingReads.get(`${id}.png`)!(new Uint8Array([1]).buffer);
    await flushMicrotasks();
    l.frame();
    expect(otherSheet.replaces).toHaveLength(0);
    expect(hubSheet.replaces).toHaveLength(1);
    l.dispose();
  });

  it('preloaded sprite sheets render all 48 slots on frame 1 with zero refreshes after open', async () => {
    const dom = makeDom();
    const createdImgs: { src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null }[] = [];
    setGlobal('CSSStyleSheet', FakeStyleSheet);
    setGlobal('URL', fakeUrlApi());
    setGlobal(
      'Image',
      class {
        src = '';
        naturalWidth = 256;
        naturalHeight = 256;
        onload: (() => void) | null = null;
        constructor() {
          createdImgs.push(this);
        }
      },
    );

    const sheets = Array.from({ length: 8 }, (_, i) => `pre-${i}`);
    const slots: UiWidget[] = Array.from({ length: 48 }, (_, i) => ({
      id: `p-${i}`,
      type: 'image',
      image: sheets[i % sheets.length]!,
      rect: [(i % 8) * 32, 0, 32, 32],
      size: [32, 32],
    }));
    const bagDoc: UiDocument = {
      uiDocumentId: 'bag-pre',
      name: 'Bag',
      preloadImages: sheets,
      root: { type: 'grid', columns: 8, children: slots },
    };
    const container = new FakeEl('div');
    const l = createUiLayer({
      dom: dom as never,
      container: container as never,
      documents: [bagDoc],
      assetPaths: Object.fromEntries(sheets.map((id) => [id, `${id}.png`])),
      readArtifact: async () => new Uint8Array([1, 2, 3]).buffer,
      queueEvent: () => undefined,
      engineAction: () => undefined,
      viewport: () => ({ width: 1280, height: 720 }),
    });

    // Preload via command before opening the screen.
    l.applyOutput({ set: [], commands: [{ op: 'preloadImages', assets: sheets }] });
    await flushMicrotasks();
    expect(createdImgs).toHaveLength(8);
    for (const img of createdImgs) img.onload?.();
    await flushMicrotasks();

    // Open the 48-slot document: frame 1 renders every region immediately with 0 post-open rebuilds.
    l.applyOutput({ set: [], commands: [], shown: [{ doc: 'bag-pre', layer: 0, modal: false }] });
    const bagSheet = dom.adoptedStyleSheets[1]!;
    bagSheet.replaces = [];
    l.frame();
    expect(container.all().filter((e) => e.attrs['class']?.includes('tl-ui-image__region'))).toHaveLength(48);
    await flushMicrotasks();
    expect(bagSheet.replaces).toHaveLength(0);
    l.dispose();
  });
});

describe('dirty-tracked 9-sliced widgets', () => {
  it('performs zero getComputedStyle or layout size reads across 120 idle frames and only re-reads changed widgets', async () => {
    const dom = makeDom();
    let styleReads = 0;
    let sizeReads = 0;
    let resizeCb: ((entries: { target: unknown }[]) => void) | null = null;
    let vp = { width: 1280, height: 720 };
    const imgs: { src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null; decode(): Promise<void> }[] = [];

    setGlobal('CSSStyleSheet', FakeStyleSheet);
    setGlobal('URL', fakeUrlApi());
    setGlobal('getComputedStyle', (el: FakeEl) => {
      styleReads += 1;
      const isFocused = el.classList.contains('is-focused');
      const isHover = el.classList.contains('is-hover');
      const isDisabled = el.classList.contains('is-disabled');
      const src = isDisabled ? 'blob:dis' : isFocused ? 'blob:foc' : isHover ? 'blob:hov' : 'blob:base';
      return {
        getPropertyValue: (p: string) => (p === '--tl-slice-src' ? `"${src}"` : p === '--tl-slice' ? '8 8 8 8' : ''),
      };
    });
    setGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return { imageSmoothingQuality: 'high', drawImage: () => undefined };
        }
        async convertToBlob() {
          return new Blob([new Uint8Array([1])]);
        }
      },
    );
    setGlobal(
      'Image',
      class {
        src = '';
        naturalWidth = 64;
        naturalHeight = 64;
        onload: (() => void) | null = null;
        constructor() {
          imgs.push(this);
        }
        async decode() {}
      },
    );
    setGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: { target: unknown }[]) => void) {
          resizeCb = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    const widgets: UiWidget[] = Array.from({ length: 64 }, (_, i) => ({
      id: `btn-${i}`,
      type: 'button',
      text: `${i}`,
      style: 'slot',
      enabled: i === 0 ? { bind: 'e0' } : true,
    }));
    const doc: UiDocument = {
      uiDocumentId: 'grid64',
      name: 'Grid64',
      styles: {
        slot: {
          backgroundImage: 'frame-tex',
          slice: [8, 8, 8, 8],
          hover: { backgroundImage: 'frame-tex', slice: [8, 8, 8, 8] },
          focus: { backgroundImage: 'frame-tex', slice: [8, 8, 8, 8] },
          disabled: { backgroundImage: 'frame-tex', slice: [8, 8, 8, 8] },
        },
      },
      root: { type: 'grid', columns: 8, children: widgets },
    };
    const container = new FakeEl('div');
    const l = createUiLayer({
      dom: dom as never,
      container: container as never,
      documents: [doc],
      assetPaths: { 'frame-tex': 'frame.png' },
      readArtifact: async () => new Uint8Array([1]).buffer,
      queueEvent: () => undefined,
      engineAction: () => undefined,
      viewport: () => vp,
    });
    l.applyOutput({ set: [['e0', true]], commands: [], shown: [{ doc: 'grid64', layer: 0, modal: true }] });
    for (const el of container.all()) el.onSizeRead = () => (sizeReads += 1);

    // Warm up image arrival and offscreen 9-slice canvas draw.
    l.frame();
    await flushMicrotasks();
    for (const img of imgs) img.onload?.();
    await flushMicrotasks();
    l.frame();
    await flushMicrotasks();
    l.frame();

    // Verify all 64 widgets received their drawn slice canvas, then measure 120 idle frames.
    const buttons = container.all().filter((e) => e.attrs['data-widget']?.startsWith('btn-'));
    expect(buttons).toHaveLength(64);
    expect(buttons.every((b) => b.props.has('--tl-slice-canvas'))).toBe(true);

    styleReads = 0;
    sizeReads = 0;
    for (let i = 0; i < 120; i += 1) l.frame();
    expect(styleReads).toBe(0);
    expect(sizeReads).toBe(0);

    // Hovering button 3 in a focused doc moves focus from button 0 to button 3 (2 widgets dirty: width + height each).
    buttons[3]!.fire('pointerenter');
    l.frame();
    expect(styleReads).toBe(2);
    expect(sizeReads).toBe(4);

    // Leaving button 3 (already focused) re-reads only button 3 (width + height).
    styleReads = 0;
    sizeReads = 0;
    buttons[3]!.fire('pointerleave');
    l.frame();
    expect(styleReads).toBe(1);
    expect(sizeReads).toBe(2);

    // Disabling widget 0 re-reads only widget 0 (width + height).
    styleReads = 0;
    sizeReads = 0;
    l.applyOutput({ set: [['e0', false]], commands: [] });
    l.frame();
    expect(styleReads).toBe(1);
    expect(sizeReads).toBe(2);

    // ResizeObserver firing for one widget re-reads only that widget (width + height).
    styleReads = 0;
    sizeReads = 0;
    buttons[7]!.setSize(96, 64);
    resizeCb!([{ target: buttons[7]! }]);
    l.frame();
    expect(styleReads).toBe(1);
    expect(sizeReads).toBe(2);

    // Changing DPR invalidates all 64 widgets once (width + height each).
    const prevDpr = g['devicePixelRatio'];
    setGlobal('devicePixelRatio', 2);
    styleReads = 0;
    sizeReads = 0;
    vp = { width: 1280, height: 720 };
    l.frame();
    expect(styleReads).toBe(64);
    expect(sizeReads).toBe(128);
    if (prevDpr === undefined) delete g['devicePixelRatio'];
    else g['devicePixelRatio'] = prevDpr;
    l.dispose();
  });
});
