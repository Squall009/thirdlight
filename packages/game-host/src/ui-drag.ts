/**
 * Drag and drop between UI widgets, by the pointer only (a gamepad game keeps its own pick and put). A press on a
 * `draggable` widget (or inside one) starts nothing until the pointer moves `UI_DRAG_THRESHOLD_PX` from it; then
 * `dragstart` names the dragged widget and a ghost (a copy of its element that takes no pointer) follows the pointer.
 * The release finds its target by the same hit list a click uses (clipped boxes cut it): a `dropTarget` of the same
 * document other than the dragged widget gives `drop` (that target, `from` the dragged one), anywhere else
 * `dragcancel`. Nothing is sent while it moves. A press that never passed the threshold stays a click; a drag is never
 * one. Real pointer events and an input exercise's relayed press, moves and release drive the same steps.
 */
import type { UiEventRecord } from '@thirdlight/runtime';

/** How far (CSS px of the view) the pointer moves from its press before a drag starts. */
export const UI_DRAG_THRESHOLD_PX = 6;

/** A widget as the drag sees it: its document (by identity), ids and state. */
export interface DragSpot {
  readonly view: object;
  readonly doc: string;
  readonly widget: string;
  readonly index?: number;
  /** The dragged or target record itself (two spots of one record are one widget). */
  readonly rec: object;
  readonly usable: () => boolean;
}

/** A ghost following the pointer (view px). */
export interface DragGhost {
  move(x: number, y: number): void;
  remove(): void;
}

export interface UiDragDeps {
  /** The draggable widget at (x, y) in fractions of the view, the topmost hit or around it (null: none). */
  readonly sourceAt: (x: number, y: number) => DragSpot | null;
  /** The drop target there, the topmost hit or around it (null: none). */
  readonly targetAt: (x: number, y: number) => DragSpot | null;
  /** A ghost of the source, grabbed at (x, y) view px (null: this page draws none). */
  readonly ghost: (source: DragSpot, x: number, y: number) => DragGhost | null;
  readonly queue: (event: UiEventRecord) => unknown;
  readonly viewport: () => { width: number; height: number };
  /** Listen on the page while a real pointer drags (absent: a page without pointer events). */
  readonly listenPage?: (type: string, fn: (e: unknown) => void) => () => void;
}

interface Drag {
  readonly source: DragSpot;
  readonly x: number;
  readonly y: number;
  started: boolean;
  ghost: DragGhost | null;
  unlisten: (() => void) | null;
}

const where = (s: DragSpot): { widget: string; index?: number } => ({ widget: s.widget, ...(s.index !== undefined ? { index: s.index } : {}) });

export class UiDrag {
  private drag: Drag | null = null;
  /** A drag ran since the last press: the click that ends it is no click. */
  private dragged = false;

  constructor(private readonly deps: UiDragDeps) {}

  /** A press at (x, y) (fractions of the view); `physical`: a real pointer (the page's moves and release follow). */
  press(x: number, y: number, physical = false): void {
    this.end();
    this.dragged = false;
    const source = this.deps.sourceAt(x, y);
    if (source === null || !source.usable()) return;
    const drag: Drag = { source, x, y, started: false, ghost: null, unlisten: null };
    this.drag = drag;
    const listen = this.deps.listenPage;
    if (physical && listen !== undefined) {
      const at = (e: unknown): [number, number] => {
        const vp = this.deps.viewport();
        const p = e as { clientX?: number; clientY?: number };
        return [(p.clientX ?? 0) / vp.width, (p.clientY ?? 0) / vp.height];
      };
      const offMove = listen('pointermove', (e) => this.move(...at(e)));
      const offUp = listen('pointerup', (e) => this.release(...at(e)));
      const offCancel = listen('pointercancel', () => this.release(Number.NaN, Number.NaN));
      drag.unlisten = () => {
        offMove();
        offUp();
        offCancel();
      };
    }
  }

  /** The pointer moved (fractions of the view): past the threshold the drag starts; nothing is sent after that. */
  move(x: number, y: number): void {
    const d = this.drag;
    if (d === null) return;
    const vp = this.deps.viewport();
    const px = x * vp.width;
    const py = y * vp.height;
    if (!d.started) {
      if (Math.hypot(px - d.x * vp.width, py - d.y * vp.height) < UI_DRAG_THRESHOLD_PX) return;
      if (!d.source.usable()) {
        this.end();
        return;
      }
      d.started = true;
      this.dragged = true;
      this.deps.queue({ kind: 'dragstart', doc: d.source.doc, name: '', ...where(d.source) });
      d.ghost = this.deps.ghost(d.source, d.x * vp.width, d.y * vp.height);
    }
    d.ghost?.move(px, py);
  }

  /** The press let go at (x, y) (NaN: the browser cancelled it): a started drag drops or is cancelled. */
  release(x: number, y: number): void {
    const d = this.drag;
    if (d === null) return;
    if (!d.started) {
      this.end();
      return;
    }
    this.end();
    const src = d.source;
    // A document that left took its drag with it.
    if (!src.usable()) return;
    const target = Number.isFinite(x) && Number.isFinite(y) ? this.deps.targetAt(x, y) : null;
    if (target !== null && target.view === src.view && target.rec !== src.rec && target.usable()) {
      this.deps.queue({ kind: 'drop', doc: target.doc, name: '', ...where(target), from: where(src) });
    } else this.deps.queue({ kind: 'dragcancel', doc: src.doc, name: '', ...where(src) });
  }

  /** A real pointer's press on a draggable element (its left button): the page's moves and release follow it. */
  pressPage(e: unknown): void {
    const p = e as { clientX?: number; clientY?: number; button?: number; preventDefault?: () => void };
    if (p.button !== undefined && p.button !== 0) return;
    // The keyboard focus stays on the game surface, as a press on a button keeps it.
    p.preventDefault?.();
    const vp = this.deps.viewport();
    this.press((p.clientX ?? 0) / vp.width, (p.clientY ?? 0) / vp.height, true);
  }

  /** The click ending a press is no click when a drag ran since that press. */
  swallowsClick(): boolean {
    return this.dragged;
  }

  /** Each host frame: a drag's release and the click it would make have passed (they come in one task). */
  frame(): void {
    if (this.drag === null) this.dragged = false;
  }

  /** A drag is under way (past its threshold). */
  get active(): boolean {
    return this.drag?.started === true;
  }

  /** Drop the drag without an event (the layer goes away). */
  end(): void {
    const d = this.drag;
    this.drag = null;
    d?.unlisten?.();
    d?.ghost?.remove();
  }
}
