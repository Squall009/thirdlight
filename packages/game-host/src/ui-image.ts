/**
 * How the UI layer draws a texture into an element: an image widget (stretched, fitted, tinted through a mask,
 * 9-sliced, or one region of it) and an icon of rich text (the whole image, or a region of it). A region is drawn
 * by the one rule both share: the texture scaled so the region fills the box it is drawn in.
 */
import type { UiImageRect, UiWidget } from '@thirdlight/runtime';
import type { CssProp } from './ui-css';
import { classes, setProp, setProps, type UiNode } from './ui-node';

/** An image's natural size in px (0 while it is not known yet). */
export interface ImageSize {
  readonly w: number;
  readonly h: number;
}

const fitSize = (fit: UiWidget['fit']): string => (fit === 'contain' ? 'contain' : fit === 'cover' ? 'cover' : '100% 100%');

/** The background placement that shows exactly `rect` of an image of `natural` size across the whole box (in % of the box). */
export function regionBackground(rect: Readonly<UiImageRect>, natural: ImageSize): CssProp[] {
  const [x, y, w, h] = rect;
  // A percentage position p aligns the image's p with the box's p: offset = (box - image) · p, which is −x scaled when p = x / (natural − w).
  const at = (pos: number, size: number, full: number): string => `${full === size ? 0 : (pos / (full - size)) * 100}%`;
  return [
    ['background-size', `${(natural.w / w) * 100}% ${(natural.h / h) * 100}%`],
    ['background-position', `${at(x, w, natural.w)} ${at(y, h, natural.h)}`],
    ['background-repeat', 'no-repeat'],
  ];
}

/** The box a region is drawn in inside its widget (CSS lengths, the widget a size container): the whole box, or the region's aspect fitted in it. */
function regionBox(fit: UiWidget['fit'], rect: Readonly<UiImageRect>): CssProp[] {
  const a = rect[2] / rect[3];
  if (fit !== 'contain' && fit !== 'cover') return [['width', '100%'], ['height', '100%']];
  const pick = fit === 'contain' ? 'min' : 'max';
  return [['width', `${pick}(100cqw, calc(100cqh * ${a}))`], ['height', `${pick}(100cqh, calc(100cqw / ${a}))`]];
}

/** What an image widget draws: its texture (null: nothing), and the region of it (null: the whole texture). */
export interface ImageDraw {
  readonly url: string | null;
  readonly region: { readonly rect: Readonly<UiImageRect>; readonly natural: ImageSize } | null;
}

/**
 * Draw an image widget. A region is drawn by a child box (returned; kept by the caller and given back next time) in
 * the widget's centre, so `contain` and `cover` take the region's aspect; without one the widget's own background
 * draws the texture.
 */
export function drawImageWidget(el: UiNode, w: UiWidget, draw: ImageDraw, regionEl: UiNode | undefined, make: () => UiNode): UiNode | undefined {
  const { url, region } = draw;
  if (region === null || url === null) {
    regionEl?.remove();
    regionEl = undefined;
    setProp(el, 'container-type', null);
    setProp(el, 'overflow', null);
  }
  if (url === null) {
    setProp(el, 'background-image', null);
    setProp(el, 'border-image', null);
    return undefined;
  }
  const u = `url("${url}")`;
  if (region !== null) {
    setProp(el, 'background-image', null);
    setProps(el, [['container-type', 'size'], ['overflow', 'hidden']]);
    const box = regionEl ?? make();
    if (regionEl === undefined) {
      classes(box, ['tl-ui-image__region']);
      el.appendChild(box);
    }
    setProps(box, [['position', 'absolute'], ['inset', '0'], ['margin', 'auto'], ['pointer-events', 'none'], ...regionBox(w.fit, region.rect), ['background-image', u], ...regionBackground(region.rect, region.natural)]);
    return box;
  }
  if (w.slice !== undefined) {
    const [t, r, b, l] = w.slice;
    setProps(el, [['border-style', 'solid'], ['border-width', `${t}px ${r}px ${b}px ${l}px`], ['border-image', `${u} ${t} ${r} ${b} ${l} fill / ${t}px ${r}px ${b}px ${l}px stretch`]]);
  } else if (w.tint !== undefined) {
    const fit = fitSize(w.fit);
    setProps(el, [['background-color', w.tint], ['mask-image', u], ['-webkit-mask-image', u], ['mask-size', fit], ['-webkit-mask-size', fit], ['mask-repeat', 'no-repeat'], ['-webkit-mask-repeat', 'no-repeat'], ['mask-position', 'center'], ['-webkit-mask-position', 'center']]);
  } else {
    setProps(el, [['background-image', u], ['background-size', fitSize(w.fit)], ['background-repeat', 'no-repeat'], ['background-position', 'center']]);
  }
  return undefined;
}

/** Draw a rich-text icon: its texture, cut to `rect` (image px) one em wide once the image's natural size is known. */
export function drawIcon(span: UiNode, url: string, rect: Readonly<UiImageRect> | undefined, natural: ImageSize | undefined): void {
  setProp(span, 'background-image', `url("${url}")`);
  if (rect !== undefined && natural !== undefined && natural.w > 0) {
    setProps(span, [['width', '1em'], ['height', `${rect[3] / rect[2]}em`], ...regionBackground(rect, natural)]);
  }
}
