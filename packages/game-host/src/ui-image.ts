/**
 * How the UI layer draws a texture into an element: an image widget (stretched, fitted, tinted through a mask or
 * 9-sliced) and an icon of rich text (the whole image, or a region of it cut out by its rect).
 */
import type { UiWidget } from '@thirdlight/runtime';
import { setProp, setProps, type UiNode } from './ui-node';

const fitSize = (fit: UiWidget['fit']): string => (fit === 'contain' ? 'contain' : fit === 'cover' ? 'cover' : '100% 100%');

/** Draw an image widget's texture (`url`; null: none, the element's image is cleared). */
export function drawImageWidget(el: UiNode, w: UiWidget, url: string | null): void {
  if (url === null) {
    setProp(el, 'background-image', null);
    setProp(el, 'border-image', null);
    return;
  }
  const u = `url("${url}")`;
  if (w.slice !== undefined) {
    const [t, r, b, l] = w.slice;
    setProps(el, [['border-style', 'solid'], ['border-width', `${t}px ${r}px ${b}px ${l}px`], ['border-image', `${u} ${t} ${r} ${b} ${l} fill / ${t}px ${r}px ${b}px ${l}px stretch`]]);
  } else if (w.tint !== undefined) {
    const fit = fitSize(w.fit);
    setProps(el, [['background-color', w.tint], ['mask-image', u], ['-webkit-mask-image', u], ['mask-size', fit], ['-webkit-mask-size', fit], ['mask-repeat', 'no-repeat'], ['-webkit-mask-repeat', 'no-repeat'], ['mask-position', 'center'], ['-webkit-mask-position', 'center']]);
  } else {
    setProps(el, [['background-image', u], ['background-size', fitSize(w.fit)], ['background-repeat', 'no-repeat'], ['background-position', 'center']]);
  }
}

/** Draw a rich-text icon: its texture, cut to `rect` (image px) at one em wide once the image's natural size is known. */
export function drawIcon(span: UiNode, url: string, rect: readonly number[] | undefined, natural: { readonly w: number; readonly h: number } | undefined): void {
  setProp(span, 'background-image', `url("${url}")`);
  if (rect !== undefined && natural !== undefined && natural.w > 0 && rect[2]! > 0) {
    const k = 1 / rect[2]!;
    setProps(span, [['width', '1em'], ['height', `${rect[3]! * k}em`], ['background-size', `${natural.w * k}em ${natural.h * k}em`], ['background-position', `${-rect[0]! * k}em ${-rect[1]! * k}em`]]);
  }
}
