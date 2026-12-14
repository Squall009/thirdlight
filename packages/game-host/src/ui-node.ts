/**
 * The DOM surface the UI layer and its parts write, and the small writes they share (a real element has every member;
 * a headless page degrades on the optional ones).
 */
import type { HostDomNode } from './dom';
import type { CssProp } from './ui-css';
import type { NavRect } from './ui-nav';

export interface UiNode extends HostDomNode {
  style?: { setProperty?(k: string, v: string): void; removeProperty?(k: string): void; cssText?: string; [k: string]: unknown };
  removeAttribute?(name: string): void;
  getBoundingClientRect?(): NavRect;
  focus?(): void;
  blur?(): void;
  value?: string;
  animate?(keyframes: Record<string, string | number>[], options: Record<string, unknown>): { cancel(): void; finished?: Promise<unknown> };
}

export function setProp(el: UiNode, k: string, v: string | null): void {
  const st = el.style;
  if (st === undefined) return;
  if (typeof st.setProperty === 'function') {
    if (v === null) st.removeProperty?.(k);
    else st.setProperty(k, v);
  } else st[k] = v ?? '';
}
export function setProps(el: UiNode, props: readonly CssProp[]): void {
  for (const [k, v] of props) setProp(el, k, v);
}
export function classes(el: UiNode, list: readonly string[]): void {
  el.setAttribute?.('class', list.filter((c) => c !== '').join(' '));
}
export function toggleClass(el: UiNode, cls: string, on: boolean): void {
  const cur = ((el as { getAttribute?(n: string): string | null }).getAttribute?.('class') ?? (el as unknown as { attrs?: Record<string, string> }).attrs?.['class'] ?? '').split(/\s+/).filter((c) => c !== '');
  const has = cur.includes(cls);
  if (has === on) return;
  classes(el, on ? [...cur, cls] : cur.filter((c) => c !== cls));
}
