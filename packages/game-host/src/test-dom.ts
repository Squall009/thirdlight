/**
 * A page's elements for the tests of what the host draws over the game: a tree with attributes, styles, texts and
 * listeners. It lays nothing out: an element is where a test puts it (`lieAt`).
 */
export class El {
  children: El[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  textContent = '';
  value = '';
  parent: El | null = null;
  listeners = new Map<string, ((e?: unknown) => void)[]>();
  constructor(readonly tag: string) {}
  appendChild(c: El): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: El, ref: El | null): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    const at = ref === null ? -1 : this.children.indexOf(ref);
    if (at < 0) this.children.push(c);
    else this.children.splice(at, 0, c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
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
  addEventListener(t: string, h: (e?: unknown) => void): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]);
  }
  removeEventListener(t: string, h: (e?: unknown) => void): void {
    this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h));
  }
  fire(t: string, e: object = {}): void {
    for (const h of this.listeners.get(t) ?? []) h({ preventDefault() {}, ...e });
  }
  all(): El[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  text(): string {
    return this.textContent + this.children.map((c) => c.text()).join('');
  }
}

export const fakeDom = { createElement: (t: string) => new El(t) };

export const elementsOf = (root: El, pred: (e: El) => boolean): El[] => root.all().filter(pred);

/** The element of a document's widget. */
export const widgetOf = (root: El, id: string): El => elementsOf(root, (e) => e.attrs['data-widget'] === id)[0]!;

/** Put an element somewhere on the page (px). */
export function lieAt(el: El, left: number, top: number, width: number, height: number): void {
  Object.assign(el, { getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
}
