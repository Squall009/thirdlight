/**
 * The sheet editor's page as it is drawn: the picture without smoothing, its
 * frames, what is chosen, dragged and proposed, and where the chosen figure
 * stands.
 *
 * Browser-only (a canvas).
 */
import type { SpriteFrameRow } from '@thirdlight/project-model';

import type { Rect } from '../../session/sprite-cut';
import { GRIPS, gripPlace, rectOfRow, toCanvas, type PageView } from '../../session/sprite-page-view';
import { pivotOnPage } from '../../session/sprite-sheet-edit';
import type { PageImage } from './page-image';

export interface PageDrawing {
  readonly view: PageView;
  readonly size: readonly [number, number];
  readonly image: PageImage | null;
  readonly frames: readonly SpriteFrameRow[];
  readonly pivot: readonly [number, number] | undefined;
  readonly chosen: ReadonlySet<string>;
  /** Frames too close to another for a compressed image. */
  readonly marked: ReadonlySet<string>;
  /** The frame the preview shows now. */
  readonly playing: string | null;
  readonly hovered: string | null;
  /** The frames a cut would make, instead of those there are. */
  readonly proposed: readonly SpriteFrameRow[] | null;
  /** A rectangle being drawn, or chosen by. */
  readonly band: Rect | null;
  /** Device pixels a CSS pixel. */
  readonly scale: number;
}

const colour = (style: CSSStyleDeclaration, name: string, or: string): string => style.getPropertyValue(name).trim() || or;

/** Two greys in squares, as wide on any display: what is clear shows them. */
function chequer(ctx: CanvasRenderingContext2D, [x, y, w, h]: readonly number[], square: number): void {
  ctx.fillStyle = '#23272f';
  ctx.fillRect(x!, y!, w!, h!);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x!, y!, w!, h!);
  ctx.clip();
  ctx.fillStyle = '#2c313b';
  const from = (v: number): number => Math.max(0, Math.floor(-v / square));
  for (let j = from(y!); j * square < h! && y! + j * square < ctx.canvas.height; j++) {
    for (let i = from(x!) - (from(x!) % 2) + (j % 2); i * square < w! && x! + i * square < ctx.canvas.width; i += 2) ctx.fillRect(x! + i * square, y! + j * square, square, square);
  }
  ctx.restore();
}

export function drawPage(ctx: CanvasRenderingContext2D, d: PageDrawing): void {
  const { canvas } = ctx;
  const style = getComputedStyle(canvas);
  const [text, select, warn, dim] = [colour(style, '--text', '#e6e9ef'), colour(style, '--select', '#4c9ffe'), colour(style, '--warn', '#e0a030'), 'rgba(255,255,255,.35)'];
  const line = Math.max(1, Math.round(d.scale));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const [x, y] = toCanvas(d.view, [0, 0]);
  const [w, h] = [d.size[0] * d.view.zoom, d.size[1] * d.view.zoom];
  chequer(ctx, [x, y, w, h], 8 * line);
  if (d.image !== null) {
    ctx.imageSmoothingEnabled = d.view.zoom < 1;
    ctx.drawImage(d.image.canvas, x, y, w, h);
  }
  ctx.lineWidth = line;
  const outline = (r: Rect, stroke: string, fill?: string): void => {
    const [rx, ry] = toCanvas(d.view, [r.x, r.y]);
    const [rw, rh] = [r.w * d.view.zoom, r.h * d.view.zoom];
    if (fill !== undefined) {
      ctx.fillStyle = fill;
      ctx.fillRect(rx, ry, rw, rh);
    }
    ctx.strokeStyle = stroke;
    // Inside the frame's own edge, so that neighbours' lines lie side by side.
    ctx.strokeRect(rx + line / 2, ry + line / 2, Math.max(0, rw - line), Math.max(0, rh - line));
  };
  outline({ x: 0, y: 0, w: d.size[0], h: d.size[1] }, 'rgba(255,255,255,.15)');
  if (d.proposed !== null) {
    for (const f of d.proposed) outline(rectOfRow(f), select);
    return;
  }
  for (const f of d.frames) if (!d.chosen.has(f[0])) outline(rectOfRow(f), d.marked.has(f[0]) ? warn : f[0] === d.playing ? text : dim, f[0] === d.playing ? 'rgba(255,255,255,.08)' : undefined);
  for (const f of d.frames) if (d.chosen.has(f[0])) outline(rectOfRow(f), select, 'rgba(76,159,254,.14)');
  if (d.band !== null) outline(d.band, text);
  const named = d.frames.filter((f) => f[0] === d.hovered || (d.chosen.size === 1 && d.chosen.has(f[0])));
  ctx.font = `${11 * d.scale}px system-ui, sans-serif`;
  ctx.textBaseline = 'bottom';
  for (const f of named) {
    const [nx, ny] = toCanvas(d.view, [f[2], f[3]]);
    const pad = 3 * d.scale;
    const at = Math.max(14 * d.scale, ny - 2 * line);
    ctx.fillStyle = 'rgba(13,15,19,.85)';
    ctx.fillRect(nx, at - 14 * d.scale, ctx.measureText(f[0]).width + 2 * pad, 14 * d.scale);
    ctx.fillStyle = text;
    ctx.fillText(f[0], nx + pad, at - d.scale);
  }
  for (const f of d.frames) {
    if (!d.chosen.has(f[0])) continue;
    pivotMark(ctx, toCanvas(d.view, pivotOnPage(f, d.pivot)), d.scale, warn);
    if (d.chosen.size !== 1) continue;
    for (const g of GRIPS) {
      const [gx, gy] = gripPlace(d.view, rectOfRow(f), g);
      const s = 3 * line;
      ctx.fillStyle = select;
      ctx.fillRect(Math.round(gx) - s, Math.round(gy) - s, 2 * s, 2 * s);
    }
  }
}

/** Where a figure stands: a ring with a cross in it. */
function pivotMark(ctx: CanvasRenderingContext2D, [x, y]: readonly [number, number], scale: number, stroke: string): void {
  const r = 5 * scale;
  for (const [colour, width] of [['rgba(13,15,19,.9)', 4 * scale], [stroke, 1.5 * scale]] as const) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.moveTo(x - 2 * r, y);
    ctx.lineTo(x + 2 * r, y);
    ctx.moveTo(x, y - 2 * r);
    ctx.lineTo(x, y + 2 * r);
    ctx.stroke();
  }
}
