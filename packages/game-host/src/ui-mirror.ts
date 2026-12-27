/**
 * Each player's HUD at the edge of the screen next to them: a document that is
 * `mirror` hangs, in a part at the right of the screen, from the right what it
 * says hangs from the left, and in a part at the bottom from the bottom what
 * it says hangs from the top. A HUD made for the top left corner is so in
 * everybody's own corner, and nothing of it lies in the middle of a picture
 * that several players share.
 *
 * Only where things hang changes: a stack, a text or a panel with a size of
 * its own is the same on the other side.
 */
import type { UiWidget } from '@thirdlight/runtime';

import type { ClipBox } from './ui-clip';
import { STRAIGHT, placementProps, rotationOrigin, type Turned } from './ui-css';
import { setProp, setProps, type UiNode } from './ui-node';

/** How a document that is `mirror` lies in a part of the screen (null: all of it): turned where the part's middle is past the screen's. */
export function turnedIn(part: ClipBox | null, page: { readonly width: number; readonly height: number }): Turned {
  if (part === null) return STRAIGHT;
  const past = (from: number, to: number, all: number): boolean => from + to > all + 1;
  return [past(part[0], part[2], page.width), past(part[1], part[3], page.height)];
}

interface Hanging {
  readonly w: UiWidget;
  readonly el: UiNode;
  readonly kids: Hanging[];
  turned?: Turned;
  offsetKey?: string;
}

/** Hang a document's panel and what is in it from the sides `to` says; `moved` places what reads its offset from a value. */
export function turn<R extends Hanging>(rec: R, to: Turned, moved: (rec: R) => void): void {
  const { w, el } = rec;
  if (w.worldAnchor !== undefined) return;
  rec.turned = to;
  delete rec.offsetKey;
  for (const side of ['left', 'top', 'right', 'bottom']) setProp(el, side, null);
  setProps(el, placementProps(w, false, to));
  if (w.rotation !== undefined) setProp(el, 'transform-origin', rotationOrigin(w, false, to));
  moved(rec);
  if (w.type !== 'panel') return;
  // A panel with a size is a piece of its own. One without is only what the pieces hang in.
  const [width, height] = w.size ?? [null, null];
  const inside: Turned = [to[0] && width === null, to[1] && height === null];
  for (const k of rec.kids) turn(k as R, inside, moved);
}
