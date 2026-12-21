/**
 * 9-sliced images drawn once per device size. CSS `border-image` draws its nine parts as separate quads, and under a
 * fractional UI scale or device pixel ratio their edges fall between device pixels: each edge is antialiased against
 * what lies behind, a hairline seam. Here the nine parts are drawn into a canvas at the widget's device-pixel size
 * with whole-pixel edges, and the result is drawn as the element's one border image (a single quad cannot seam). The
 * stylesheet's `border-image` stays as the fallback until the canvas is ready: it reads
 * `var(--tl-slice-canvas, <the 9-slice>)`, and only that custom property is set on the element.
 */
import type { UiNode } from './ui-node';

/** The most bytes (RGBA at device size) the drawn sliced images hold; the least recently used are dropped past it. */
export const UI_SLICE_CANVAS_MAX_BYTES = 64 * 1024 * 1024;

/** The custom properties the sliced-image rule writes and the canvas pass reads and sets. */
export const SLICE_SRC_PROP = '--tl-slice-src';
export const SLICE_PROP = '--tl-slice';
export const SLICE_CANVAS_PROP = '--tl-slice-canvas';

type Slice = readonly [number, number, number, number];

/** One of the nine parts: from the image (s*, image px) to the canvas (d*, whole device px). */
export interface SlicePart {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

/** Two edge widths fitted into `size` (scaled down together when they overflow, as CSS does) as whole px. */
function fitEdges(a: number, b: number, size: number): [number, number] {
  const f = a + b > size ? size / (a + b) : 1;
  const ra = Math.min(size, Math.round(a * f));
  return [ra, Math.min(size - ra, Math.round(b * f))];
}

/**
 * The nine parts of an image of `iw` × `ih` px with `slice` [top, right, bottom, left] (image px, also the border
 * widths in CSS px) drawn at `dw` × `dh` device px where one CSS px is `k` device px. Every canvas edge is a whole
 * pixel and the parts tile the canvas exactly; parts of no area are left out.
 */
export function nineSliceParts(iw: number, ih: number, slice: Slice, dw: number, dh: number, k: number): SlicePart[] {
  const [t, r, b, l] = slice.map((v) => Math.max(0, v)) as [number, number, number, number];
  const [sl, sr] = fitEdges(l, r, iw);
  const [st, sb] = fitEdges(t, b, ih);
  const [dl, dr] = fitEdges(l * k, r * k, dw);
  const [dt, db] = fitEdges(t * k, b * k, dh);
  const sxs = [0, sl, iw - sr, iw];
  const sys = [0, st, ih - sb, ih];
  const dxs = [0, dl, dw - dr, dw];
  const dys = [0, dt, dh - db, dh];
  const out: SlicePart[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const part = { sx: sxs[col]!, sy: sys[row]!, sw: sxs[col + 1]! - sxs[col]!, sh: sys[row + 1]! - sys[row]!, dx: dxs[col]!, dy: dys[row]!, dw: dxs[col + 1]! - dxs[col]!, dh: dys[row + 1]! - dys[row]! };
      if (part.dw > 0 && part.dh > 0 && part.sw > 0 && part.sh > 0) out.push(part);
    }
  }
  return out;
}

/** The decoded image and the canvas work (a page's; a fake in tests). */
export interface SliceCanvasBackend {
  /** The sliced image an element draws now (its cascaded `--tl-slice-src` / `--tl-slice`), null: none. */
  read(el: UiNode): { readonly src: string; readonly slice: Slice } | null;
  /** The element's layout size in CSS px (before transforms). */
  size(el: UiNode): { readonly w: number; readonly h: number };
  /** Decode an image (its natural size and a handle `draw` takes). */
  decode(src: string): Promise<{ readonly w: number; readonly h: number; readonly image: unknown }>;
  /** Draw the parts into a `w` × `h` canvas and return an object URL of it. */
  draw(image: unknown, parts: readonly SlicePart[], w: number, h: number): Promise<string>;
  revoke(url: string): void;
}

interface Entry {
  readonly src: string;
  url: string | null;
  bytes: number;
}

/** What the cache did (tests and the profiler count these). */
export interface SliceCanvasStats {
  hits: number;
  misses: number;
  evictions: number;
  bytes: number;
  entries: number;
}

/** The cache key of one drawn sliced image. */
export const sliceCanvasKey = (src: string, slice: Slice, w: number, h: number): string => `${src}|${slice.join(',')}|${w}x${h}`;

/**
 * The drawn sliced images, shared by every document of a UI layer: one per (image, slice, device width, device
 * height), least recently used dropped (and its URL revoked) past the byte cap.
 */
export class SliceCanvases {
  private readonly entries = new Map<string, Entry>();
  private readonly decoded = new Map<string, Promise<{ w: number; h: number; image: unknown } | null>>();
  /** What each element draws now (its key and the URL set on it). */
  private readonly applied = new WeakMap<UiNode, { key: string; src: string; slice: string; url: string | null }>();
  private readonly waiting = new Map<string, Set<UiNode>>();
  private readonly readyListeners = new Set<(els: readonly UiNode[]) => void>();
  /** Bumped whenever an entry is evicted so dirty trackers re-evaluate visible widgets. */
  evictionEpoch = 0;
  readonly stats: SliceCanvasStats = { hits: 0, misses: 0, evictions: 0, bytes: 0, entries: 0 };
  private disposed = false;

  constructor(
    private readonly backend: SliceCanvasBackend,
    private readonly maxBytes: number = UI_SLICE_CANVAS_MAX_BYTES,
  ) {}

  /** Subscribe to elements whose in-flight sliced canvas finished rendering. */
  addReadyListener(fn: (els: readonly UiNode[]) => void): () => void {
    this.readyListeners.add(fn);
    return () => this.readyListeners.delete(fn);
  }

  /**
   * Bring an element's sliced image to its device size (`scale`: the document's UI scale, `dpr`: the page's device
   * pixel ratio): the drawn image once it is ready; until then the stylesheet's border image, or the element's
   * previous drawing of the same image and slice at its old size.
   */
  apply(el: UiNode, scale: number, dpr: number): void {
    if (this.disposed) return;
    const what = this.backend.read(el);
    const prev = this.applied.get(el);
    if (what === null) {
      if (prev !== undefined) this.set(el, null, prev);
      return;
    }
    const css = this.backend.size(el);
    const k = scale * dpr;
    const w = Math.round(css.w * k);
    const h = Math.round(css.h * k);
    if (w <= 0 || h <= 0) return;
    const key = sliceCanvasKey(what.src, what.slice, w, h);
    if (prev?.key === key && prev.url !== null) {
      // Still current: keep it the most recently used.
      const e = this.entries.get(key);
      if (e !== undefined && e.url === prev.url) {
        this.touch(key, e);
        return;
      }
    }
    const url = this.get(what.src, what.slice, w, h, k);
    if (url === null && this.entries.get(key)?.url === null) {
      let set = this.waiting.get(key);
      if (set === undefined) this.waiting.set(key, (set = new Set()));
      set.add(el);
    }
    const sliceText = what.slice.join(',');
    const sameImage = prev !== undefined && prev.src === what.src && prev.slice === sliceText;
    // A new size of the same image keeps the old drawing (seamless, slightly stretched) until the new one is ready.
    const next = { key, src: what.src, slice: sliceText, url: url ?? (sameImage ? prev.url : null) };
    this.set(el, next, prev);
  }

  /** The drawn image's URL for this key (null while it is being drawn, or when it does not fit the cap). */
  get(src: string, slice: Slice, w: number, h: number, k: number): string | null {
    const key = sliceCanvasKey(src, slice, w, h);
    const known = this.entries.get(key);
    if (known !== undefined) {
      // A drawing still being made is neither: it was counted as a miss when asked for.
      if (known.url !== null) this.stats.hits += 1;
      this.touch(key, known);
      return known.url;
    }
    if (w * h * 4 > this.maxBytes) return null;
    this.stats.misses += 1;
    const entry: Entry = { src, url: null, bytes: 0 };
    this.entries.set(key, entry);
    this.stats.entries = this.entries.size;
    void this.render(key, entry, src, slice, w, h, k);
    return null;
  }

  private async render(key: string, entry: Entry, src: string, slice: Slice, w: number, h: number, k: number): Promise<void> {
    let img = this.decoded.get(src);
    if (img === undefined) {
      img = this.backend.decode(src).then(
        (d) => ({ w: d.w, h: d.h, image: d.image }),
        () => null,
      );
      this.decoded.set(src, img);
    }
    const d = await img;
    if (d === null || d.w <= 0 || d.h <= 0 || this.disposed || this.entries.get(key) !== entry) {
      if (this.entries.get(key) === entry) this.waiting.delete(key);
      return;
    }
    let url: string;
    try {
      url = await this.backend.draw(d.image, nineSliceParts(d.w, d.h, slice, w, h, k), w, h);
    } catch {
      if (this.entries.get(key) === entry) this.waiting.delete(key);
      return;
    }
    if (this.disposed || this.entries.get(key) !== entry) {
      this.backend.revoke(url);
      return;
    }
    entry.url = url;
    entry.bytes = w * h * 4;
    this.stats.bytes += entry.bytes;
    this.evict(key);
    const els = this.waiting.get(key);
    if (els !== undefined) {
      this.waiting.delete(key);
      const list = [...els];
      for (const fn of this.readyListeners) fn(list);
    }
  }

  private touch(key: string, e: Entry): void {
    this.entries.delete(key);
    this.entries.set(key, e);
  }

  /** Drop the least recently used drawn images until the cap holds (never `keep`, the one just drawn). */
  private evict(keep: string): void {
    let evicted = false;
    for (const [key, e] of this.entries) {
      if (this.stats.bytes <= this.maxBytes) break;
      if (key === keep || e.url === null) continue;
      this.drop(key, e);
      this.stats.evictions += 1;
      evicted = true;
    }
    this.stats.entries = this.entries.size;
    if (evicted) this.evictionEpoch += 1;
  }

  private drop(key: string, e: Entry): void {
    this.entries.delete(key);
    if (e.url !== null) this.backend.revoke(e.url);
    this.stats.bytes -= e.bytes;
    e.url = null;
    e.bytes = 0;
    // The decoded image goes with the last drawing made from it.
    let used = false;
    for (const other of this.entries.values()) if (other.src === e.src) used = true;
    if (!used) this.decoded.delete(e.src);
  }

  private set(el: UiNode, next: { key: string; src: string; slice: string; url: string | null } | null, prev: { url: string | null } | undefined): void {
    const url = next?.url ?? null;
    if (prev?.url !== url) {
      const st = el.style;
      if (url === null) st?.removeProperty?.(SLICE_CANVAS_PROP);
      else st?.setProperty?.(SLICE_CANVAS_PROP, `url("${url}") 0 fill / 0 stretch`);
    }
    if (next === null) this.applied.delete(el);
    else this.applied.set(el, next);
  }

  /** Revoke every drawn image. */
  dispose(): void {
    this.disposed = true;
    for (const [key, e] of [...this.entries]) this.drop(key, e);
    this.stats.entries = 0;
    this.decoded.clear();
    this.waiting.clear();
    this.readyListeners.clear();
  }
}

/** Tracks which 9-sliced widgets need `SliceCanvases.apply()` so idle frames do zero style or layout reads. */
export class SliceDirtyTracker<T extends { readonly el: UiNode; visible: boolean; sliced?: true }> {
  private readonly byEl = new WeakMap<UiNode, T>();
  private readonly all = new Set<T>();
  private readonly dirty = new Set<T>();
  private lastK = Number.NaN;
  private lastEvictionEpoch = -1;
  private readonly observer: { observe(el: unknown): void; unobserve(el: unknown): void; disconnect(): void } | null;

  constructor() {
    const RO = (globalThis as { ResizeObserver?: new (cb: (entries: readonly { target: unknown }[]) => void) => { observe(el: unknown): void; unobserve(el: unknown): void; disconnect(): void } }).ResizeObserver;
    this.observer =
      RO === undefined
        ? null
        : new RO((entries) => {
            for (const entry of entries) this.markEl(entry.target as UiNode);
          });
  }

  add(rec: T): void {
    this.all.add(rec);
    this.dirty.add(rec);
    this.byEl.set(rec.el, rec);
    this.observer?.observe(rec.el);
  }

  remove(rec: T): void {
    if (!this.all.delete(rec)) return;
    this.dirty.delete(rec);
    this.byEl.delete(rec.el);
    this.observer?.unobserve(rec.el);
  }

  mark(rec: T): void {
    if (rec.sliced === true && this.all.has(rec)) this.dirty.add(rec);
  }

  markEl(el: UiNode): void {
    const rec = this.byEl.get(el);
    if (rec !== undefined && this.all.has(rec)) this.dirty.add(rec);
  }

  markAll(): void {
    for (const rec of this.all) this.dirty.add(rec);
  }

  flush(canvases: SliceCanvases, scale: number, dpr: number): void {
    if (this.all.size === 0) return;
    const k = scale * dpr;
    if (k !== this.lastK || canvases.evictionEpoch !== this.lastEvictionEpoch) {
      this.lastK = k;
      this.lastEvictionEpoch = canvases.evictionEpoch;
      this.markAll();
    }
    if (this.dirty.size === 0) return;
    const batch = [...this.dirty];
    this.dirty.clear();
    for (const rec of batch) if (rec.visible) canvases.apply(rec.el, scale, dpr);
  }

  dispose(): void {
    this.observer?.disconnect();
    this.all.clear();
    this.dirty.clear();
  }
}

/** The page's backend (null where the page cannot draw off screen: the stylesheet's border image stays). */
export function pageSliceBackend(): SliceCanvasBackend | null {
  const g = globalThis as {
    getComputedStyle?: (el: unknown) => { getPropertyValue(p: string): string };
    OffscreenCanvas?: new (w: number, h: number) => { getContext(t: '2d'): CanvasDrawing | null; convertToBlob(): Promise<Blob> };
    Image?: new () => { src: string; naturalWidth: number; naturalHeight: number; decode(): Promise<void> };
    URL?: { createObjectURL?: (b: Blob) => string; revokeObjectURL?: (u: string) => void };
  };
  const { getComputedStyle: computed, OffscreenCanvas: Canvas, Image: Img, URL: urls } = g;
  if (computed === undefined || Canvas === undefined || Img === undefined || typeof urls?.createObjectURL !== 'function') return null;
  return {
    read(el) {
      const cs = computed(el);
      const src = /"([^"]*)"/.exec(cs.getPropertyValue(SLICE_SRC_PROP))?.[1];
      const nums = cs.getPropertyValue(SLICE_PROP).trim().split(/\s+/).map(Number);
      if (src === undefined || src === '' || nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
      return { src, slice: nums as unknown as Slice };
    },
    size(el) {
      const e = el as { offsetWidth?: number; offsetHeight?: number };
      return { w: e.offsetWidth ?? 0, h: e.offsetHeight ?? 0 };
    },
    async decode(src) {
      const img = new Img();
      img.src = src;
      await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight, image: img };
    },
    async draw(image, parts, w, h) {
      const c = new Canvas(w, h);
      const g2 = c.getContext('2d');
      if (g2 === null) throw new Error('no 2d context');
      g2.imageSmoothingQuality = 'high';
      for (const p of parts) g2.drawImage(image, p.sx, p.sy, p.sw, p.sh, p.dx, p.dy, p.dw, p.dh);
      return urls.createObjectURL!(await c.convertToBlob());
    },
    revoke(url) {
      urls.revokeObjectURL?.(url);
    },
  };
}

interface CanvasDrawing {
  imageSmoothingQuality: string;
  drawImage(image: unknown, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
}
