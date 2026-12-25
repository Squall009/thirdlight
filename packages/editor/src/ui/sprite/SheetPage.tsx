/**
 * A sheet's page with its frames, worked on with the pointer:
 *
 * - click a frame to choose it (Ctrl: one more or one less; Shift: one more),
 *   drag over the page to choose what the drag touches, double-click one to
 *   put it into the animation;
 * - drag a chosen frame to move those chosen, a grip to change its edges, the
 *   mark at its feet to say where the figure stands;
 * - with "Draw a frame" pressed the next drag is a new frame;
 * - the wheel zooms, the middle button or Space with a drag moves the page.
 *
 * With the page in focus: arrows move the chosen frames by a pixel (Shift: by
 * eight), Delete removes them, Ctrl+A chooses all, Escape none, F shows the
 * whole page. Every gesture is told once, when it ends.
 *
 * Browser-only (React, a canvas).
 */
import { useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import type { SpriteFrameRow } from '@thirdlight/project-model';

import type { Rect } from '../../session/sprite-cut';
import { dragGrip, fitPage, frameAt, framesIn, gripAt, moveWithin, panPage, rectBetween, rectOfRow, toCanvas, toPage, zoomPage, type Grip, type PageView } from '../../session/sprite-page-view';
import { pivotFromPage, pivotOnPage, placeFrame, withPivot } from '../../session/sprite-sheet-edit';
import { drawPage } from './draw-page';
import type { PageImageState } from './page-image';

type Place = readonly [number, number];

export interface SheetPageProps {
  readonly size: Place;
  readonly image: PageImageState;
  /** The page's frames. */
  readonly frames: readonly SpriteFrameRow[];
  /** The sheet's own pivot. */
  readonly pivot: Place | undefined;
  readonly chosen: ReadonlySet<string>;
  readonly marked: ReadonlySet<string>;
  readonly playing: string | null;
  readonly proposed: readonly SpriteFrameRow[] | null;
  /** The next drag draws a frame. */
  readonly drawing: boolean;
  readonly onChoose: (ids: ReadonlySet<string>) => void;
  readonly onOpen: (id: string) => void;
  /** Frames that stand elsewhere, are cut otherwise or have another pivot (`pivot`: the sheet's own was dragged); whether that was taken. */
  readonly onPlace: (rows: readonly SpriteFrameRow[], pivot?: Place) => Promise<boolean>;
  readonly onDraw: (r: Rect) => void;
  readonly onDelete: () => void;
}

/** A press is a drag once the pointer has gone this far, CSS pixels. */
const DRAG_FROM = 3;
/** How near a grip or a pivot's mark the pointer takes it, CSS pixels. */
const REACH = 7;
/** Wheel units one zoom takes: a mouse's notch is a hundred, a touch pad sends many small ones. */
const WHEEL_STEP = 60;

type Gesture =
  | { readonly kind: 'pan'; readonly view: PageView }
  | { readonly kind: 'band' | 'draw' }
  | { readonly kind: 'move'; readonly rows: readonly SpriteFrameRow[] }
  | { readonly kind: 'grip'; readonly row: SpriteFrameRow; readonly grip: Grip }
  | { readonly kind: 'pivot'; readonly row: SpriteFrameRow };

interface Drag {
  readonly what: Gesture;
  readonly from: Place;
  /** The pointer has moved far enough to mean it. */
  moved: boolean;
  /** Pressed with a key that adds to what is chosen. */
  readonly adds: boolean;
}

/** What a drag has made so far, drawn instead of what is stored until the sheet has it. */
interface Pending {
  readonly rows?: readonly SpriteFrameRow[];
  readonly pivot?: Place;
  readonly band?: Rect;
}

/** A canvas as many device pixels large as it is shown, and that size. */
function useCanvasSize(ref: RefObject<HTMLCanvasElement | null>): { readonly w: number; readonly h: number; readonly scale: number } {
  const [size, setSize] = useState({ w: 0, h: 0, scale: 1 });
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (canvas === null) return undefined;
    const read = (): void => {
      const scale = window.devicePixelRatio || 1;
      const next = { w: Math.round(canvas.clientWidth * scale), h: Math.round(canvas.clientHeight * scale), scale };
      setSize((s) => (s.w === next.w && s.h === next.h && s.scale === next.scale ? s : next));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(canvas);
    return () => watch.disconnect();
  }, [ref]);
  return size;
}

export function SheetPage(p: SheetPageProps): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvas = useCanvasSize(canvasRef);
  const [view, setView] = useState<PageView | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const drag = useRef<Drag | null>(null);
  const space = useRef(false);
  const [width, height] = p.size;
  // The whole page, once there is a canvas to put it in, and when it is another page's size.
  const fitted = useRef('');
  useLayoutEffect(() => {
    if (canvas.w === 0 || canvas.h === 0 || fitted.current === `${width}x${height}`) return;
    fitted.current = `${width}x${height}`;
    setView(fitPage([width, height], [canvas.w, canvas.h]));
  }, [canvas, width, height]);
  // The sheet says otherwise now: what was dragged is in it, or was refused.
  useEffect(() => setPending(null), [p.frames, p.pivot]);

  const image = typeof p.image === 'string' ? null : p.image;
  const replaced = new Map((pending?.rows ?? []).map((r) => [r[0], r] as const));
  const frames = replaced.size === 0 ? p.frames : p.frames.map((f) => replaced.get(f[0]) ?? f);
  const pivot = pending?.pivot ?? p.pivot;
  useLayoutEffect(() => {
    const el = canvasRef.current;
    const ctx = el?.getContext('2d');
    if (el === null || ctx === null || ctx === undefined || view === null) return;
    if (el.width !== canvas.w || el.height !== canvas.h) [el.width, el.height] = [canvas.w, canvas.h];
    drawPage(ctx, { view, size: [width, height], image, frames, pivot, chosen: p.chosen, marked: p.marked, playing: p.playing, hovered, proposed: p.proposed, band: pending?.band ?? null, scale: canvas.scale });
  });

  const placeOf = (e: { clientX: number; clientY: number }): Place => {
    const box = canvasRef.current!.getBoundingClientRect();
    return [(e.clientX - box.left) * canvas.scale, (e.clientY - box.top) * canvas.scale];
  };
  const wheel = useRef(0);
  useEffect(() => {
    const el = canvasRef.current;
    if (el === null) return undefined;
    // A listener of its own: React's cannot keep the panel round it from scrolling.
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      wheel.current += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : WHEEL_STEP);
      const steps = Math.trunc(wheel.current / WHEEL_STEP);
      if (steps === 0) return;
      wheel.current -= steps * WHEEL_STEP;
      const box = el.getBoundingClientRect();
      const at: Place = [(e.clientX - box.left) * canvas.scale, (e.clientY - box.top) * canvas.scale];
      setView((v) => (v === null ? v : zoomPage(v, -Math.sign(steps), at)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [canvas.scale]);

  const rowOf = (id: string): SpriteFrameRow | undefined => p.frames.find((f) => f[0] === id);
  const single = p.chosen.size === 1 ? rowOf([...p.chosen][0]!) : undefined;
  /** What a press at `at` would take hold of. */
  const gestureAt = (at: Place, button: number): Gesture => {
    if (button === 1 || space.current) return { kind: 'pan', view: view! };
    if (p.proposed !== null) return { kind: 'pan', view: view! };
    if (p.drawing) return { kind: 'draw' };
    const reach = REACH * canvas.scale;
    if (single !== undefined) {
      const mark = toCanvas(view!, pivotOnPage(single, p.pivot));
      if (Math.hypot(mark[0] - at[0], mark[1] - at[1]) <= reach) return { kind: 'pivot', row: single };
      const grip = gripAt(view!, rectOfRow(single), at, reach);
      if (grip !== null) return { kind: 'grip', row: single, grip };
    }
    const under = frameAt(p.frames, toPage(view!, at));
    return under !== null && p.chosen.has(under[0]) ? { kind: 'move', rows: p.frames.filter((f) => p.chosen.has(f[0])) } : { kind: 'band' };
  };

  /** What the drag from `from` to `to` makes of what it holds. */
  const made = (what: Gesture, from: Place, to: Place): Pending | null => {
    const [a, b] = [toPage(view!, from), toPage(view!, to)];
    const by: Place = [b[0] - a[0], b[1] - a[1]];
    if (what.kind === 'move') {
      const [dx, dy] = moveWithin(what.rows.map(rectOfRow), by, p.size);
      return { rows: what.rows.map((r) => placeFrame(r, { x: r[2] + dx, y: r[3] + dy, w: r[4], h: r[5] }, p.size)) };
    }
    if (what.kind === 'grip') return { rows: [placeFrame(what.row, dragGrip(rectOfRow(what.row), what.grip, by), p.size)] };
    if (what.kind === 'pivot') {
      const at = pivotFromPage(what.row, ...b);
      return what.row.length === 12 ? { rows: [withPivot(what.row, at)] } : { pivot: at };
    }
    return what.kind === 'pan' ? null : { band: rectBetween(a, b, p.size) };
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>): void => {
    if (view === null || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = placeOf(e);
    drag.current = { what: gestureAt(from, e.button), from, moved: false, adds: e.ctrlKey || e.metaKey || e.shiftKey };
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>): void => {
    if (view === null) return;
    const at = placeOf(e);
    const d = drag.current;
    if (d === null) {
      setHovered(frameAt(p.frames, toPage(view, at))?.[0] ?? null);
      return;
    }
    if (!d.moved && Math.hypot(at[0] - d.from[0], at[1] - d.from[1]) < DRAG_FROM * canvas.scale) return;
    d.moved = true;
    if (d.what.kind === 'pan') setView(panPage(d.what.view, [at[0] - d.from[0], at[1] - d.from[1]]));
    else setPending(made(d.what, d.from, at));
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (d === null || view === null) return;
    const at = placeOf(e);
    if (!d.moved) {
      if (e.button !== 0 || d.what.kind === 'pan' || p.drawing) return;
      const under = frameAt(p.frames, toPage(view, at))?.[0];
      const next = new Set(d.adds ? p.chosen : []);
      if (under !== undefined && !((e.ctrlKey || e.metaKey) && next.delete(under))) next.add(under);
      p.onChoose(next);
      return;
    }
    const end = made(d.what, d.from, at);
    if (end?.band !== undefined) {
      setPending(null);
      if (d.what.kind === 'draw') p.onDraw(end.band);
      else p.onChoose(new Set([...(d.adds ? p.chosen : []), ...framesIn(p.frames, end.band)]));
    } else if (end !== null) {
      setPending(end);
      void p.onPlace(end.rows ?? [], end.pivot).then((taken) => {
        if (!taken) setPending(null);
      });
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>): void => {
    const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, Place>)[e.key];
    if (e.key === ' ') space.current = true;
    else if (e.key === 'Delete' || e.key === 'Backspace') p.onDelete();
    else if (e.key === 'Escape') p.onChoose(new Set());
    else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) p.onChoose(new Set(p.frames.map((f) => f[0])));
    else if (e.key === 'f' && !e.ctrlKey && !e.metaKey) setView(fitPage(p.size, [canvas.w, canvas.h]));
    else if (by !== undefined) {
      const rows = p.frames.filter((f) => p.chosen.has(f[0]));
      const step = e.shiftKey ? 8 : 1;
      const [dx, dy] = rows.length === 0 ? [0, 0] : moveWithin(rows.map(rectOfRow), [by[0] * step, by[1] * step], p.size);
      if (dx !== 0 || dy !== 0) void p.onPlace(rows.map((r) => placeFrame(r, { x: r[2] + dx, y: r[3] + dy, w: r[4], h: r[5] }, p.size)));
    } else return;
    // The rest of the editor has keys of its own for these.
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="tl-sheet-page">
      <canvas
        ref={canvasRef}
        className={`tl-sheet-page__canvas${p.drawing ? ' is-drawing' : ''}`}
        tabIndex={0}
        role="img"
        aria-label="page of the sprite sheet"
        data-frames={frames.length}
        data-chosen={[...p.chosen].join(' ')}
        data-view={view === null ? '' : `${view.zoom} ${view.x} ${view.y}`}
        data-image={typeof p.image === 'string' ? p.image : 'shown'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHovered(null)}
        onDoubleClick={(e) => {
          const under = view === null ? null : frameAt(p.frames, toPage(view, placeOf(e)));
          if (under !== null && p.proposed === null) p.onOpen(under[0]);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => {
          if (e.key === ' ') space.current = false;
        }}
        onBlur={() => (space.current = false)}
      />
      {p.image === 'missing' && <p className="tl-sheet-page__note">This page's image is not in the project. Its frames stay: choose another image for the page.</p>}
      <div className="tl-sheet-page__zoom">
        <button type="button" className="tl-btn tl-btn--small" aria-label="zoom out" onClick={() => setView((v) => (v === null ? v : zoomPage(v, -1, [canvas.w / 2, canvas.h / 2])))}>
          −
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label="show the whole page" title="Show the whole page (F)" onClick={() => setView(fitPage(p.size, [canvas.w, canvas.h]))}>
          {view === null ? '' : `${Math.round(view.zoom * 100)} %`}
        </button>
        <button type="button" className="tl-btn tl-btn--small" aria-label="zoom in" onClick={() => setView((v) => (v === null ? v : zoomPage(v, 1, [canvas.w / 2, canvas.h / 2])))}>
          +
        </button>
      </div>
    </div>
  );
}
