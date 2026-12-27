/**
 * Where the pictures of a split screen lie on the page: a canvas each, in the parts the project's screen settings give
 * that many players, with the line between them.
 *
 * The first player's picture is the game's own canvas, which has the whole page while there is no other. The further
 * ones lie beside it, under everything the game draws over its picture (its UI, its fades). They take no clicks: the
 * pointer is the first player's.
 */
import { screenPartPx, screenPartsOf, type ResolvedPlayerScreen, type ScreenPart } from '@thirdlight/project-model';

/** A part of the page (CSS px). */
export type PagePart = ReturnType<typeof screenPartPx>;

/** A further picture on the page. */
export interface StagePicture {
  readonly canvas: HTMLCanvasElement;
  /** It has its part of the screen. Until then it waits, unseen, at the size it will have. */
  readonly placed: boolean;
}

export interface ShownPicture {
  readonly canvas: HTMLCanvasElement;
  readonly part: PagePart;
}

/** Marks what lies under the pictures and is part of none of the page's own layers (a screenshot draws it with the pictures). */
export const STAGE_ATTRIBUTE = 'data-tl-stage';

/** The quarter nobody has when three players have one each. */
const EMPTY_QUARTER = screenPartsOf({ two: 'sideBySide', three: 'quarters', four: 'quarters' }, 4)[3]!;

const at = (p: PagePart): string => `position:fixed;inset:auto;left:${p.left}px;top:${p.top}px;width:${p.width}px;height:${p.height}px;display:block;`;

export class PictureStage {
  /** The pictures seen now, the first player's first. */
  shown: readonly ShownPicture[] = [];
  /** The part of the page nobody has now (black). */
  unused: PagePart | null = null;
  /** The page's size as they were laid out. */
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

  /** A canvas for a further picture, unseen until it is laid out. */
  add(): HTMLCanvasElement {
    const canvas = this.doc.createElement('canvas');
    canvas.style.cssText = 'position:fixed;visibility:hidden;';
    this.first.after(canvas);
    return canvas;
  }

  remove(canvas: HTMLCanvasElement): void {
    canvas.remove();
    this.laid = '';
  }

  /**
   * The pictures' places for the frame to come: the first player's and those that have a part share the screen, in this
   * order. `whole`: the first one's is for everybody now, the others rest.
   */
  layOut(further: readonly StagePicture[], whole: boolean): void {
    const page = this.doc.documentElement;
    const [width, height] = [Math.max(1, page.clientWidth), Math.max(1, page.clientHeight)];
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

  /** The parts of the page that so many players have, as it was last laid out. */
  partsFor(count: number): readonly PagePart[] {
    return screenPartsOf(this.screen, count).map((p) => screenPartPx(p, this.width, this.height, this.screen.line));
  }

  dispose(): void {
    this.first.style.cssText = this.own;
    this.line.remove();
  }
}
