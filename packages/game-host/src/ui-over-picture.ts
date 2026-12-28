/** Whether a document of the interface lets nothing be seen of the picture it is drawn over: a loading screen. */
import type { UiStyle, UiWidget } from '@thirdlight/runtime';

import { boxOf } from './ui-clip';
import type { UiNode } from './ui-node';

/** What of an element's look is asked of the browser. */
interface DrawnStyle {
  readonly opacity: string;
  readonly filter: string;
  readonly visibility: string;
}

/** `#rrggbb`, or with an alpha nothing shows through. */
const isSolid = (colour: string): boolean => colour.length === 7 || /ff$/i.test(colour);

/** Whether a widget's own background, else its last named style's that has one, is a solid colour. */
export function solidBackground(w: UiWidget, styleNamed: (name: string) => UiStyle | undefined): boolean {
  const names = w.style === undefined ? [] : Array.isArray(w.style) ? w.style : [w.style];
  const colour = w.css?.background ?? names.reduce<string | undefined>((c, n) => styleNamed(n)?.background ?? c, undefined);
  return colour !== undefined && isSolid(colour);
}

/**
 * Whether the first of `els`, an element in the others, lies over all of `layer`, and none of them is see-through as the
 * browser draws it now (a fade that plays, an opacity). Where nothing can be told (a page without a layout): false.
 */
export function liesOverAll(layer: UiNode, els: readonly UiNode[]): boolean {
  const drawn = (globalThis as { getComputedStyle?: (el: unknown) => DrawnStyle }).getComputedStyle;
  const view = boxOf(layer);
  const box = boxOf(els[0]!);
  if (drawn === undefined || view === null || box === null) return false;
  if (box[0] > view[0] + 0.5 || box[1] > view[1] + 0.5 || box[2] < view[2] - 0.5 || box[3] < view[3] - 0.5) return false;
  return els.every((el) => {
    const s = drawn(el);
    return Number(s.opacity) >= 1 && (s.filter === '' || s.filter === 'none') && s.visibility !== 'hidden';
  });
}
