/**
 * A small page model with layout for the UI layer's pointer, clip and scroll tests: every element flows in a column
 * (its height its own `height` style, else its children's sum; hidden by `display: none`), is cut by nothing and
 * scrolls by `scrollTop` (`scrollHeight` its children's sum, `clientHeight` its own height). Enough to place a
 * stack or a list of fixed-size widgets the way a browser does, without one.
 */
type Any = any;
type Handler = (e: Any) => void;

export const VIEW = { width: 1280, height: 720 };

export class LayoutPage {
  activeElement: LayoutEl | null = null;
  readonly body: LayoutEl = new LayoutEl(this, 'body');
  createElement(tag: string): LayoutEl {
    return new LayoutEl(this, tag);
  }
}

export class LayoutEl {
  textContent = '';
  value = '';
  tabIndex = -1;
  scrollTop = 0;
  scrollLeft = 0;
  children: LayoutEl[] = [];
  parent: LayoutEl | null = null;
  attrs: Record<string, string> = {};
  style: Record<string, unknown> = {};
  private readonly listeners = new Map<string, Handler[]>();
  constructor(
    private readonly page: LayoutPage,
    readonly tag: string,
  ) {}
  appendChild(c: LayoutEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: LayoutEl): void {
    this.appendChild(c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
    for (let n = this.page.activeElement; n !== null; n = n.parent) if (n === this) this.page.activeElement = this.page.body;
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string): void {
    delete this.attrs[k];
  }
  addEventListener(t: string, h: Handler): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]);
  }
  removeEventListener(t: string, h: Handler): void {
    this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h));
  }
  dispatch(type: string, extra: Record<string, unknown> = {}): void {
    for (const h of [...(this.listeners.get(type) ?? [])]) h({ type, target: this, preventDefault() {}, ...extra });
  }
  dispatchEvent(e: { type: string }): boolean {
    this.dispatch(e.type);
    return true;
  }
  focus(): void {
    const prev = this.page.activeElement;
    if (prev === this) return;
    this.page.activeElement = this;
    if (prev !== null && prev !== this.page.body) prev.dispatch('blur', { relatedTarget: this });
    this.dispatch('focus', { relatedTarget: prev });
  }
  blur(): void {
    if (this.page.activeElement !== this) return;
    this.page.activeElement = this.page.body;
    this.dispatch('blur', { relatedTarget: null });
  }
  /** A copy of the element and its children (attributes, styles and text; no listeners). */
  cloneNode(deep = false): LayoutEl {
    const c = new LayoutEl(this.page, this.tag);
    c.attrs = { ...this.attrs };
    c.style = { ...this.style };
    c.textContent = this.textContent;
    if (deep) for (const k of this.children) c.appendChild(k.cloneNode(true));
    return c;
  }
  all(): LayoutEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  private shown(): boolean {
    return this.style['display'] !== 'none';
  }
  private px(k: string): number | null {
    const v = this.style[k];
    return typeof v === 'string' && v.endsWith('px') ? Number.parseFloat(v) : null;
  }
  /** The children's heights in flow. */
  get scrollHeight(): number {
    return this.children.reduce((s, c) => s + c.height(), 0);
  }
  get clientHeight(): number {
    return this.height();
  }
  get scrollWidth(): number {
    return this.width();
  }
  get clientWidth(): number {
    return this.width();
  }
  height(): number {
    if (!this.shown() || this.tag === 'style') return 0;
    return this.px('height') ?? this.scrollHeight;
  }
  width(): number {
    return this.px('width') ?? this.parent?.width() ?? VIEW.width;
  }
  /** Placed in its parent's column, moved by the parent's scroll. */
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    const p = this.parent;
    let top = 0;
    let left = 0;
    if (p !== null) {
      const at = p.getBoundingClientRect();
      left = at.left;
      top = at.top - p.scrollTop;
      for (const s of p.children) {
        if (s === this) break;
        top += s.height();
      }
    }
    return { left, top, width: this.shown() ? this.width() : 0, height: this.height() };
  }
}

/** The element of a widget (`index`: in that list item). */
export function widgetEl(root: LayoutEl, id: string, index?: number): LayoutEl {
  return root.all().find((e) => e.attrs['data-widget'] === id && (index === undefined || e.attrs['data-index'] === String(index)))!;
}
