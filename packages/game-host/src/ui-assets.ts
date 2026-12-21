/**
 * UI texture, save-thumbnail and font cache shared by a UI layer's documents.
 *
 * Image arrivals are coalesced onto one microtask (or flushed at the start of
 * `frame()`), carrying which assets need a stylesheet rebuild (style
 * backgrounds) versus which only need widget redraws (image widgets, rich-text
 * icons, and `rect`-cropped regions waiting on natural image dimensions).
 */
import { createResourceManager, type ResourceManager, type UiDocument, type UiStyle, type UiStyleValues, type UiTheme, type UiWidget } from '@thirdlight/runtime';
import type { HostDom } from './dom';
import { base64Of } from './overlay-capture';
import { GENERIC_FONTS, fontFamilyOf, type CssAssets } from './ui-css';

/** How a caller uses a UI image asset (controls which refreshes its arrival triggers). */
export type UiImageUsage = 'style' | 'widget' | 'rect' | 'preload';

/** One coalesced batch of asset arrivals handed to the UI layer. */
export interface UiAssetFlush {
  /** Assets referenced by CSS styles (only documents referencing one need `refreshStyles()`). */
  readonly styleAssets: ReadonlySet<string>;
  /** Assets referenced by image widgets or rich-text icons (no stylesheet rebuild required). */
  readonly widgetAssets: ReadonlySet<string>;
  /** Save-slot thumbnails changed or arrived. */
  readonly slotsChanged: boolean;
}

export interface UiAssetCacheDeps {
  readonly dom: HostDom;
  readonly assetPaths?: Readonly<Record<string, string>>;
  readonly lookupPath?: (assetId: string) => Promise<string | undefined>;
  readonly readArtifact: (path: string) => Promise<ArrayBuffer>;
  readonly resources?: ResourceManager;
  readonly saveThumbnail?: (slot: number) => { readonly stamp: string; picture(): Promise<string | null> } | null;
  readonly saveThumbnailsKey?: () => string;
  readonly onFontsChanged?: (loadedIds: string) => void;
  readonly onAssetsChanged: (batch: UiAssetFlush) => void;
}

interface ImageEntry {
  url: string | null;
  w: number;
  h: number;
  pending: boolean;
  usedStyle: boolean;
  usedPlain: boolean;
  usedRect: boolean;
}

function addStyleImages(out: Set<string>, s: UiStyle | undefined): void {
  if (s === undefined) return;
  const states: (UiStyleValues | undefined)[] = [s, s.hover, s.focus, s.pressed, s.disabled];
  for (const st of states) {
    if (typeof st?.backgroundImage === 'string') out.add(st.backgroundImage);
  }
}

/** Collect every texture asset id referenced in stylesheets compiled for `doc` (its styles, its theme's, and widget `css`). */
export function collectStyleImages(doc: UiDocument, theme: UiTheme | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  for (const s of Object.values(theme?.styles ?? {})) addStyleImages(out, s);
  for (const s of Object.values(doc.styles ?? {})) addStyleImages(out, s);
  const visit = (w: UiWidget): void => {
    addStyleImages(out, w.css);
    for (const c of w.children ?? []) visit(c);
    if (w.template !== undefined) visit(w.template);
  };
  visit(doc.root);
  return out;
}

/** Asset cache owned by one UI layer: images, save-slot pictures and fonts. */
export class UiAssetCache {
  private readonly images = new Map<string, ImageEntry>();
  private readonly slotPictures = new Map<number, { stamp: string; url: string | null }>();
  private slotPicturesKey = '';
  private readonly fonts = new Map<string, { face: unknown; loaded: boolean }>();
  private readonly resources: ResourceManager;
  private readonly holder: string;
  private readonly pendingStyleAssets = new Set<string>();
  private readonly pendingWidgetAssets = new Set<string>();
  private pendingSlots = false;
  private flushScheduled = false;
  private disposed = false;

  readonly cssAssets: CssAssets = {
    image: (id) => this.imageUrl(id, 'style'),
    font: (f) => this.fontStack(f),
  };

  constructor(
    private readonly deps: UiAssetCacheDeps,
    holder: string,
  ) {
    this.holder = holder;
    this.resources = deps.resources ?? createResourceManager({ schedule: (run) => queueMicrotask(run) });
  }

  /** A save slot's picture as a data URL (null while absent or loading). */
  saveThumbnailUrl(slot: number): string | null {
    const t = this.deps.saveThumbnail?.(slot) ?? null;
    if (t === null) {
      this.slotPictures.delete(slot);
      return null;
    }
    const known = this.slotPictures.get(slot);
    if (known !== undefined && known.stamp === t.stamp) return known.url;
    const entry = { stamp: t.stamp, url: known?.url ?? null };
    this.slotPictures.set(slot, entry);
    void t.picture().then(
      (url) => {
        if (this.disposed || this.slotPictures.get(slot) !== entry) return;
        entry.url = url;
        this.scheduleFlush(null, null, true);
      },
      () => undefined,
    );
    return entry.url;
  }

  /** Poll whether save-slot thumbnails changed since the last frame. */
  checkSlotThumbnails(): void {
    const sk = this.deps.saveThumbnailsKey?.() ?? '';
    if (sk !== this.slotPicturesKey) {
      this.slotPicturesKey = sk;
      this.scheduleFlush(null, null, true);
    }
  }

  /** An image's natural size (undefined: not asked for or not known yet). */
  imageSize(assetId: string): { readonly w: number; readonly h: number } | undefined {
    const known = this.images.get(assetId);
    return known !== undefined && known.w > 0 ? known : undefined;
  }

  imageUrl(assetId: string, usage: UiImageUsage = 'widget'): string | null {
    const existing = this.images.get(assetId);
    if (existing !== undefined) {
      if (usage === 'style') {
        existing.usedStyle = true;
        existing.usedPlain = true;
      } else if (usage === 'widget') {
        existing.usedPlain = true;
      } else if (usage === 'rect') {
        existing.usedRect = true;
      }
      return existing.url;
    }
    const entry: ImageEntry = {
      url: null,
      w: 0,
      h: 0,
      pending: true,
      usedStyle: usage === 'style',
      usedPlain: usage === 'style' || usage === 'widget',
      usedRect: usage === 'rect',
    };
    this.images.set(assetId, entry);
    const urls = (globalThis as { URL?: { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void } }).URL;
    if (typeof urls?.createObjectURL !== 'function' || typeof Blob !== 'function') return null;
    void this.resources.acquire<string>('image', assetId, this.holder, async () => {
      const buffer = await this.bytesOf(assetId);
      if (buffer === undefined) throw new Error(`image ${assetId} is not in this build`);
      return { value: urls.createObjectURL!(new Blob([buffer])), bytes: buffer.byteLength, free: (u) => urls.revokeObjectURL?.(u) };
    }).then(
      (url) => {
        if (this.disposed) return;
        entry.url = url;
        entry.pending = false;
        const Img = (globalThis as { Image?: new () => { src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null } }).Image;
        if (Img !== undefined) {
          const img = new Img();
          img.onload = () => {
            if (this.disposed) return;
            entry.w = img.naturalWidth;
            entry.h = img.naturalHeight;
            if (entry.usedRect) this.scheduleFlush(null, assetId, false);
          };
          img.src = entry.url;
        }
        // Only styles and non-rect widgets can render before natural dimensions arrive.
        if (entry.usedStyle) this.scheduleFlush(assetId, assetId, false);
        else if (entry.usedPlain) this.scheduleFlush(null, assetId, false);
      },
      () => undefined,
    );
    return null;
  }

  /** Fetch, create object URLs and decode images ahead of use without triggering style refreshes. */
  preloadImages(assetIds: readonly string[]): void {
    if (this.disposed) return;
    for (const id of assetIds) this.imageUrl(id, 'preload');
  }

  /** Apply any pending coalesced asset arrivals immediately (called at the start of `frame()` and on microtask). */
  flushPending(): void {
    this.flushScheduled = false;
    if (this.disposed || (this.pendingStyleAssets.size === 0 && this.pendingWidgetAssets.size === 0 && !this.pendingSlots)) return;
    const batch: UiAssetFlush = {
      styleAssets: new Set(this.pendingStyleAssets),
      widgetAssets: new Set(this.pendingWidgetAssets),
      slotsChanged: this.pendingSlots,
    };
    this.pendingStyleAssets.clear();
    this.pendingWidgetAssets.clear();
    this.pendingSlots = false;
    this.deps.onAssetsChanged(batch);
  }

  private scheduleFlush(styleAsset: string | null, widgetAsset: string | null, slotsChanged: boolean): void {
    if (this.disposed) return;
    if (styleAsset !== null) this.pendingStyleAssets.add(styleAsset);
    if (widgetAsset !== null) this.pendingWidgetAssets.add(widgetAsset);
    if (slotsChanged) this.pendingSlots = true;
    if (!this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => this.flushPending());
    }
  }

  private fontStack(font: string): string {
    const generic = GENERIC_FONTS[font];
    if (generic !== undefined) return generic;
    this.loadFont(font);
    return `"${fontFamilyOf(font)}", ${GENERIC_FONTS['sans']}`;
  }

  private bytesOf(assetId: string): Promise<ArrayBuffer | undefined> {
    const known = this.deps.assetPaths?.[assetId];
    const path = typeof known === 'string' ? Promise.resolve(known) : (this.deps.lookupPath?.(assetId) ?? Promise.resolve(undefined));
    return path.then((p) => (p === undefined ? undefined : this.deps.readArtifact(p)));
  }

  private loadFont(assetId: string): void {
    if (this.fonts.has(assetId)) return;
    const entry = { face: null as unknown, loaded: false };
    this.fonts.set(assetId, entry);
    const FF = (globalThis as { FontFace?: new (family: string, source: ArrayBuffer) => { load(): Promise<unknown> } }).FontFace;
    const set = (this.deps.dom as unknown as { fonts?: { add(f: unknown): void; delete(f: unknown): void } }).fonts;
    if (FF === undefined || set === undefined) return;
    void this.resources.acquire<unknown>('font', assetId, this.holder, async () => {
      const buffer = await this.bytesOf(assetId);
      if (buffer === undefined) throw new Error(`font ${assetId} is not in this build`);
      const face = new FF(fontFamilyOf(assetId), buffer);
      await face.load();
      set.add(face);
      return { value: face, bytes: buffer.byteLength, free: (f) => set.delete(f) };
    }).then(
      (face) => {
        if (this.disposed) return;
        entry.face = face;
        entry.loaded = true;
        this.deps.onFontsChanged?.([...this.fonts].filter(([, f]) => f.loaded).map(([id]) => id).sort().join(','));
      },
      () => undefined,
    );
  }

  /** `@font-face` rules for the loaded project fonts with bytes inlined as data URLs. */
  async fontRules(): Promise<string> {
    const rules = await Promise.all(
      [...this.fonts].filter(([, f]) => f.loaded).map(async ([id]) => {
        const bytes = await this.bytesOf(id).catch(() => undefined);
        return bytes === undefined ? '' : `@font-face{font-family:"${fontFamilyOf(id)}";src:url(data:application/octet-stream;base64,${base64Of(bytes)})}`;
      }),
    );
    return rules.filter((r) => r !== '').join('\n');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingStyleAssets.clear();
    this.pendingWidgetAssets.clear();
    this.pendingSlots = false;
    this.images.clear();
    this.slotPictures.clear();
    this.fonts.clear();
    this.resources.releaseHolder(this.holder);
    if (this.deps.resources === undefined) this.resources.dispose();
  }
}
