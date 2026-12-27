/**
 * Where the pictures of a split screen lie on the page: a canvas each, in the parts the project's screen settings give
 * that many players, with the line between them.
 *
 * The first player's picture is the game's own canvas, which has the whole page while there is no other. The further
 * ones lie beside it, under everything the game draws over its picture (its UI, its fades). They take no clicks: the
 * pointer is the first player's.
 */
import { screenPartPx, screenPartsOf, type OutlinePoint, type ResolvedPlayerScreen, type ScreenAim, type ScreenPart } from '@thirdlight/project-model';

/** A part of the page (CSS px). */
export type PagePart = ReturnType<typeof screenPartPx>;

/** A further picture on the page. */
export interface StagePicture {
  readonly canvas: HTMLCanvasElement;
  /** It has its part of the screen. Until then it waits, unseen, at the size it will have. */
  readonly placed: boolean;
  /** It was drawn often enough since it last rested to have all in it that is made over a few frames. */
  readonly warm: boolean;
}

export interface ShownPicture {
  readonly canvas: HTMLCanvasElement;
  /** The room on the page that what is seen of it takes up. */
  readonly part: PagePart;
  /** It is as large as the page and seen in part. */
  readonly cut?: PictureCut;
}

/** What is seen of a picture that is as large as the page (CSS px of the page). */
export interface PictureCut {
  readonly outline: readonly OutlinePoint[];
  /** Where the page would lie if the middle of this player's view were the middle of the page: their pointer is measured in it. */
  readonly window: PagePart;
}

/** How far the screen is split in a frame (0: one picture is for everybody), and the way from the first of two parts to the second (radians). */
export interface ScreenSplit {
  readonly open: number;
  readonly turn: number;
}

/** What lays the players' pictures out on the page. */
export interface ScreenStage {
  /** The pictures seen now, the first player's first. */
  readonly shown: readonly ShownPicture[];
  /** The page's size as they were laid out. */
  readonly width: number;
  readonly height: number;
  /** A canvas for a further picture, unseen until it is laid out. */
  add(): HTMLCanvasElement;
  remove(canvas: HTMLCanvasElement): void;
  /** The pictures' places for the frame to come: the first player's and those that have a part share the screen, in this order. */
  layOut(further: readonly StagePicture[], split: ScreenSplit): void;
  /** Where the middle of a picture's view lies in it (null: in its middle). */
  aimOf(canvas: HTMLCanvasElement): ScreenAim | null;
  /** The parts of the page that so many players have, as it was last laid out: what is each one's alone of the UI lies there. */
  partsFor(count: number): readonly PagePart[];
  /** Draws the screen as it is seen, `k` pixels for one of the page. */
  paint(g: CanvasRenderingContext2D, k: number): void;
  dispose(): void;
}

/** Marks what lies between the pictures and is part of none of the page's own layers (a screenshot draws it with the pictures). */
export const STAGE_ATTRIBUTE = 'data-tl-stage';

export const pageSizeOf = ({ documentElement: page }: Document): readonly [number, number] => [Math.max(1, page.clientWidth), Math.max(1, page.clientHeight)];

/** The quarter nobody has when three players have one each. */
const EMPTY_QUARTER = screenPartsOf({ two: 'sideBySide', three: 'quarters', four: 'quarters' }, 4)[3]!;

const at = (p: PagePart): string => `position:fixed;inset:auto;left:${p.left}px;top:${p.top}px;width:${p.width}px;height:${p.height}px;display:block;`;

export class PictureStage implements ScreenStage {
  shown: readonly ShownPicture[] = [];
  /** The part of the page nobody has now (black). */
  private unused: PagePart | null = null;
  width = 1;
  height = 1;
  private readonly doc: Document;
  /** The first canvas's own style, which gives it the whole page. */
  private readonly own: string;
  /** Under the pictures: the line between them shows of it. */
  private readonly line: HTMLElement;
  private readonly empty: HTMLElement;
  private laid = '';

  constructor(
    private readonly first: HTMLCanvasElement,
    private readonly screen: ResolvedPlayerScreen,
  ) {
    this.doc = first.ownerDocument;
    this.own = first.style.cssText;
    this.line = this.doc.createElement('div');
    this.line.setAttribute(STAGE_ATTRIBUTE, '');
    this.empty = this.doc.createElement('div');
    this.line.appendChild(this.empty);
    first.before(this.line);
  }

  add(): HTMLCanvasElement {
    const canvas = this.doc.createElement('canvas');
    canvas.style.cssText = 'position:fixed;visibility:hidden;';
    this.first.after(canvas);
    return canvas;
  }

  /** (Each picture is a screen of its own.) */
  aimOf(): null {
    return null;
  }

  remove(canvas: HTMLCanvasElement): void {
    canvas.remove();
    this.laid = '';
  }

  layOut(further: readonly StagePicture[], { open }: ScreenSplit): void {
    const [width, height] = pageSizeOf(this.doc);
    // The first one's is for everybody now, the others rest.
    const whole = open === 0;
    const key = `${width}x${height}${whole ? '=' : ':'}${further.map((p) => (p.placed ? 'x' : '-')).join('')}`;
    if (key === this.laid) return;
    this.laid = key;
    this.width = width;
    this.height = height;
    const px = (p: ScreenPart): PagePart => screenPartPx(p, width, height, this.screen.line);
    const there = whole ? [] : further.filter((p) => p.placed);
    const parts = screenPartsOf(this.screen, 1 + there.length).map(px);
    this.shown = [this.first, ...there.map((p) => p.canvas)].map((canvas, i) => ({ canvas, part: parts[i]! }));
    const split = there.length > 0;
    this.first.style.cssText = split ? `${this.own};${at(parts[0]!)}` : this.own;
    this.line.style.cssText = `position:fixed;inset:0;pointer-events:none;background:${this.screen.lineColor};${split ? '' : 'display:none;'}`;
    this.unused = there.length === 2 && this.screen.three === 'quarters' ? px(EMPTY_QUARTER) : null;
    this.empty.style.cssText = `background:#000;${this.unused !== null ? at(this.unused) : 'display:none;'}`;
    const coming = screenPartsOf(this.screen, 1 + further.length);
    further.forEach((p, i) => {
      const seen = there.indexOf(p);
      // One that rests keeps its size: it is not drawn, and has none to change for the while.
      if (seen < 0 && whole && p.placed) p.canvas.style.visibility = 'hidden';
      else p.canvas.style.cssText = `${at(seen < 0 ? px(coming[i + 1]!) : parts[seen + 1]!)}background:#000;pointer-events:none;${seen < 0 ? 'visibility:hidden;' : ''}`;
    });
  }

  partsFor(count: number): readonly PagePart[] {
    return screenPartsOf(this.screen, count).map((p) => screenPartPx(p, this.width, this.height, this.screen.line));
  }

  paint(g: CanvasRenderingContext2D, k: number): void {
    const on = (p: PagePart): [number, number, number, number] => [p.left * k, p.top * k, p.width * k, p.height * k];
    g.fillStyle = this.screen.lineColor;
    g.fillRect(0, 0, g.canvas.width, g.canvas.height);
    for (const s of this.shown) g.drawImage(s.canvas, ...on(s.part));
    g.fillStyle = '#000000';
    if (this.unused !== null) g.fillRect(...on(this.unused));
  }

  dispose(): void {
    this.first.style.cssText = this.own;
    this.line.remove();
  }
}
