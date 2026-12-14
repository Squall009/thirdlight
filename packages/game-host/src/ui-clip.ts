/**
 * Clipping and scrolling of the UI layer's containers: a clipped box (`clip`) hides what lies outside it, so the
 * pointer's hit list and the observed rectangles are cut to it (a scrolled-out button is neither clicked nor seen);
 * a clipped stack or list scrolls natively (`overflow: hidden` with `scrollTop`/`scrollLeft`, never a transform), to
 * its bound `scroll` held inside the content, counted from the end with `stickToEnd`. Focus moved into a scrolled
 * box nudges it just enough to show the focused child, and the nudge holds until the bound value changes. There is
 * no wheel scrolling: scripts own the position.
 */
import type { UiWidget } from '@thirdlight/runtime';
import type { NavRect } from './ui-nav';
import type { UiNode } from './ui-node';

/** A box in view px: left, top, right, bottom. */
export type ClipBox = readonly [number, number, number, number];

/** The widget record shape the walks read (the UI layer's records have it). */
export interface ClipRec {
  readonly w: UiWidget;
  readonly el: UiNode;
  readonly kids: readonly ClipRec[];
  readonly items?: readonly ClipRec[] | undefined;
  readonly visible: boolean;
  /** A scrolling box's state (absent: not a scrolling box). */
  scroller?: ScrollState;
}

/** A clipped stack or list's scroll state. */
export interface ScrollState {
  /** The bound value last applied (null: none yet). */
  bound: number | null;
  /** Focus moved a child into view: the position stays until the bound value changes. */
  nudged: boolean;
}

/** Where a box lies in view px (null: not laid out). */
export function boxOf(el: UiNode): ClipBox | null {
  const b = el.getBoundingClientRect?.();
  if (b === undefined || !(b.width > 0) || !(b.height > 0)) return null;
  return [b.left, b.top, b.left + b.width, b.top + b.height];
}

/** The part of `box` inside `clip` (null: none of it). */
export function cutBox(box: ClipBox | null, clip: ClipBox | null): ClipBox | null {
  if (box === null || clip === null) return box;
  const out: ClipBox = [Math.max(box[0], clip[0]), Math.max(box[1], clip[1]), Math.min(box[2], clip[2]), Math.min(box[3], clip[3])];
  return out[2] > out[0] && out[3] > out[1] ? out : null;
}

/** A box as [x, y, w, h] in fractions of the view (rounded as observations report them). */
export function viewRect(box: ClipBox, vp: { width: number; height: number }): [number, number, number, number] {
  const q = (n: number): number => Math.round(n * 1e4) / 1e4;
  return [q(box[0] / vp.width), q(box[1] / vp.height), q((box[2] - box[0]) / vp.width), q((box[3] - box[1]) / vp.height)];
}

/**
 * Walk the shown records in document order with each one's clip (the box its clipped ancestors leave it, null: no
 * clip). `outside` is true when a clipped ancestor leaves nothing of the record: it is neither hit nor observed. A
 * world-anchored widget is placed in the document's own box, outside its parent's clip.
 */
export function walkClipped<R extends ClipRec>(top: R | null, fn: (r: R, clip: ClipBox | null, outside: boolean) => void): void {
  const go = (r: R, clip: ClipBox | null, outside: boolean): void => {
    if (!r.visible) return;
    const own = r.w.worldAnchor !== undefined ? { clip: null, outside: false } : { clip, outside };
    fn(r, own.clip, own.outside);
    let inner = own.clip;
    let gone = own.outside;
    if (r.w.clip === true && !gone) {
      inner = cutBox(boxOf(r.el), own.clip);
      gone = inner === null;
    }
    for (const k of r.kids) go(k as R, inner, gone);
    for (const k of r.items ?? []) go(k as R, inner, gone);
  };
  if (top !== null) go(top, null, false);
}

/** The widget scrolls along y (a column, a grid list) or x (a row). */
const scrollsY = (w: UiWidget): boolean => w.direction !== 'row';

/** A widget of this kind keeps a scroll state (a clipped stack or list). */
export function isScroller(w: UiWidget): boolean {
  return w.clip === true && (w.type === 'stack' || w.type === 'list');
}

interface ScrollEl extends UiNode {
  scrollTop?: number;
  scrollLeft?: number;
  scrollHeight?: number;
  scrollWidth?: number;
  clientHeight?: number;
  clientWidth?: number;
}

/** How far the box can scroll along its axis (layout px; 0 in a page without layout). */
function scrollRange(el: ScrollEl, y: boolean): number {
  const full = y ? el.scrollHeight : el.scrollWidth;
  const shown = y ? el.clientHeight : el.clientWidth;
  return typeof full === 'number' && typeof shown === 'number' ? Math.max(0, full - shown) : 0;
}

/**
 * Apply a scrolling box's bound value (each frame): a changed value ends a nudge; without a nudge the position
 * follows the value held inside the content (with `stickToEnd`, back from the end, so a log stays at its newest line
 * as lines arrive). Only a changed position is written.
 */
export function applyScroll(r: ClipRec, value: unknown): void {
  const st = (r.scroller ??= { bound: null, nudged: false });
  const v = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
  // The first value read keeps a nudge made as the document opened (its first focus stays in view).
  if (st.bound !== v) {
    if (st.bound !== null) st.nudged = false;
    st.bound = v;
  }
  if (st.nudged) return;
  const el = r.el as ScrollEl;
  const y = scrollsY(r.w);
  const range = scrollRange(el, y);
  const at = Math.min(range, r.w.stickToEnd === true ? range - v : v);
  const pos = Math.max(0, Math.round(at));
  if ((y ? el.scrollTop : el.scrollLeft) === pos) return;
  if (y) el.scrollTop = pos;
  else el.scrollLeft = pos;
}

/**
 * Scroll each scrolling box among `chain` (innermost first) just enough to show `child`'s box (`scale`: view px
 * per layout px); a box that moved holds its position until its bound value changes.
 */
export function nudgeIntoView(chain: readonly ClipRec[], child: UiNode, scale: number): void {
  for (const r of chain) {
    if (!isScroller(r.w)) continue;
    const outer = boxOf(r.el);
    const inner = child.getBoundingClientRect?.() as NavRect | undefined;
    if (outer === null || inner === undefined) continue;
    const y = scrollsY(r.w);
    const lo = y ? inner.top : inner.left;
    const hi = lo + (y ? inner.height : inner.width);
    const [olo, ohi] = y ? [outer[1], outer[3]] : [outer[0], outer[2]];
    // The start first when the child is larger than the box.
    const delta = lo < olo ? lo - olo : hi > ohi ? Math.min(hi - ohi, lo - olo) : 0;
    if (delta === 0) continue;
    const el = r.el as ScrollEl;
    const now = (y ? el.scrollTop : el.scrollLeft) ?? 0;
    const pos = Math.max(0, Math.min(scrollRange(el, y), Math.round(now + delta / Math.max(1e-6, scale))));
    if (pos === now) continue;
    if (y) el.scrollTop = pos;
    else el.scrollLeft = pos;
    (r.scroller ??= { bound: null, nudged: false }).nudged = true;
  }
}

/**
 * The records of a view that take the pointer (`takes`, shown), numbered in document order over every record (the
 * number is a hit target's key: stable while the tree is), each with the box its clipped ancestors leave it in view
 * px (null: nothing of it, or not laid out; `boxes` false: not measured).
 */
export function pointerRecs<R extends ClipRec>(top: R | null, takes: (r: R) => boolean, boxes: boolean): { rec: R; n: number; box: ClipBox | null }[] {
  const out: { rec: R; n: number; box: ClipBox | null }[] = [];
  let n = 0;
  const go = (r: R, shown: boolean, clip: ClipBox | null, outside: boolean): void => {
    const vis = shown && r.visible;
    const anchored = r.w.worldAnchor !== undefined;
    let inner = anchored ? null : clip;
    let gone = anchored ? false : outside;
    if (vis && takes(r)) out.push({ rec: r, n, box: boxes && !gone ? cutBox(boxOf(r.el), inner) : null });
    n += 1;
    if (vis && boxes && r.w.clip === true && !gone) {
      inner = cutBox(boxOf(r.el), inner);
      gone = inner === null;
    }
    for (const k of r.kids) go(k as R, vis, inner, gone);
    for (const k of r.items ?? []) go(k as R, vis, inner, gone);
  };
  if (top !== null) go(top, true, null, false);
  return out;
}
