/**
 * Where the pictures lie on the page of a screen that is one picture while its players are together and splits while
 * they are apart.
 *
 * Every picture is as large as the page, each with its view's middle where its player's part has its own, so while they
 * are together all of them are the one picture. The first player's is the game's own canvas and has the whole page. The
 * further ones lie over it, each cut to its player's part: the half on their side of the line across the way from one
 * player to the other, or with more than two the part a split screen gives them. The line lies over the pictures and
 * grows as the screen opens, under everything the game draws over its picture.
 */
import { aimShare, dynamicParts, screenPartPx, screenPartsOf, type DynamicPart, type OutlinePoint, type ResolvedPlayerScreen, type ScreenAim, type ScreenPart } from '@thirdlight/project-model';

import { pageSizeOf, STAGE_ATTRIBUTE, type PagePart, type ScreenSplit, type ScreenStage, type ShownPicture, type StagePicture } from './picture-stage';

/** The screen may open this far before a picture is shown that is not warm yet: further, its player would miss it. */
const OPENS_UNSEEN = 0.1;
/**
 * Less open than this the first picture is drawn whole: once the screen has closed all of it is seen, and what steadies
 * and smooths a picture over some frames has then begun on the rest of it.
 */
const FIRST_WHOLE = 0.3;

/** A piece of the line: its middle, its length and the way it is turned from upright (radians, clockwise). */
interface Bar {
  readonly x: number;
  readonly y: number;
  readonly length: number;
  readonly turned: number;
}

const tenths = (v: number): number => Math.round(v * 10) / 10;
const polygon = (outline: readonly OutlinePoint[]): string => `polygon(${outline.map(([x, y]) => `${tenths(x)}px ${tenths(y)}px`).join(',')})`;

/** The room an outline takes up. */
function roomOf(outline: readonly OutlinePoint[]): PagePart {
  const [xs, ys] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  return { left, top, width: Math.max(1, Math.max(...xs) - left), height: Math.max(1, Math.max(...ys) - top) };
}

export class JoiningStage implements ScreenStage {
  shown: readonly ShownPicture[] = [];
  width = 1;
  height = 1;
  private readonly doc: Document;
  /** Over the pictures: what nobody has of the screen, and the line. */
  private readonly over: HTMLElement;
  private readonly pieces: HTMLElement[] = [];
  private readonly aims = new Map<HTMLCanvasElement, ScreenAim>();
  /** What the page shows of the line now. */
  private line: { readonly bars: readonly Bar[]; readonly width: number; readonly unused: PagePart | null; readonly open: number } = { bars: [], width: 0, unused: null, open: 0 };
  /** Each element's style as last written. */
  private readonly styles = new Map<HTMLElement, string>();
  /** What the pictures were laid out for last. */
  private laid = '';

  constructor(
    private readonly first: HTMLCanvasElement,
    private readonly screen: ResolvedPlayerScreen,
  ) {
    this.doc = first.ownerDocument;
    this.over = this.doc.createElement('div');
    this.over.setAttribute(STAGE_ATTRIBUTE, '');
    first.after(this.over);
  }

  add(): HTMLCanvasElement {
    const canvas = this.doc.createElement('canvas');
    canvas.style.cssText = 'position:fixed;visibility:hidden;';
    this.first.after(canvas);
    this.laid = '';
    return canvas;
  }

  remove(canvas: HTMLCanvasElement): void {
    this.laid = '';
    canvas.remove();
    this.aims.delete(canvas);
    this.styles.delete(canvas);
  }

  aimOf(canvas: HTMLCanvasElement): ScreenAim | null {
    return this.aims.get(canvas) ?? null;
  }

  layOut(further: readonly StagePicture[], split: ScreenSplit): void {
    const [width, height] = pageSizeOf(this.doc);
    // (Which way a line lies that nobody sees changes nothing.)
    const laid = [width, height, split.open, split.open > 0 ? split.turn : 0, ...further.map((p) => (p.placed ? (p.warm ? 2 : 1) : 0))].join(' ');
    if (laid === this.laid) return;
    this.laid = laid;
    [this.width, this.height] = [width, height];
    const there = further.filter((p) => p.placed);
    const partsOf = (count: number): readonly DynamicPart[] => dynamicParts(this.screen, count, split.turn, width, height);
    const [parts, coming] = [partsOf(1 + there.length), partsOf(1 + further.length)];
    const open = there.length > 0 && there.every((p) => p.warm || split.open > OPENS_UNSEEN) ? split.open : 0;
    /** How a player's picture is aimed, and drawn (`cut`: no more of it than its part). */
    const aimed = ({ aim, outline }: DynamicPart, cut: boolean): ScreenAim => ({ ...aimShare(aim, split.open), ...(cut ? { seen: outline.map(([x, y]) => [x / width, y / height] as const) } : {}) });
    this.aims.set(this.first, aimed(parts[0]!, open > FIRST_WHOLE));
    further.forEach((p, i) => {
      const at = there.indexOf(p) + 1;
      const part = at > 0 ? parts[at]! : coming[i + 1]!;
      this.aims.set(p.canvas, aimed(part, split.open > 0));
      const seen = at > 0 && open > 0;
      this.style(p.canvas, `position:fixed;inset:auto;left:0px;top:0px;width:${width}px;height:${height}px;display:block;pointer-events:none;${seen ? `clip-path:${polygon(part.outline)};` : 'visibility:hidden;'}`);
    });
    const pictures = [this.first, ...(open > 0 ? there.map((p) => p.canvas) : [])];
    this.shown = pictures.map((canvas, i) => {
      const { outline } = (open > 0 ? parts : partsOf(1))[i]!;
      const aim = this.aims.get(canvas)!;
      return { canvas, part: roomOf(outline), cut: { outline, window: { left: aim.x * width, top: 0 - aim.y * height, width, height } } };
    });
    this.draw(open, 1 + there.length, split.turn);
  }

  partsFor(count: number): readonly PagePart[] {
    return screenPartsOf(this.screen, count).map((p) => screenPartPx(p, this.width, this.height, this.screen.line));
  }

  paint(g: CanvasRenderingContext2D, k: number): void {
    const { width, height } = g.canvas;
    this.shown.forEach(({ canvas, cut }, i) => {
      g.save();
      if (i > 0) {
        g.beginPath();
        cut!.outline.forEach(([x, y], n) => (n === 0 ? g.moveTo(x * k, y * k) : g.lineTo(x * k, y * k)));
        g.closePath();
        g.clip();
      }
      g.drawImage(canvas, 0, 0, width, height);
      g.restore();
    });
    const { bars, width: line, unused, open } = this.line;
    if (unused !== null) {
      g.fillStyle = `rgba(0,0,0,${open})`;
      g.fillRect(unused.left * k, unused.top * k, unused.width * k, unused.height * k);
    }
    g.fillStyle = this.screen.lineColor;
    for (const b of bars) {
      g.save();
      g.translate(b.x * k, b.y * k);
      g.rotate(b.turned);
      g.fillRect((-line / 2) * k, (-b.length / 2) * k, line * k, b.length * k);
      g.restore();
    }
  }

  dispose(): void {
    this.over.remove();
  }

  /** The line between so many parts, and what is left over of the screen, as far as it is open. */
  private draw(open: number, count: number, turn: number): void {
    const { screen, width: w, height: h } = this;
    const line = screen.line * open;
    const bars: Bar[] = [];
    const unused = open > 0 && count === 3 && screen.three === 'quarters' ? screenPartPx({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, w, h, 0) : null;
    if (open > 0 && line > 0) {
      if (count === 2) bars.push({ x: w / 2, y: h / 2, length: Math.hypot(w, h), turned: -turn });
      else for (const p of [...screenPartsOf(screen, count).slice(1), ...(unused !== null ? [{ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }] : [])]) bars.push(...bordersOf(p, w, h, line));
    }
    this.line = { bars, width: line, unused, open };
    this.style(this.over, `position:fixed;inset:0;overflow:hidden;pointer-events:none;${open > 0 ? '' : 'display:none;'}`);
    const looks = [
      ...(unused !== null ? [`left:${unused.left}px;top:${unused.top}px;width:${unused.width}px;height:${unused.height}px;background:#000;opacity:${tenths(open * 100) / 100};`] : []),
      ...bars.map((b) => `left:${tenths(b.x - line / 2)}px;top:${tenths(b.y - b.length / 2)}px;width:${tenths(line)}px;height:${tenths(b.length)}px;background:${screen.lineColor};transform:rotate(${Math.round(b.turned * 1e4) / 1e4}rad);`),
    ];
    while (this.pieces.length < looks.length) {
      const piece = this.doc.createElement('div');
      this.over.appendChild(piece);
      this.pieces.push(piece);
    }
    this.pieces.forEach((piece, i) => this.style(piece, looks[i] === undefined ? 'display:none;' : `position:absolute;${looks[i]}`));
  }

  private style(node: HTMLElement, css: string): void {
    if (this.styles.get(node) === css) return;
    this.styles.set(node, css);
    node.style.cssText = css;
  }
}

/** The pieces of the line along a part's left and upper edge, where another part lies beyond it. */
function bordersOf(p: ScreenPart, width: number, height: number, line: number): Bar[] {
  const [x, y, w, h] = [p.x * width, p.y * height, p.width * width, p.height * height];
  return [
    ...(p.x > 0 ? [{ x, y: y + h / 2, length: h + line, turned: 0 }] : []),
    ...(p.y > 0 ? [{ x: x + w / 2, y, length: w + line, turned: Math.PI / 2 }] : []),
  ];
}
