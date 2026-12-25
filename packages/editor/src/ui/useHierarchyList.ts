/**
 * The Hierarchy's list: which rows are closed, which are drawn, and where the
 * list is scrolled to.
 *
 * - What is closed (an object's children, a scene's tree) is kept per project
 *   in this browser, never in the project.
 * - The object chosen last is shown wherever it was chosen (the Scene view,
 *   the find box): what it is closed under opens and the list scrolls to its
 *   row, once for each choice, so what is closed or scrolled away afterwards
 *   stays so.
 * - A long list is windowed: only the rows in view (and some beyond each
 *   edge) are in the DOM, between two spacers, so a project with thousands of
 *   objects scrolls, selects and renames as fast as a small one. Rows have a
 *   fixed height in that mode. A short list (the common case) draws every row.
 *
 * Browser-only (React).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

import { closedAbove, sceneKey, type TreeRow } from '../session/hierarchy';
import type { ProjectedEntity } from '../session/projection';
import { browserStorage } from '../session/browser-storage';

/** The rows and scene headers from which a list is windowed. */
const WINDOW_MIN_ROWS = 400;
/** Row and scene-header heights in the windowed list (px; the CSS of `.is-windowed` matches). */
const ROW_PX = 24;
const SCENE_PX = 28;
/** Rows drawn beyond each edge of the view. */
const OVERSCAN_ROWS = 24;

/** One line of the list: a scene's header, or an object's row. */
export type HierarchyItem<S extends { sceneId: string }> = { readonly type: 'scene'; readonly scene: S } | { readonly type: 'row'; readonly row: TreeRow };

/** What the panel is asked for from outside, once for each new one: to show an object's row, or to filter. */
export type HierarchyAsk = { readonly show: string } | { readonly filter: string };

export interface ClosedRows {
  /** The objects whose children are hidden, and the scenes (`sceneKey`) whose trees are. */
  readonly closed: ReadonlySet<string>;
  toggle(key: string): void;
  open(keys: readonly string[]): void;
}

const storageKey = (projectId: string): string => `thirdlight.hierarchy.collapsed.${projectId}`;

function readClosed(projectId: string): ReadonlySet<string> {
  try {
    const list = JSON.parse(browserStorage()?.getItem(storageKey(projectId)) ?? '[]') as unknown;
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function useClosedRows(projectId: string): ClosedRows {
  const [closed, setClosed] = useState(() => readClosed(projectId));
  useEffect(() => setClosed(readClosed(projectId)), [projectId]);
  const change = useCallback(
    (edit: (keys: Set<string>) => void) =>
      setClosed((before) => {
        const next = new Set(before);
        edit(next);
        try {
          browserStorage()?.setItem(storageKey(projectId), JSON.stringify([...next]));
        } catch {
          // Storage full: the tree still works for this page.
        }
        return next;
      }),
    [projectId],
  );
  const toggle = useCallback(
    (key: string) =>
      change((keys) => {
        if (!keys.delete(key)) keys.add(key);
      }),
    [change],
  );
  const open = useCallback((opened: readonly string[]) => change((keys) => opened.forEach((k) => keys.delete(k))), [change]);
  return useMemo(() => ({ closed, toggle, open }), [closed, toggle, open]);
}

/** The line at height `y` (`tops` ascending, one extra entry: the total height). */
function lineAt(tops: Float64Array, y: number): number {
  let lo = 0;
  let hi = tops.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

/** Scrolls so that [top, bottom] is in view: cut by an edge, up to that edge (a click on it stays on it); out of view, to the middle. */
function bringIntoView(el: HTMLElement, top: number, bottom: number): void {
  const from = el.scrollTop;
  const to = from + el.clientHeight;
  if (top >= from && bottom <= to) return;
  if (bottom <= from || top >= to) el.scrollTop = Math.max(0, (top + bottom - el.clientHeight) / 2);
  else el.scrollTop = top < from ? top : bottom - el.clientHeight;
}

/** Where a drawn row is in the list's content (null: it is not drawn). */
function drawnAt(el: HTMLElement, id: string): [number, number] | null {
  const row = el.querySelector(`[data-entity-id="${CSS.escape(id)}"]`)?.getBoundingClientRect();
  if (row === undefined) return null;
  const top = row.top - el.getBoundingClientRect().top - el.clientTop + el.scrollTop;
  return [top, top + row.height];
}

export interface HierarchyList {
  readonly listRef: RefObject<HTMLUListElement | null>;
  readonly windowed: boolean;
  /** The lines to draw, by their place in `items`. */
  readonly drawn: readonly number[];
  /** What the lines not drawn take, above and below (px). */
  readonly above: number;
  readonly below: number;
  readonly onScroll: (() => void) | undefined;
}

export function useHierarchyList<S extends { sceneId: string }>(p: {
  items: readonly HierarchyItem<S>[];
  rows: ClosedRows;
  /** The object chosen last. */
  primaryId: string | null;
  /** An object asked for from outside is shown even when it is the one chosen already. */
  ask: HierarchyAsk | null;
  get: (id: string) => ProjectedEntity | undefined;
  /** A filter is typed: what matches is listed, closed or not. */
  filtered: boolean;
  /** A row that stays drawn wherever the list is scrolled to (its name field keeps the keyboard). */
  keep: string | null;
}): HierarchyList {
  const { items, rows, primaryId, ask, get, filtered, keep } = p;
  const listRef = useRef<HTMLUListElement | null>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const windowed = items.length > WINDOW_MIN_ROWS;
  const tops = useMemo(() => {
    if (!windowed) return null;
    const t = new Float64Array(items.length + 1);
    items.forEach((it, i) => (t[i + 1] = t[i]! + (it.type === 'scene' ? SCENE_PX : ROW_PX)));
    return t;
  }, [items, windowed]);
  const placeOf = useMemo(() => new Map(items.map((it, i) => [it.type === 'row' ? it.row.id : sceneKey(it.scene.sceneId), i])), [items]);

  const measure = useCallback(() => {
    const el = listRef.current;
    if (el !== null) setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
  }, []);
  useEffect(() => {
    measure();
    if (listRef.current === null || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(listRef.current);
    return () => ro.disconnect();
  }, [measure, windowed]);

  // The row still to be shown: one that is not listed yet (just made, or left out by the filter) is shown once it is.
  const toShow = useRef<string | null>(null);
  useEffect(() => {
    toShow.current = primaryId;
  }, [primaryId]);
  useEffect(() => {
    if (ask !== null && 'show' in ask) toShow.current = ask.show;
  }, [ask]);
  useEffect(() => {
    const el = listRef.current;
    const id = toShow.current;
    if (el === null || id === null || view.height === 0) return;
    const at = placeOf.get(id);
    if (at === undefined) {
      const above = filtered ? [] : closedAbove(get, rows.closed, id);
      if (above.length > 0) rows.open(above);
      return;
    }
    const where = tops !== null ? ([tops[at]!, tops[at + 1]!] as const) : drawnAt(el, id);
    if (where === null) return;
    toShow.current = null;
    bringIntoView(el, where[0], where[1]);
    measure();
  }, [primaryId, ask, placeOf, tops, rows, filtered, get, view.height, measure]);

  return useMemo(() => {
    if (tops === null) return { listRef, windowed, drawn: items.map((_, i) => i), above: 0, below: 0, onScroll: undefined };
    const from = lineAt(tops, Math.max(0, view.top - OVERSCAN_ROWS * ROW_PX));
    const to = Math.min(items.length - 1, lineAt(tops, view.top + view.height + OVERSCAN_ROWS * ROW_PX));
    const drawn = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const kept = keep !== null ? placeOf.get(keep) : undefined;
    if (kept !== undefined && kept < from) drawn.unshift(kept);
    if (kept !== undefined && kept > to) drawn.push(kept);
    return { listRef, windowed, drawn, above: tops[from]!, below: Math.max(0, tops[items.length]! - tops[to + 1]!), onScroll: measure };
  }, [tops, windowed, items, view, keep, placeOf, measure]);
}
