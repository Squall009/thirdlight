/**
 * The game host's project UI layer on a small fake DOM: rich
 * text parsing, spatial navigation, bindings (text, bar, list, visibility),
 * UI events and engine actions from buttons, keyboard focus navigation,
 * action-map switching, host screen documents and world anchors.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { UiDocument, UiEventRecord, UiOutput } from '@thirdlight/runtime';
import { El, elementsOf as find, fakeDom, lieAt, widgetOf as widget } from './test-dom';
import { createUiLayer } from './ui-layer';
import { orderPick, spatialPick } from './ui-nav';
import { parseRichText, uiValueText } from './ui-text';
import { regionBackground } from './ui-image';
import { placementProps, rotationOrigin, scaleBox, slicedImageProps, styleDeclarations, tweenKeyframes } from './ui-css';

const DOC: UiDocument = {
  uiDocumentId: 'shop',
  name: 'Shop',
  modal: true,
  actionMap: 'ui',
  styles: { btn: { background: '#223344', focus: { background: '#445566' } } },
  onCancel: { do: 'hide', doc: 'shop' },
  root: {
    type: 'stack',
    direction: 'column',
    children: [
      { id: 'title', type: 'text', text: '[b]Gold[/b]: {wallet.gold}' },
      { id: 'hp', type: 'bar', value: { bind: 'player.hp' }, max: { bind: 'player.max' } },
      { id: 'buy', type: 'button', text: 'Buy', style: 'btn', onClick: { do: 'event', name: 'buy', value: 5 } },
      { id: 'secret', type: 'button', text: 'Secret', visible: { bind: 'flags.secret' } },
      { id: 'costs', type: 'stack', direction: 'row', visible: { bind: 'flags.secret' }, children: [{ type: 'text', text: 'Costs' }, { type: 'text', text: '5' }] },
      { id: 'goods', type: 'list', items: { bind: 'goods' }, template: { id: 'good', type: 'button', text: '{$item.name}', onClick: { do: 'event', name: 'pick', value: { bind: '$index' } } } },
      { id: 'resume', type: 'button', text: 'Resume', onClick: { do: 'engine', action: 'resume' } },
    ],
  },
};
const HUD: UiDocument = { uiDocumentId: 'hud', name: 'HUD', root: { type: 'panel', children: [{ id: 'tag', type: 'text', text: 'Hi', worldAnchor: { entity: 'npc-1', clamp: true, margin: 10 } }] } };

function layer(documents: readonly UiDocument[] = [DOC, HUD]) {
  const container = new El('div');
  const events: UiEventRecord[] = [];
  const engine: string[] = [];
  const maps: (readonly string[] | null)[] = [];
  const l = createUiLayer({
    dom: fakeDom as never,
    container: container as never,
    documents,
    readArtifact: async () => new ArrayBuffer(0),
    queueEvent: (e) => events.push(e),
    engineAction: (a) => engine.push(a.action),
    setActiveMaps: (m) => maps.push(m),
    viewport: () => ({ width: 1000, height: 500 }),
  });
  const apply = (o: Partial<UiOutput>) => l.applyOutput({ set: [], commands: [], ...o });
  return { l, container, events, engine, maps, apply };
}

describe('rich text, navigation and CSS helpers (pure)', () => {
  it('parses markup, placeholders and icons; unknown tags stay text', () => {
    expect(parseRichText('a [b]bold {x.y}[/b] [icon=star] [[ [nope]')).toEqual([
      { t: 'text', text: 'a ', style: {} },
      { t: 'text', text: 'bold ', style: { bold: true } },
      { t: 'value', path: 'x.y', style: { bold: true } },
      { t: 'text', text: ' ', style: {} },
      { t: 'icon', name: 'star', style: {} },
      { t: 'text', text: ' [ [nope]', style: {} },
    ]);
    expect(parseRichText('[color=#ff0000]r[/color]')[0]).toEqual({ t: 'text', text: 'r', style: { color: '#ff0000' } });
    expect(uiValueText(1 / 3)).toBe('0.3333');
    expect(uiValueText(null)).toBe('');
  });
  it('picks the nearest widget in a direction, preferring straight ahead; order fallback wraps', () => {
    const r = (left: number, top: number) => ({ left, top, width: 10, height: 10 });
    const cands = [r(0, 0), r(0, 50), r(40, 20), r(100, 0)];
    expect(spatialPick(cands[0]!, cands, 'down', 0)).toBe(1);
    expect(spatialPick(cands[0]!, cands, 'right', 0)).toBe(2);
    expect(spatialPick(cands[0]!, cands, 'up', 0)).toBe(-1);
    expect(orderPick(3, 2, 'down')).toBe(0);
    expect(orderPick(3, 0, 'up')).toBe(2);
  });
  it('places by anchor, pivot and offset; stretches with margins; tweens as keyframes', () => {
    expect(placementProps({ type: 'text', anchor: [1, 0], offset: [-10, 8], size: [100, null] }, false)).toEqual([
      ['position', 'absolute'], ['left', 'calc(100% + -10px)'], ['width', '100px'], ['top', 'calc(0% + 8px)'], ['transform', 'translate(-100%, 0%)'],
    ]);
    expect(placementProps({ type: 'panel', stretch: 'both', margin: [1, 2, 3, 4] }, false)).toContainEqual(['right', '3px']);
    expect(tweenKeyframes({ kind: 'stamp', duration: 0.3 }).keyframes[0]).toEqual({ scale: '1.8', opacity: 0 });
    expect(tweenKeyframes({ kind: 'slide', duration: 1, direction: 'left', distance: 20 }).keyframes).toEqual([{ translate: '-20px 0px' }, { translate: '0px 0px' }]);
  });
});

describe('a document over the picture', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The document shown alone, its outermost widget over the whole view unless told otherwise. */
  const hides = (doc: Partial<UiDocument>, box: readonly [number, number, number, number] = [0, 0, 1000, 500], drawn: Record<string, string> = {}): boolean => {
    vi.stubGlobal('getComputedStyle', (el: El) => ({ opacity: '1', filter: 'none', visibility: 'visible', ...(el.attrs['data-widget'] === 'all' ? drawn : {}) }));
    const { l, container, apply } = layer([{ uiDocumentId: 'loading', name: 'Loading', root: { id: 'all', type: 'panel', stretch: 'both', style: 'dark' }, styles: { dark: { background: '#101018' }, glass: { background: '#10101880' } }, ...doc }]);
    apply({ shown: [{ doc: 'loading', layer: 0, modal: false }] });
    l.frame();
    const root = container.children[0]!;
    lieAt(root, 0, 0, 1000, 500);
    lieAt(widget(root, 'all'), ...box);
    const before = l.hidesPicture();
    apply({ shown: [] });
    l.frame();
    expect(l.hidesPicture(), 'gone').toBe(false);
    return before;
  };
  const panel = { id: 'all', type: 'panel', stretch: 'both' } as const;

  it('hides it where it lies over all of it in a solid colour, as it is drawn now', () => {
    expect(hides({})).toBe(true);
    expect(hides({ root: { ...panel, css: { background: '#000000ff' } } })).toBe(true);
  });

  it('does not where something of the picture can be seen beside it or through it', () => {
    expect(hides({}, [0, 0, 1000, 400])).toBe(false);
    expect(hides({}, [10, 0, 990, 500])).toBe(false);
    expect(hides({ root: panel })).toBe(false);
    expect(hides({ root: { ...panel, style: 'glass' } })).toBe(false);
    expect(hides({ root: { ...panel, style: ['dark', 'glass'] } })).toBe(false);
    // It fades in, or out.
    expect(hides({}, undefined, { opacity: '0.7' })).toBe(false);
    expect(hides({}, undefined, { visibility: 'hidden' })).toBe(false);
  });
});

describe('the UI layer', () => {
  it('draws shown documents bound to the view model; lists repeat; visibility binds', () => {
    const { l, container, apply } = layer();
    apply({ set: [['wallet', { gold: 12 }], ['player', { hp: 3, max: 4 }], ['goods', [{ name: 'Apple' }, { name: 'Pear' }]]], shown: [{ doc: 'shop', layer: 0, modal: true }] });
    l.frame();
    const root = container.children[0]!;
    const doc = find(root, (e) => e.attrs['data-tl-ui-doc'] === 'shop')[0]!;
    expect(widget(doc, 'title').text()).toBe('Gold: 12');
    expect(widget(doc, 'hp').attrs['data-value']).toBe('0.75');
    expect(find(doc, (e) => e.attrs['data-widget'] === 'good').map((e) => e.text())).toEqual(['Apple', 'Pear']);
    expect(widget(doc, 'secret').style['display']).toBe('none');
    expect(widget(doc, 'costs').style['display']).toBe('none');
    apply({ set: [['wallet.gold', 7], ['flags', { secret: true }], ['goods', [{ name: 'Fig' }]]] });
    l.frame();
    expect(widget(doc, 'title').text()).toBe('Gold: 7');
    expect(widget(doc, 'secret').style['display']).toBe('');
    // A row that was hidden is a row again.
    expect(widget(doc, 'costs').style['display']).toBe('flex');
    expect(find(doc, (e) => e.attrs['data-widget'] === 'good').map((e) => e.text())).toEqual(['Fig']);
    apply({ shown: [] });
    expect(find(container, (e) => e.attrs['data-tl-ui-doc'] === 'shop')).toHaveLength(0);
  });

  it('buttons raise UI events and engine actions; keyboard edges move the focus; cancel runs the document\'s action; the action map follows the focus', () => {
    const { l, container, events, engine, maps, apply } = layer();
    apply({ set: [['goods', [{ name: 'Apple' }, { name: 'Pear' }]]], shown: [{ doc: 'shop', layer: 0, modal: true }] });
    l.frame();
    expect(maps).toEqual([['ui']]);
    expect(l.observe().focus).toEqual({ doc: 'shop', widget: 'buy' });
    const doc = find(container, (e) => e.attrs['data-tl-ui-doc'] === 'shop')[0]!;
    widget(doc, 'buy').fire('click');
    expect(events.at(-1)).toEqual({ kind: 'click', doc: 'shop', widget: 'buy', name: 'buy', value: 5 });
    const none = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
    const rest = l.handleEdges({ ...none, down: true, pause: true });
    expect(rest.down).toBe(false);
    expect(rest.pause).toBe(true); // passes through (the host's pause)
    expect(l.observe().focus).toEqual({ doc: 'shop', widget: 'good', index: 0 });
    expect(events.at(-1)).toEqual({ kind: 'focus', doc: 'shop', widget: 'good', name: '', index: 0 });
    l.handleEdges({ ...none, down: true });
    l.handleEdges({ ...none, submit: true });
    expect(events.at(-1)).toEqual({ kind: 'click', doc: 'shop', widget: 'good', name: 'pick', value: 1, index: 1 });
    l.handleEdges({ ...none, down: true });
    l.handleEdges({ ...none, submit: true });
    expect(engine).toEqual(['resume']);
    l.handleEdges({ ...none, cancel: true });
    expect(events.at(-1)).toEqual({ kind: 'hide', doc: 'shop', widget: '', name: '' });
    apply({ shown: [] });
    expect(maps.at(-1)).toBeNull();
    expect(l.hasFocus()).toBe(false);
  });

  it('draws a host screen document above the simulation\'s; world anchors follow, clamp to the edge or hide', () => {
    const { l, container, apply } = layer();
    apply({ shown: [{ doc: 'hud', layer: 0, modal: false }] });
    l.showScreen('shop');
    l.frame();
    expect(l.observe()).toMatchObject({ shown: ['hud'], screen: 'shop' });
    expect(l.hasFocus()).toBe(true);
    const tag = find(container, (e) => e.attrs['data-widget'] === 'tag')[0]!;
    l.updateAnchors((_t, out) => {
      out[0] = 0.25;
      out[1] = 0.5;
      out[2] = 1;
      return true;
    });
    expect([tag.style['left'], tag.style['top'], tag.attrs['data-anchor']]).toEqual(['250px', '250px', 'on']);
    l.updateAnchors((_t, out) => {
      out[0] = 1.5;
      out[1] = 0.5;
      out[2] = 1;
      return true;
    });
    expect([tag.style['left'], tag.attrs['data-anchor']]).toEqual(['990px', 'clamped']);
    l.updateAnchors(() => false);
    expect(tag.attrs['data-anchor']).toBe('offscreen');
    l.showScreen(null);
    expect(l.observe().screen).toBeNull();
    l.dispose();
    expect(container.children).toHaveLength(0);
  });
});

describe('glyphs in UI texts and rebinding engine actions', () => {
  it('{action:jump} is a glyph token; it draws the device\'s glyph and redraws when the glyph key changes', () => {
    expect(parseRichText('Press {action:jump} to jump')).toEqual([
      { t: 'text', text: 'Press ', style: {} },
      { t: 'glyph', action: 'jump', style: {} },
      { t: 'text', text: ' to jump', style: {} },
    ]);
    const doc: UiDocument = { uiDocumentId: 'tip', name: 'Tip', root: { type: 'panel', children: [{ id: 'hint', type: 'text', text: 'Press {action:jump}' }, { id: 'rb', type: 'button', text: 'Rebind', onClick: { do: 'engine', action: 'rebind', input: 'jump', device: 'gamepad' } }] } };
    const container = new El('div');
    let pad = false;
    let key = 0;
    const engine: unknown[] = [];
    const l = createUiLayer({
      dom: fakeDom as never,
      container: container as never,
      documents: [doc],
      readArtifact: async () => new ArrayBuffer(0),
      queueEvent: () => undefined,
      engineAction: (a) => engine.push(a),
      viewport: () => ({ width: 1000, height: 500 }),
      glyph: (action) => (action !== 'jump' ? null : pad ? { label: 'A', icon: 'pad-south', url: 'data:image/svg+xml,a' } : { label: 'Space', icon: 'key', url: 'data:image/svg+xml,s' }),
      glyphKey: () => String(key),
    });
    l.applyOutput({ set: [], commands: [], shown: [{ doc: 'tip', layer: 0, modal: false }] });
    l.frame();
    const glyph = (): El => find(container, (e) => e.attrs['data-action'] === 'jump')[0]!;
    expect(glyph().attrs['data-glyph']).toBe('Space');
    expect(glyph().attrs['aria-label']).toBe('Space');
    expect(glyph().style['background'] ?? '').toContain('data:image/svg+xml,s');
    pad = true;
    l.frame();
    expect(glyph().attrs['data-glyph']).toBe('Space'); // nothing said it changed
    key = 1;
    l.frame();
    expect(glyph().attrs['data-glyph']).toBe('A');
    expect(glyph().attrs['data-glyph-icon']).toBe('pad-south');
    find(container, (e) => e.attrs['data-widget'] === 'rb')[0]!.fire('click');
    expect(engine).toEqual([{ do: 'engine', action: 'rebind', input: 'jump', device: 'gamepad' }]);
  });
});

describe('content text, typewriter reveal and dialogue actions', () => {
  const DLG: UiDocument = {
    uiDocumentId: 'talk',
    name: 'Talk',
    root: {
      type: 'panel',
      children: [
        { id: 'line', type: 'text', content: { bind: 'd.text' }, reveal: { bind: 'd.reveal' } },
        { id: 'next', type: 'button', text: 'Next', onClick: { do: 'dialogue', input: 'advance' } },
        { id: 'opts', type: 'list', items: { bind: 'd.choices' }, template: { id: 'opt', type: 'button', text: '{$item.text}', onClick: { do: 'dialogue', input: 'choose' } } },
      ],
    },
  } as UiDocument;
  it('draws the bound rich text (braces are text), hides characters past the reveal in place, and sends dialogue inputs', () => {
    const container = new El('div');
    const inputs: unknown[] = [];
    const l = createUiLayer({ dom: fakeDom as never, container: container as never, documents: [DLG], readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, dialogueInput: (i) => inputs.push(i), engineAction: () => undefined, viewport: () => ({ width: 800, height: 450 }) });
    l.applyOutput({ set: [['d', { text: 'Hi [b]{you}[/b]!', reveal: 4, choices: [{ text: 'A' }, { text: 'B' }] }]], commands: [], shown: [{ doc: 'talk', layer: 0, modal: false }] });
    l.frame();
    const line = widget(container, 'line');
    expect(line.text()).toBe('Hi {you}!');
    const hidden = find(line, (e) => e.style['visibility'] === 'hidden');
    expect(hidden.map((e) => e.text()).join('')).toBe('you}!');
    expect(line.attrs['data-reveal']).toBe('4');
    // The whole line once the reveal passes its length.
    l.applyOutput({ set: [['d.reveal', 99]], commands: [] });
    l.frame();
    expect(find(widget(container, 'line'), (e) => e.style['visibility'] === 'hidden')).toEqual([]);
    widget(container, 'next').fire('click');
    find(container, (e) => e.attrs['data-widget'] === 'opt')[1]!.fire('click');
    expect(inputs).toEqual([{ kind: 'advance' }, { kind: 'choose', index: 1 }]);
  });
});

describe('a bindable size and start angle', () => {
  it('a bound size axis follows the view model (a non-number sizes it to the content); a radial bar\'s start angle binds', () => {
    const DOC2: UiDocument = {
      uiDocumentId: 'gauge',
      name: 'Gauge',
      root: {
        type: 'panel',
        children: [
          { id: 'box', type: 'panel', anchor: [0, 0], size: [{ bind: 'hud.w' }, 20] },
          { id: 'wide', type: 'panel', stretch: 'x', size: [{ bind: 'hud.w' }, { bind: 'hud.h' }] },
          { id: 'ring', type: 'bar', shape: 'radial', size: [40, 40], value: 0.25, startAngle: { bind: 'hud.a' }, fillColor: '#ff0000' },
        ],
      },
    };
    const container = new El('div');
    const l = createUiLayer({ dom: fakeDom as never, container: container as never, documents: [DOC2], readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, engineAction: () => undefined, viewport: () => ({ width: 800, height: 450 }) });
    l.applyOutput({ set: [['hud', { w: 120, h: 30, a: 90 }]], commands: [], shown: [{ doc: 'gauge', layer: 0, modal: false }] });
    l.frame();
    expect(widget(container, 'box').style['width']).toBe('120px');
    expect(widget(container, 'box').style['height']).toBe('20px');
    // A stretched axis keeps its stretch; the other bound axis applies.
    expect(widget(container, 'wide').style['width']).toBeUndefined();
    expect(widget(container, 'wide').style['height']).toBe('30px');
    const fill = () => widget(container, 'ring').children[0]!.style['background'];
    expect(fill()).toContain('from 90deg');
    l.applyOutput({ set: [['hud.w', 64], ['hud.a', -45]], commands: [] });
    l.frame();
    expect(widget(container, 'box').style['width']).toBe('64px');
    expect(fill()).toContain('from -45deg');
    l.applyOutput({ set: [['hud.w', 'wide']], commands: [] });
    l.frame();
    expect(widget(container, 'box').style['width']).toBe('');
  });
});

describe('bound lists keep their items; offset, opacity and rotation; scale modes; the view', () => {
  const MENU: UiDocument = {
    uiDocumentId: 'menu',
    name: 'Menu',
    modal: true,
    root: {
      type: 'stack',
      children: [
        { id: 'tab', type: 'button', text: 'Tab' },
        { id: 'rows', type: 'list', items: { bind: 'rows' }, template: { id: 'row', type: 'button', text: '{$item.label} {$item.value}' } },
        { id: 'slots', type: 'list', items: { bind: 'slots' }, itemKey: 'id', template: { id: 'slot', type: 'button', text: '{$item.id}' } },
      ],
    },
  };
  function menuLayer() {
    const container = new El('div');
    const events: UiEventRecord[] = [];
    const l = createUiLayer({ dom: fakeDom as never, container: container as never, documents: [MENU], readArtifact: async () => new ArrayBuffer(0), queueEvent: (e) => events.push(e), engineAction: () => undefined, viewport: () => ({ width: 1000, height: 500 }) });
    const apply = (o: Partial<UiOutput>) => l.applyOutput({ set: [], commands: [], ...o });
    return { l, container, events, apply };
  }
  const rows = (v: number) => [{ label: 'Music', value: v }, { label: 'Sfx', value: 1 }];
  const none = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

  it('a value change keeps the item widgets and the focus (by index); the focus moves on from there', () => {
    const { l, container, events, apply } = menuLayer();
    apply({ set: [['rows', rows(0.8)]], shown: [{ doc: 'menu', layer: 0, modal: true }] });
    l.frame();
    l.handleEdges({ ...none, down: true });
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'row', index: 0 });
    const before = find(container, (e) => e.attrs['data-widget'] === 'row');
    apply({ set: [['rows', rows(0.9)]] });
    l.frame();
    const after = find(container, (e) => e.attrs['data-widget'] === 'row');
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    expect(after[0]!.text()).toBe('Music 0.9');
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'row', index: 0 });
    l.handleEdges({ ...none, down: true });
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'row', index: 1 });
    expect(events.at(-1)).toMatchObject({ kind: 'focus', widget: 'row', index: 1 });
  });

  it('an itemKey keeps an item through a reorder (its element moves, its index follows); a removed focused item passes the focus to the item at its place', () => {
    const { l, container, apply } = menuLayer();
    apply({ set: [['slots', [{ id: 'a' }, { id: 'b' }, { id: 'c' }]]], shown: [{ doc: 'menu', layer: 0, modal: true }] });
    l.frame();
    const els = () => find(container, (e) => e.attrs['data-widget'] === 'slot');
    const [a, b, c] = els();
    apply({ commands: [{ op: 'focus', doc: 'menu', widget: 'slot', index: 2 }] });
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'slot', index: 2 });
    apply({ set: [['slots', [{ id: 'c' }, { id: 'a' }, { id: 'b' }]]] });
    l.frame();
    expect(els()).toEqual([c, a, b]);
    expect(els().map((e) => e.attrs['data-index'])).toEqual(['0', '1', '2']);
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'slot', index: 0 });
    // c (focused) goes: the focus goes to the item now first, not the document's first widget.
    apply({ set: [['slots', [{ id: 'a' }, { id: 'b' }]]] });
    l.frame();
    expect(els()).toEqual([a, b]);
    expect(l.observe().focus).toEqual({ doc: 'menu', widget: 'slot', index: 0 });
  });

  it('offset, opacity and rotation read the view model; a non-number puts them back', () => {
    const container = new El('div');
    const l = createUiLayer({
      dom: fakeDom as never, container: container as never, readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, engineAction: () => undefined, viewport: () => ({ width: 1000, height: 500 }),
      documents: [{ uiDocumentId: 'fx', name: 'Fx', root: { type: 'panel', children: [{ id: 'petal', type: 'panel', anchor: [0.5, 1], pivot: [0.5, 0.5], offset: [{ bind: 'p.x' }, -20], size: [10, 10], opacity: { bind: 'p.a' }, rotation: { bind: 'p.r' } }] } }],
    });
    l.applyOutput({ set: [['p', { x: 30, a: 0.25, r: 45 }]], shown: [{ doc: 'fx', layer: 0, modal: false }], commands: [] });
    l.frame();
    const petal = widget(container, 'petal');
    expect([petal.style['left'], petal.style['top'], petal.style['filter'], petal.style['rotate'], petal.style['transform-origin']]).toEqual(['calc(50% + 30px)', 'calc(100% + -20px)', 'opacity(0.25)', '45deg', '0px 0px']);
    l.applyOutput({ set: [['p', { x: 'far', a: 2 }]], commands: [] });
    l.frame();
    expect([petal.style['left'], petal.style['filter'], petal.style['rotate']]).toEqual(['calc(50% + 0px)', '', '']);
    expect(rotationOrigin({ type: 'panel', rotation: 5 }, true)).toBe('50% 50%');
  });

  it('one sliced-image rule draws a style background and an image widget', () => {
    const slice: [number, number, number, number] = [12, 12, 12, 12];
    const props = slicedImageProps('blob:x', slice);
    expect(props).toEqual([
      ['border-style', 'solid'],
      ['border-width', '12px 12px 12px 12px'],
      ['--tl-slice-src', '"blob:x"'],
      ['--tl-slice', '12 12 12 12'],
      ['border-image', 'var(--tl-slice-canvas, url("blob:x") 12 12 12 12 fill / 12px 12px 12px 12px stretch)'],
    ]);
    const decl = styleDeclarations({ backgroundImage: 'tex', slice, borderWidth: 3 }, { image: () => 'blob:x', font: (f) => f });
    expect(decl).toBe(props.map(([k, v]) => `${k}:${v}`).join(';'));
  });

  it('scale modes: fit, cover and expand; $flow.view is the view drawn over', () => {
    expect(scaleBox('fit', [1920, 1080], 2560, 1080)).toEqual({ s: 1, width: 1920, height: 1080, ox: 320, oy: 0 });
    expect(scaleBox('cover', [1920, 1080], 2560, 1080)).toEqual({ s: 2560 / 1920, width: 1920, height: 1080, ox: 0, oy: (1080 - 1080 * (2560 / 1920)) / 2 });
    expect(scaleBox('expand', [1920, 1080], 2560, 1080)).toEqual({ s: 1, width: 2560, height: 1080, ox: 0, oy: 0 });
    expect(scaleBox('expand', [1920, 1080], 960, 720)).toEqual({ s: 0.5, width: 1920, height: 1440, ox: 0, oy: 0 });
    const container = new El('div');
    const l = createUiLayer({
      dom: fakeDom as never, container: container as never, readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, engineAction: () => undefined, viewport: () => ({ width: 800, height: 400 }),
      documents: [{ uiDocumentId: 'v', name: 'V', root: { type: 'panel', children: [{ id: 'size', type: 'text', text: '{$flow.view.width}x{$flow.view.height} {$flow.view.aspect}' }] } }],
    });
    l.applyOutput({ set: [], shown: [{ doc: 'v', layer: 0, modal: false }], commands: [] });
    l.frame();
    expect(widget(container, 'size').text()).toBe('800x400 2');
    expect(l.view()).toMatchObject({ width: 800, height: 400, aspect: 2 });
  });
});

describe('a menu that opens under the mouse', () => {
  it('keeps the focus where it starts until the mouse itself moves or presses', () => {
    const page = new El('html');
    const container = new El('div');
    const l = createUiLayer({
      dom: Object.assign(page, fakeDom) as never, container: container as never, readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, engineAction: () => undefined, viewport: () => ({ width: 800, height: 400 }),
      documents: [{ uiDocumentId: 'menu', name: 'Menu', modal: true, initialFocus: 'a', root: { type: 'stack', children: ['a', 'b', 'c'].map((id) => ({ id, type: 'button' as const, text: id })) } }],
    });
    const focus = (): string | undefined => l.observe().focus?.widget;
    const at = (x: number) => ({ clientX: x, clientY: 10 });
    const moves = (id: string, x: number): void => {
      page.fire('pointermove', at(x));
      widget(container, id).fire('pointermove', at(x));
    };
    const shows = (): void => {
      l.showScreen(null);
      l.showScreen('menu');
      l.frame();
    };
    // Never seen before: it is there because the menu came.
    shows();
    widget(container, 'b').fire('pointerenter', at(50));
    expect(focus()).toBe('a');
    moves('b', 50);
    expect(focus(), 'a move to where it is').toBe('a');
    moves('b', 51);
    expect(focus()).toBe('b');
    // From one button to the next.
    widget(container, 'b').fire('pointerleave', at(90));
    widget(container, 'c').fire('pointerenter', at(90));
    expect(focus()).toBe('c');
    moves('c', 90);
    // The next menu opens under it.
    shows();
    widget(container, 'c').fire('pointerenter', at(90));
    expect(focus()).toBe('a');
    widget(container, 'c').fire('pointerdown', at(90));
    expect(focus()).toBe('c');
    l.dispose();
    expect(page.listeners.get('pointermove')).toEqual([]);
  });
});

describe('UI sounds', () => {
  it('a click (an event or an engine action), the pointer coming over and a keyboard or script focus move play the widget\'s, its style\'s or the document\'s sound', () => {
    const container = new El('div');
    const played: string[] = [];
    const engine: string[] = [];
    const l = createUiLayer({
      dom: fakeDom as never, container: container as never, readArtifact: async () => new ArrayBuffer(0), queueEvent: () => undefined, engineAction: (a) => engine.push(a.action), viewport: () => ({ width: 800, height: 400 }),
      playSound: (id) => played.push(id),
      documents: [{
        uiDocumentId: 'menu', name: 'Menu', modal: true, sounds: { click: 'doc-click', hover: 'doc-hover', focus: 'doc-focus' },
        styles: { loud: { sounds: { click: 'style-click' } }, soft: { sounds: { click: 'soft-click', hover: 'soft-hover' } } },
        root: { type: 'stack', children: [
          { id: 'a', type: 'button', text: 'A', onClick: { do: 'event', name: 'a' } },
          { id: 'b', type: 'button', text: 'B', style: ['soft', 'loud'], onClick: { do: 'engine', action: 'resume' } },
          { id: 'c', type: 'button', text: 'C', style: 'soft', sounds: { focus: 'own-focus' } },
          { id: 'txt', type: 'text', text: 'no sound' },
        ] },
      }],
    });
    l.applyOutput({ set: [], shown: [{ doc: 'menu', layer: 0, modal: true }], commands: [] });
    l.frame();
    // The first focus when shown is silent.
    expect(played).toEqual([]);
    widget(container, 'a').fire('click');
    widget(container, 'b').fire('click');
    expect(engine).toEqual(['resume']);
    expect(played).toEqual(['doc-click', 'style-click']);
    played.length = 0;
    widget(container, 'c').fire('pointerenter');
    expect(played).toEqual(['soft-hover']);
    played.length = 0;
    const none = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
    l.handleEdges({ ...none, up: true });
    expect(l.observe().focus?.widget).toBe('b');
    expect(played).toEqual(['doc-focus']);
    l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'menu', widget: 'c' }] });
    expect(played).toEqual(['doc-focus', 'own-focus']);
    l.handleEdges({ ...none, submit: true });
    expect(played.at(-1)).toBe('soft-click');
  });
});

describe('a password input', () => {
  it('is masked, binds no value, submits its text once as a secret and forgets it', () => {
    const LOGIN: UiDocument = {
      uiDocumentId: 'login',
      name: 'Login',
      root: {
        type: 'stack',
        children: [
          { id: 'user', type: 'input', value: { bind: 'login.user' }, onSubmit: { do: 'event', name: 'user' } },
          { id: 'pass', type: 'input', password: true, maxLength: 64, onSubmit: [{ do: 'event', name: 'login' }, { do: 'event', name: 'tagged', value: 'x' }] },
        ],
      },
    };
    const container = new El('div');
    const events: UiEventRecord[] = [];
    const l = createUiLayer({ dom: fakeDom as never, container: container as never, documents: [LOGIN], readArtifact: async () => new ArrayBuffer(0), queueEvent: (e) => events.push(e), engineAction: () => undefined, setActiveMaps: () => undefined, viewport: () => ({ width: 1000, height: 500 }) });
    l.applyOutput({ set: [['login', { user: 'ann' }]], commands: [], shown: [{ doc: 'login', layer: 0, modal: false }] });
    l.frame();
    const user = widget(container, 'user');
    const pass = widget(container, 'pass');
    expect(user.attrs['type']).toBe('text');
    expect(user.value).toBe('ann');
    expect(pass.attrs['type']).toBe('password');
    const enter = (el: El): void => {
      for (const h of el.listeners.get('keydown') ?? []) h({ key: 'Enter', preventDefault() {} });
    };
    pass.value = 'hunter2';
    enter(pass);
    // The text rides as a secret on the action that carries it; an action with its own value is an ordinary event.
    expect(events).toEqual([
      { kind: 'submit', doc: 'login', widget: 'pass', name: 'login', value: 'hunter2', secret: true },
      { kind: 'submit', doc: 'login', widget: 'pass', name: 'tagged', value: 'x' },
    ]);
    expect(pass.value).toBe('');
    enter(user);
    expect(events.at(-1)).toEqual({ kind: 'submit', doc: 'login', widget: 'user', name: 'user', value: 'ann' });
  });
});

describe('the pad keyboard', () => {
  const FORM: UiDocument = {
    uiDocumentId: 'login',
    name: 'Login',
    modal: true,
    root: {
      type: 'stack',
      children: [
        { id: 'pass', type: 'input', password: true, maxLength: 4, onSubmit: { do: 'event', name: 'login' } },
        { id: 'name', type: 'input', keyboard: 'off', onSubmit: { do: 'event', name: 'name' } },
        { id: 'go', type: 'button', text: 'Go', onClick: { do: 'event', name: 'go' } },
      ],
    },
  };
  const NONE = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
  function setup(pad = true) {
    const container = new El('div');
    const events: UiEventRecord[] = [];
    const holds: boolean[] = [];
    const glyphs: number[] = [];
    let family = 'xbox';
    const l = createUiLayer({
      dom: fakeDom as never,
      container: container as never,
      documents: [FORM],
      readArtifact: async () => new ArrayBuffer(0),
      queueEvent: (e) => events.push(e),
      engineAction: () => undefined,
      viewport: () => ({ width: 1000, height: 500 }),
      padInUse: () => pad,
      holdPad: (on) => holds.push(on),
      padGlyph: (b) => {
        glyphs.push(b);
        return { label: `${family}-${b}`, url: `data:${family}-${b}` };
      },
    });
    l.applyOutput({ set: [], commands: [], shown: [{ doc: 'login', layer: 0, modal: true }] });
    l.frame();
    const edge = (k: keyof typeof NONE | 'west' | 'north'): void => void l.handleEdges({ ...NONE, [k]: true });
    const keys = (): El[] => find(container, (e) => (e.attrs['class'] ?? '').includes('tl-ui-osk__key'));
    const focusedKey = (): string => keys().find((e) => (e.attrs['class'] ?? '').includes('is-focused'))?.textContent ?? '';
    return { l, container, events, holds, glyphs, edge, keys, focusedKey, setFamily: (f: string) => void (family = f) };
  }

  it('opens from a pad on the field, types by stick and buttons, keeps to maxLength, submits a password as a secret once', () => {
    const t = setup();
    const pass = widget(t.container, 'pass');
    expect(t.l.observe().focus).toEqual({ doc: 'login', widget: 'pass' });
    t.edge('submit');
    expect(t.holds).toEqual([true]);
    expect(t.keys().length).toBe(44);
    expect(t.l.observe().keyboard).toEqual({ doc: 'login', widget: 'pass' });
    // Starts on q; right to w, A types it; X shifts, A types W; Y a space; down-down-left to "a"... then over maxLength.
    expect(t.focusedKey()).toBe('q');
    t.edge('right');
    t.edge('submit');
    t.edge('west');
    t.edge('submit');
    t.edge('north');
    expect(pass.value).toBe('wW ');
    t.edge('cancel');
    t.edge('west');
    t.edge('up');
    t.edge('submit');
    t.edge('submit');
    t.edge('submit');
    expect(pass.value).toBe('wW22');
    // Moving over keys sent no focus event; no event at all while typing.
    expect(t.events).toEqual([]);
    // Neither the keys nor the text are in the observation or the elements.
    const seen = JSON.stringify([t.l.observe(), t.l.elements()]);
    expect(seen.includes('wW22')).toBe(false);
    expect(seen.includes('osk')).toBe(false);
    // Start is done: the field's submit, the text a secret, the field forgets it; the keyboard closes and lets the pad go.
    const shell = t.l.handleEdges({ ...NONE, pause: true });
    expect(shell.pause).toBe(false);
    expect(t.events).toEqual([{ kind: 'submit', doc: 'login', widget: 'pass', name: 'login', value: 'wW22', secret: true }]);
    expect(pass.value).toBe('');
    expect(t.holds).toEqual([true, false]);
    expect(t.keys().length).toBe(0);
    expect(t.l.observe().keyboard).toBeUndefined();
  });

  it('cancel on an empty field closes without submitting; a hidden document closes it', () => {
    const t = setup();
    t.edge('submit');
    t.edge('submit');
    t.edge('cancel');
    expect(widget(t.container, 'pass').value).toBe('');
    expect(t.keys().length).toBe(44);
    t.edge('cancel');
    expect(t.keys().length).toBe(0);
    expect(t.events).toEqual([]);
    expect(t.holds).toEqual([true, false]);
    t.edge('submit');
    t.l.applyOutput({ set: [], commands: [], shown: [] });
    t.l.frame();
    expect(t.holds).toEqual([true, false, true, false]);
    expect(t.l.observe().keyboard).toBeUndefined();
  });

  it('opens on no field with keyboard off and not from the keyboard device; the hints follow the pad used last', () => {
    const t = setup();
    t.edge('down');
    expect(t.l.observe().focus?.widget).toBe('name');
    t.edge('submit');
    expect(t.holds).toEqual([]);
    const k = setup(false);
    k.edge('submit');
    expect(k.holds).toEqual([]);
    expect(k.keys().length).toBe(0);
    t.edge('up');
    t.edge('submit');
    const hintSrc = (): string[] => find(t.container, (e) => e.tag === 'img' && e.attrs['src']?.startsWith('data:') === true).map((e) => e.attrs['src']!);
    expect(hintSrc().slice(-5)).toEqual(['data:xbox-0', 'data:xbox-1', 'data:xbox-2', 'data:xbox-3', 'data:xbox-9']);
    t.setFamily('playstation');
    t.l.frame();
    expect(hintSrc().slice(-5)).toEqual(['data:playstation-0', 'data:playstation-1', 'data:playstation-2', 'data:playstation-3', 'data:playstation-9']);
  });
});

describe('an image region (rect)', () => {
  it('draws one cell of an atlas (stretched or fitted to its aspect), the same placement as an icon\'s; a bound value that is no rect draws nothing', async () => {
    // The page's image decoder: every texture here is 256×128.
    const g = globalThis as { Image?: unknown };
    const had = g.Image;
    g.Image = class {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      set src(_u: string) {
        queueMicrotask(() => {
          this.naturalWidth = 256;
          this.naturalHeight = 128;
          this.onload?.();
        });
      }
    };
    try {
      const ATLAS: UiDocument = {
        uiDocumentId: 'bag',
        name: 'Bag',
        icons: { dot: { asset: 'atlas', rect: [64, 32, 32, 32] } },
        root: {
          type: 'panel',
          children: [
            { id: 'cell', type: 'image', image: 'atlas', rect: { bind: 'cell' }, size: [64, 64] },
            { id: 'wide', type: 'image', image: 'atlas', rect: [0, 0, 64, 32], fit: 'contain', size: [64, 64] },
            { id: 'all', type: 'image', image: 'atlas', size: [64, 64] },
            { id: 'label', type: 'text', text: '[icon=dot]' },
          ],
        },
      };
      const container = new El('div');
      const l = createUiLayer({ dom: fakeDom as never, container: container as never, documents: [ATLAS], assetPaths: { atlas: 'atlas.png' }, readArtifact: async () => new Uint8Array([1, 2, 3]).buffer, queueEvent: () => undefined, engineAction: () => undefined, setActiveMaps: () => undefined, viewport: () => ({ width: 1000, height: 500 }) });
      l.applyOutput({ set: [['cell', [64, 32, 32, 32]]], commands: [], shown: [{ doc: 'bag', layer: 0, modal: false }] });
      l.frame();
      const region = (id: string): El | undefined => widget(container, id).children.find((c) => (c.attrs['class'] ?? '').includes('tl-ui-image__region'));
      // Nothing of a region is drawn before the image's size is known (no flash of the whole atlas).
      expect(region('cell')).toBeUndefined();
      expect(widget(container, 'cell').style['background-image'] || null).toBeNull();
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0));
      l.frame();
      const cell = region('cell')!;
      // x 64 of 256 with a 32-wide cell: 400% wide, at 64 / (256 − 32) = 28.57…% across.
      expect(cell.style['background-size']).toBe('800% 400%');
      expect(cell.style['background-position']).toBe(`${(64 / 224) * 100}% ${(32 / 96) * 100}%`);
      expect([cell.style['width'], cell.style['height']]).toEqual(['100%', '100%']);
      expect(widget(container, 'cell').style['background-image'] || null).toBeNull();
      // The rich-text icon with the same rect: the same placement in its 1em box.
      const icon = find(container, (e) => e.attrs['data-icon'] === 'dot')[0]!;
      for (const [k, v] of regionBackground([64, 32, 32, 32], { w: 256, h: 128 })) expect(icon.style[k], k).toBe(v);
      expect([icon.style['width'], icon.style['height']]).toEqual(['1em', '1em']);
      // contain: the region's 2:1 aspect inside the widget's box.
      expect(region('wide')!.style['width']).toBe('min(100cqw, calc(100cqh * 2))');
      expect(region('wide')!.style['height']).toBe('min(100cqh, calc(100cqw / 2))');
      expect(widget(container, 'wide').style['container-type']).toBe('size');
      // Without a rect the widget's own background draws the whole texture.
      expect(region('all')).toBeUndefined();
      expect(widget(container, 'all').style['background-size']).toBe('100% 100%');
      // A bound value that is no rect (a zero width, three numbers, text) draws nothing; a good one draws again.
      for (const bad of [[0, 0, 0, 32], [1, 2, 3], 'x']) {
        l.applyOutput({ set: [['cell', bad]], commands: [] });
        l.frame();
        expect(region('cell'), JSON.stringify(bad)).toBeUndefined();
        expect(widget(container, 'cell').style['background-image'] || null).toBeNull();
      }
      l.applyOutput({ set: [['cell', [0, 96, 32, 32]]], commands: [] });
      l.frame();
      expect(region('cell')!.style['background-position']).toBe('0% 100%');
      l.dispose();
    } finally {
      g.Image = had;
    }
  });
});

