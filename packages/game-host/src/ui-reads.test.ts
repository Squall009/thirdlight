/**
 * The UI layer's partial refresh: an output that sets a few values visits only the widgets that read them, and what
 * the page then shows is what a layer refreshed whole shows, whatever was set, removed, hidden, listed or renamed.
 */
import { applyUiOutputToModel, type UiDocument, type UiOutput } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { createUiLayer } from './ui-layer';
import { UiReads, type UiReader } from './ui-reads';

class El {
  children: El[] = [];
  attrs: Record<string, string> = {};
  props = new Map<string, string>();
  classes = new Set<string>();
  textContent = '';
  value = '';
  parent: El | null = null;
  style = { setProperty: (k: string, v: string) => void this.props.set(k, v), removeProperty: (k: string) => void this.props.delete(k), getPropertyValue: (k: string) => this.props.get(k) ?? '' };
  classList = {
    add: (...n: string[]) => n.forEach((x) => x !== '' && this.classes.add(x)),
    remove: (...n: string[]) => n.forEach((x) => this.classes.delete(x)),
    contains: (n: string) => this.classes.has(n),
    toggle: (n: string, on?: boolean) => void ((on ?? !this.classes.has(n)) ? this.classes.add(n) : this.classes.delete(n)),
  };
  constructor(readonly tag: string) {}
  appendChild(c: El): void {
    this.insertBefore(c, null);
  }
  insertBefore(c: El, ref: El | null): void {
    c.remove();
    c.parent = this;
    this.children.splice(ref === null ? this.children.length : this.children.indexOf(ref), 0, c);
  }
  remove(): void {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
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
  addEventListener(): void {}
  removeEventListener(): void {}
  /** What the page shows of it. */
  get shown(): unknown {
    return [this.tag, this.textContent, this.value, { ...this.attrs }, [...this.props].sort(), [...this.classes].sort(), this.children.map((c) => c.shown)];
  }
}

const DOC: UiDocument = {
  uiDocumentId: 'game',
  name: 'Game',
  root: {
    type: 'panel',
    children: [
      { type: 'text', text: 'HP {hud.hp} of {hud.max}' },
      { type: 'bar', value: { bind: 'hud.hp' }, max: { bind: 'hud.max' } },
      { type: 'text', content: { bind: 'hud.note' }, visible: { bind: '!hud.quiet' } },
      {
        type: 'panel',
        visible: { bind: 'bag.open' },
        children: [
          { type: 'text', text: '{bag.title}' },
          {
            type: 'list',
            items: { bind: 'bag.rows' },
            itemKey: 'id',
            template: { type: 'panel', children: [{ type: 'text', text: '{$index}: {$item.name} for {hud.hp}' }, { type: 'list', items: { bind: '$item.tags' }, template: { type: 'text', text: '{$item}' } }] },
          },
        ],
      },
    ],
  },
};

function layer() {
  const root = new El('div');
  const l = createUiLayer({
    dom: { createElement: (t: string) => new El(t), document: { fonts: { add: () => undefined } } } as never,
    container: root as never,
    documents: [DOC],
    readArtifact: async () => new ArrayBuffer(0),
    queueEvent: () => undefined,
    engineAction: () => undefined,
    viewport: () => ({ width: 800, height: 450 }),
  });
  return { root, apply: (o: Partial<UiOutput>): void => l.applyOutput({ set: [], commands: [], ...o }), frame: (): void => l.frame() };
}

describe('the UI layer\'s partial refresh', () => {
  it('shows what a layer built from the same values shows, over many outputs', () => {
    let seed = 11;
    const rnd = (n: number): number => (seed = (seed * 16807) % 2147483647) % n;
    const row = (): unknown => ({ id: rnd(6), name: `n${rnd(9)}`, tags: Array.from({ length: rnd(3) }, () => `t${rnd(5)}`) });
    const edits: (() => readonly [string] | readonly [string, unknown])[] = [
      () => ['hud.hp', rnd(100)],
      () => ['hud.max', 100 + rnd(3)],
      () => ['hud.note', `[b]note[/b] ${rnd(5)}`],
      () => ['hud.note'],
      () => ['hud.quiet', rnd(2) === 1],
      () => ['hud', { hp: rnd(100), max: 50, note: 'all', quiet: false }],
      () => ['bag.open', rnd(2) === 1],
      () => ['bag.title', `bag ${rnd(4)}`],
      () => ['bag.rows', Array.from({ length: rnd(5) }, row)],
      () => ['bag'],
      () => ['unread.value', rnd(9)],
    ];
    const s = layer();
    s.apply({ shown: [{ doc: 'game', modal: false, layer: 0 }] });
    s.frame();
    let model: Record<string, unknown> = {};
    for (let i = 0; i < 300; i += 1) {
      const out: UiOutput = { set: Array.from({ length: 1 + rnd(3) }, () => edits[rnd(edits.length)]!()), commands: [] };
      model = applyUiOutputToModel(model, out);
      s.apply(out);
      s.frame();
      if (i % 5 !== 0) continue;
      const whole = layer();
      whole.apply({ reset: true, set: Object.entries(model) });
      whole.apply({ shown: [{ doc: 'game', modal: false, layer: 0 }] });
      whole.frame();
      // Hidden panels too: a widget is up to date before it shows.
      expect(texts(s.root), `after output ${i}`).toEqual(texts(whole.root));
    }
  });

  it('reads no other widget\'s value for one that changed', () => {
    const s = layer();
    const reads: string[] = [];
    const watched = (of: string, v: Record<string, unknown>): unknown =>
      Object.defineProperties({}, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, { enumerable: true, get: () => (reads.push(`${of}.${k}`), x) }])));
    s.apply({ set: [['hud', { hp: 5, max: 10, note: '', quiet: false }], ['bag', watched('bag', { open: true, title: 'Bag', rows: [] })]] });
    s.apply({ shown: [{ doc: 'game', modal: false, layer: 0 }] });
    s.frame();
    expect(new Set(reads)).toEqual(new Set(['bag.open', 'bag.title', 'bag.rows']));
    reads.length = 0;
    s.apply({ set: [['hud.hp', 6]] });
    s.frame();
    // The bag's panel is read (it lies above a list's items that show the hp), its title and the note are not.
    expect(reads.filter((r) => r !== 'bag.open')).toEqual([]);
    s.apply({ set: [['unread', 1]] });
    s.frame();
    expect(reads.filter((r) => r !== 'bag.open')).toEqual([]);
  });

  it('a value reaches the readers of what it holds and of what holds it, and no reader of a name it only begins', () => {
    const reads = new UiReads();
    const top: UiReader = {};
    const a: UiReader = { parent: top };
    const b: UiReader = { parent: top };
    reads.note('hud.hp', a);
    reads.note('hud.hpMax', b);
    expect(reads.stale).toBe(false);
    reads.set('hud.hp.now');
    expect([reads.touches(top), reads.touches(a), reads.touches(b), reads.isStale('hud.hp')]).toEqual([true, true, false, true]);
    reads.settled();
    expect([reads.stale, reads.touches(top)]).toEqual([false, false]);
    reads.set('hud');
    expect([reads.touches(a), reads.touches(b)]).toEqual([true, true]);
    reads.settled();
    // A path first read after it was set once is reached the next time.
    reads.set('bag.open');
    reads.note('bag.open', b);
    expect(reads.touches(b)).toBe(false);
    reads.set('bag.open');
    expect([reads.touches(b), reads.touches(a), reads.touches(top)]).toEqual([true, false, true]);
  });
});

/** What the page shows below `root`, without the documents' generated names. */
function texts(root: El): unknown {
  return JSON.parse(JSON.stringify(root.shown).replace(/tl-ui\d+[\w-]*|ui\d+[\w-]*/g, 'ui'));
}
