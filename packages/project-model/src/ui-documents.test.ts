/**
 * UI documents and themes as project data: shape rules,
 * engine limits, document-local references, project references (themes,
 * styles, icons, assets, show/hide targets) and the canonical
 * form. Neutral fixtures.
 */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalUiDocument, uiAssetRefs, uiImageRectProblem, uiDocumentPerPlayer, uiDocumentsForRuntime, validateUiDocument, validateUiReferences, validateUiTheme, UI_LIMITS, type UiDocument, type UiTheme } from './ui-documents';

const doc = (over: Partial<UiDocument> = {}): UiDocument => ({
  uiDocumentId: 'hud',
  name: 'HUD',
  styles: { panel: { background: '#10203080', padding: 8, radius: 6, hover: { background: '#203040' } } },
  tweens: { pop: { kind: 'stamp', duration: 0.3 } },
  showTween: 'pop',
  root: {
    type: 'panel',
    stretch: 'both',
    children: [
      { id: 'hp', type: 'bar', anchor: [0, 0], offset: [16, 16], size: [200, 16], value: { bind: 'player.hp' }, max: { bind: 'player.max' }, fillColor: '#40c040' },
      { id: 'label', type: 'text', text: '[b]Items[/b] {items} [icon=star]', style: 'panel' },
      {
        id: 'menu',
        type: 'stack',
        direction: 'column',
        gap: 4,
        children: [
          { id: 'ok', type: 'button', text: 'OK', onClick: { do: 'event', name: 'ok', value: 1 }, nav: { down: 'cancel' } },
          { id: 'cancel', type: 'button', text: 'Cancel', onClick: [{ do: 'hide', doc: 'hud' }, { do: 'engine', action: 'resume' }] },
        ],
      },
      { id: 'items', type: 'list', items: { bind: 'inv' }, direction: 'grid', columns: 4, template: { type: 'button', text: '{$item.name}', onClick: { do: 'event', name: 'use', value: { bind: '$index' } } } },
      { id: 'tag', type: 'text', text: '{$item}', worldAnchor: { entity: { bind: 'target' }, offset: [0, 2, 0], clamp: true } },
    ],
  },
  icons: { star: { asset: 'tex-star' } },
  ...over,
});

const errs = (v: unknown): ModelErrorV2[] => {
  const e: ModelErrorV2[] = [];
  validateUiDocument(v, '', e);
  return e;
};

describe('UI documents: shape and limits', () => {
  it('accepts a document with every widget kind, bindings, actions, tweens and a world anchor', () => {
    expect(errs(doc())).toEqual([]);
    expect(errs(doc({ root: { type: 'input', password: true, maxLength: 64, onSubmit: { do: 'event', name: 'login' } } }))).toEqual([]);
    // The pad keyboard per field: auto (as absent) or off, kept by the canonical form.
    for (const keyboard of ['auto', 'off'] as const) {
      const d = doc({ root: { type: 'input', keyboard } });
      expect(errs(d)).toEqual([]);
      expect(canonicalUiDocument(d).root.keyboard).toBe(keyboard);
    }
  });

  it('an input\'s change, cancel and keys; a submit action names an input with an onSubmit of the document', () => {
    const form = (over: Record<string, unknown> = {}, action: unknown = { do: 'submit', input: 'user' }): UiDocument =>
      doc({
        root: {
          type: 'stack',
          children: [
            { id: 'user', type: 'input', value: { bind: 'login.user' }, onSubmit: { do: 'event', name: 'user' }, onChange: { do: 'event', name: 'typed' }, onCancel: [{ do: 'event', name: 'gone' }, { do: 'hide', doc: 'hud' }], keys: ['ArrowUp', 'Tab', 'F12'], ...over },
            { id: 'bare', type: 'input' },
            { id: 'go', type: 'button', text: 'Log in', onClick: action as never },
          ],
        },
      });
    expect(errs(form())).toEqual([]);
    expect(canonicalUiDocument(form()).root.children![0]!.keys).toEqual(['ArrowUp', 'Tab', 'F12']);
    const at = (d: UiDocument): string[] => errs(d).map((e) => `${e.code} ${e.path}`);
    // Character keys, Enter and Escape are the field's own; at most 8.
    expect(at(form({ keys: ['KeyA'] }))).toEqual(['field_value /root/children/0/keys/0']);
    expect(at(form({ keys: ['Enter'] }))).toEqual(['field_value /root/children/0/keys/0']);
    expect(at(form({ keys: ['Escape'] }))).toEqual(['field_value /root/children/0/keys/0']);
    expect(at(form({ keys: [] }))).toEqual(['field_value /root/children/0/keys']);
    expect(at(form({ keys: Array(9).fill('Tab') }))).toEqual(['field_value /root/children/0/keys']);
    expect(at(form({ onChange: { do: 'nope' } }))).toEqual(['field_value /root/children/0/onChange/do']);
    // The submit action: an input of this document that has an onSubmit.
    expect(at(form({}, { do: 'submit', input: 'bare' }))).toEqual(['reference_missing /root/children/2/onClick/input']);
    expect(at(form({}, { do: 'submit', input: 'go' }))).toEqual(['reference_missing /root/children/2/onClick/input']);
    expect(at(form({}, { do: 'submit', input: 'nobody' }))).toEqual(['reference_missing /root/children/2/onClick/input']);
    expect(at(form({}, { do: 'submit' }))).toEqual(['field_value /root/children/2/onClick/input']);
    expect(at(form({}, { do: 'submit', input: 'user', value: 1 }))).toEqual(['field_unexpected /root/children/2/onClick/value']);
  });

  it('refuses unknown fields, bad values, bad bindings and broken local references', () => {
    const cases: [string, unknown][] = [
      ['unknown field', doc({ root: { type: 'panel', colour: 'red' } as never })],
      ['unknown widget type', doc({ root: { type: 'slider' } as never })],
      ['bad colour', doc({ styles: { a: { color: 'red' } } })],
      ['raw css', doc({ styles: { a: { css: 'x' } as never } })],
      ['bad binding', doc({ root: { type: 'bar', value: { bind: 'a b' } } })],
      ['bad placeholder', doc({ root: { type: 'text', text: '{a..b}' } })],
      ['password not a boolean', doc({ root: { type: 'input', password: 'yes' } as never })],
      ['keyboard not auto or off', doc({ root: { type: 'input', keyboard: 'on' } as never })],
      ['keyboard on a button', doc({ root: { type: 'button', keyboard: 'off' } as never })],
      ['a password binding a value', doc({ root: { type: 'input', password: true, value: { bind: 'login.pass' } } })],
      ['nav to nothing', doc({ root: { type: 'button', id: 'x', nav: { up: 'ghost' } } })],
      ['tween missing', doc({ showTween: 'nope' })],
      ['duplicate id', doc({ root: { type: 'panel', children: [{ type: 'text', id: 'a', text: '' }, { type: 'text', id: 'a', text: '' }] } })],
      ['list without template', doc({ root: { type: 'list', items: { bind: 'x' } } as never })],
      ['nested list', doc({ root: { type: 'list', items: { bind: 'x' }, template: { type: 'list', items: { bind: 'y' }, template: { type: 'text', text: '' } } } })],
      ['anchor with both', doc({ root: { type: 'text', text: '', worldAnchor: { entity: 'e', point: [0, 0, 0] } } })],
      ['bad engine action', doc({ root: { type: 'button', onClick: { do: 'engine', action: 'explode' } as never } })],
      ['tinted 9-slice', doc({ root: { type: 'image', image: 'tex', slice: [4, 4, 4, 4], tint: '#fff' } })],
      ['bad action map', doc({ actionMap: 'combat' })],
      ['size axis out of range', doc({ root: { type: 'panel', size: [-1, null] } })],
      ['size of one axis', doc({ root: { type: 'panel', size: [10] as never } })],
      ['bad size binding', doc({ root: { type: 'panel', size: [{ bind: 'a b' }, null] } })],
      ['start angle out of range', doc({ root: { type: 'bar', value: 1, startAngle: 400 } })],
      ['bad start angle binding', doc({ root: { type: 'bar', value: 1, startAngle: { bind: '' } } })],
    ];
    for (const [what, v] of cases) expect(errs(v).length, what).toBeGreaterThan(0);
  });

  it('a size axis and a bar\'s start angle may read the view model', () => {
    expect(errs(doc({ root: { type: 'panel', children: [{ type: 'panel', size: [{ bind: 'hud.w' }, 12] }, { type: 'bar', value: 0.5, shape: 'radial', startAngle: { bind: 'hud.angle' }, size: [null, { bind: '$item.h' }] }] } }))).toEqual([]);
  });

  it('an image shows a region of its texture (rect, or a binding to one) by the rule an icon\'s rect keeps; not with slice, tint or a save slot', () => {
    const img = (over: Record<string, unknown>) => doc({ root: { type: 'image', image: 'tex', ...over } as never });
    expect(errs(img({ rect: [0, 32, 16, 16] }))).toEqual([]);
    expect(errs(img({ rect: { bind: '$item.cell' }, fit: 'contain' }))).toEqual([]);
    const path = (e: ModelErrorV2[]): string[] => e.map((x) => x.path);
    for (const bad of [[0, 0, 0, 16], [0, 0, 16, 0], [0, 0, 16], [-1, 0, 16, 16], [0, 0, UI_LIMITS.px + 1, 16], 'a']) {
      expect(path(errs(img({ rect: bad }))), JSON.stringify(bad)).toEqual(['/root/rect']);
      // The same rule for an icon's rect (one check, so a cell a document can name is a cell an image can show).
      expect(path(errs(doc({ icons: { star: { asset: 'tex-star', rect: bad as never } } }))), JSON.stringify(bad)).toEqual(['/icons/star/rect']);
      expect(uiImageRectProblem(bad)).not.toBeNull();
    }
    expect(uiImageRectProblem([0, 0, 1, 1])).toBeNull();
    expect(path(errs(img({ rect: [0, 0, 8, 8], slice: [2, 2, 2, 2] })))).toEqual(['/root/rect']);
    expect(path(errs(img({ rect: [0, 0, 8, 8], tint: '#fff' })))).toEqual(['/root/rect']);
    expect(path(errs(doc({ root: { type: 'image', saveSlot: 1, rect: [0, 0, 8, 8] } })))).toEqual(['/root/rect']);
    expect(path(errs(img({ rect: { bind: 'a b' } })))).toEqual(['/root/rect/bind']);
  });

  it('keeps the engine limits: widgets, depth and bytes', () => {
    const many = { type: 'panel' as const, children: Array.from({ length: 5 }, () => ({ type: 'panel' as const, children: Array.from({ length: 110 }, () => ({ type: 'text' as const, text: 'x' })) })) };
    expect(errs(doc({ root: many })).some((e) => e.code === 'limits_exceeded')).toBe(true);
    let deep: Record<string, unknown> = { type: 'text', text: 'x' };
    for (let i = 0; i < UI_LIMITS.depth + 1; i++) deep = { type: 'panel', children: [deep] };
    expect(errs(doc({ root: deep as never })).some((e) => e.code === 'limits_exceeded')).toBe(true);
    const big = { type: 'panel' as const, children: Array.from({ length: 60 }, () => ({ type: 'text' as const, text: 'y'.repeat(1000) })) };
    expect(errs(doc({ root: big })).some((e) => e.code === 'limits_exceeded')).toBe(true);
  });
});

describe('UI documents: project references', () => {
  const theme: UiTheme = { uiThemeId: 'base', name: 'Base', styles: { title: { font: 'font-a', fontSize: 24 } }, icons: { badge: { asset: 'tex-star', rect: [0, 0, 16, 16] } } };
  const kinds: Record<string, string> = { 'tex-star': 'texture', 'font-a': 'font' };
  const check = (content: Record<string, unknown>): ModelErrorV2[] => {
    const e: ModelErrorV2[] = [];
    validateUiReferences(content, e, (id) => kinds[id]);
    return e;
  };

  it('resolves styles and icons through the theme, assets by kind, show/hide targets', () => {
    const d = doc({ theme: 'base', root: { type: 'text', text: '[icon=badge]', style: ['title'] } });
    expect(validateUiTheme(theme, '', [])).not.toBeNull();
    expect(check({ uiDocuments: [d], uiThemes: [theme] })).toEqual([]);
    expect(check({ uiDocuments: [d], uiThemes: [] }).map((e) => e.path)).toContain('/uiDocuments/0/theme');
    const noStyle = doc({ root: { type: 'text', text: '', style: 'ghost' } });
    expect(check({ uiDocuments: [noStyle] }).some((e) => e.message.includes('ghost'))).toBe(true);
    const wrongKind = doc({ root: { type: 'image', image: 'font-a' } });
    expect(check({ uiDocuments: [wrongKind] }).some((e) => e.code === 'asset_reference_missing')).toBe(true);
    const badShow = doc({ root: { type: 'button', onClick: { do: 'show', doc: 'ghost' } } });
    expect(check({ uiDocuments: [badShow] }).some((e) => e.message.includes('ghost'))).toBe(true);
    expect(uiAssetRefs([d], [theme])).toEqual({ textures: ['tex-star'], fonts: ['font-a'], sounds: [] });
  });

  it('canonical form sorts keys and drops nothing; runtime rows carry id, layer and modal', () => {
    const d = doc({ layer: 3, modal: true });
    const c = canonicalUiDocument(d);
    expect(JSON.parse(JSON.stringify(c))).toEqual(JSON.parse(JSON.stringify(d)));
    expect(Object.keys(c)).toEqual([...Object.keys(c)].sort());
    expect(canonicalUiDocument(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(uiDocumentsForRuntime([d, doc({ uiDocumentId: 'a-menu' })])).toEqual([
      { uiDocumentId: 'a-menu', layer: 0, modal: false },
      { uiDocumentId: 'hud', layer: 3, modal: true },
    ]);
    expect(uiDocumentsForRuntime([])).toBeUndefined();
  });
});

describe('rebinding engine actions', () => {
  const docWith = (onClick: unknown): unknown => ({ uiDocumentId: 'keys', name: 'Keys', root: { type: 'button', text: 'x', onClick } });
  it('rebind names its input action (device, index, part, policy optional); cancelRebind and resetBindings', () => {
    expect(errs(docWith({ do: 'engine', action: 'rebind', input: 'jump', device: 'gamepad', index: 1, part: 'up', policy: 'refuse' }))).toEqual([]);
    expect(errs(docWith([{ do: 'engine', action: 'cancelRebind' }, { do: 'engine', action: 'resetBindings' }, { do: 'engine', action: 'resetBindings', input: 'jump' }]))).toEqual([]);
    expect(errs(docWith({ do: 'engine', action: 'rebind' })).map((e) => e.path)).toEqual(['/root/onClick/input']);
    expect(errs(docWith({ do: 'engine', action: 'rebind', input: 'jump', device: 'mouse', index: 9, part: 'in', policy: 'maybe' })).map((e) => e.path).sort()).toEqual(['/root/onClick/device', '/root/onClick/index', '/root/onClick/part', '/root/onClick/policy']);
  });
});

describe('the setSetting engine action', () => {
  const docWith = (onClick: unknown): unknown => ({ uiDocumentId: 'opts', name: 'Options', root: { type: 'button', text: 'x', onClick } });
  it('sets the frame-rate cap to 30, 60, 120 or none, or steps through them', () => {
    expect(errs(docWith([{ do: 'engine', action: 'setSetting', setting: 'frameRateCap', value: 30 }, { do: 'engine', action: 'setSetting', setting: 'frameRateCap', value: 'none' }, { do: 'engine', action: 'setSetting', setting: 'frameRateCap', step: -1 }]))).toEqual([]);
    expect(errs(docWith({ do: 'engine', action: 'setSetting', setting: 'frameRateCap', value: 0.5 })).map((e) => e.path)).toEqual(['/root/onClick/value']);
    expect(errs(docWith([{ do: 'engine', action: 'setSetting', setting: 'padStyle', value: 'playstation' }, { do: 'engine', action: 'setSetting', setting: 'padStyle', step: 1 }]))).toEqual([]);
    expect(errs(docWith({ do: 'engine', action: 'setSetting', setting: 'padStyle', value: 'sega' })).map((e) => e.path)).toEqual(['/root/onClick/value']);
    expect(errs(docWith({ do: 'engine', action: 'setSetting', setting: 'music', value: 60 })).map((e) => e.path)).toEqual(['/root/onClick/value']);
    expect(errs(docWith({ do: 'engine', action: 'setSetting', setting: 'fps' })).map((e) => e.path)).toEqual(['/root/onClick/setting']);
  });
  it('sets a graphics setting to one of its values, or steps through them; the graphics action opens the menu of them', () => {
    const set = (setting: string, value: unknown): string[] => errs(docWith({ do: 'engine', action: 'setSetting', setting, value })).map((e) => e.path);
    for (const [setting, value] of [['bloom', 'off'], ['reflections', 'high'], ['shadows', 1024], ['drawDistance', 1.2], ['groundCover', 0], ['textureMemory', 'auto'], ['antialias', 'taau'], ['quality', 'auto']] as const) expect(set(setting, value), setting).toEqual([]);
    for (const [setting, value] of [['bloom', 0.5], ['reflections', 'low'], ['shadows', 1000], ['drawDistance', 9], ['antialias', 'msaa']] as const) expect(set(setting, value), setting).toEqual(['/root/onClick/value']);
    expect(errs(docWith([{ do: 'engine', action: 'setSetting', setting: 'surfaceRelief', step: 1 }, { do: 'engine', action: 'graphics' }]))).toEqual([]);
  });
  it('sets how strongly the gamepad answers, from 0 (not at all) to 1', () => {
    for (const setting of ['rumble', 'triggerEffects']) {
      for (const value of [0, 0.5, 1]) expect(errs(docWith({ do: 'engine', action: 'setSetting', setting, value })), `${setting} ${value}`).toEqual([]);
      for (const value of [50, -1, 'on', true]) expect(errs(docWith({ do: 'engine', action: 'setSetting', setting, value })).map((e) => e.path), `${setting} ${value}`).toEqual(['/root/onClick/value']);
    }
  });
  it('sets how the player looks around: how many times as fast, and which way up is', () => {
    const set = (setting: string, value: unknown): string[] => errs(docWith({ do: 'engine', action: 'setSetting', setting, value })).map((e) => e.path);
    for (const [setting, value] of [['stickLookSpeed', 0.1], ['mouseLookSpeed', 5], ['stickLookInvert', 'on'], ['mouseLookInvert', 'off']] as const) expect(set(setting, value), setting).toEqual([]);
    for (const [setting, value] of [['stickLookSpeed', 0], ['mouseLookSpeed', 'fast'], ['stickLookInvert', 1]] as const) expect(set(setting, value), setting).toEqual(['/root/onClick/value']);
  });
  it('goes with a button that asks to use the gamepad directly', () => {
    expect(errs(docWith({ do: 'engine', action: 'connectPad' }))).toEqual([]);
    expect(errs(docWith({ do: 'engine', action: 'connectGamepad' })).map((e) => e.path)).toEqual(['/root/onClick/action']);
  });
});

describe('bindable offset, opacity and rotation; list keys; scale modes', () => {
  const docWith = (root: unknown, scale?: unknown): unknown => ({ uiDocumentId: 'fx', name: 'Fx', ...(scale !== undefined ? { scale } : {}), root });
  it('an offset axis, the opacity and the rotation are numbers or bindings in range', () => {
    expect(errs(docWith({ type: 'panel', offset: [{ bind: 'p.x' }, 4], opacity: { bind: 'p.a' }, rotation: -720 }))).toEqual([]);
    expect(errs(docWith({ type: 'panel', offset: [1, 2, 3], opacity: 1.5, rotation: UI_LIMITS.degrees + 1 })).map((e) => e.path).sort()).toEqual(['/root/offset', '/root/opacity', '/root/rotation']);
    expect(errs(docWith({ type: 'panel', offset: [{ bind: 'bad path!' }, 0] })).map((e) => e.path)).toEqual(['/root/offset/0/bind']);
  });
  it('a list keys its items by a path inside them; scale modes cover and expand', () => {
    expect(errs(docWith({ type: 'list', items: { bind: 'slots' }, itemKey: 'id', template: { type: 'text', text: 'x' } }, { reference: [1920, 1080], mode: 'cover' }))).toEqual([]);
    expect(errs(docWith({ type: 'panel' }, { reference: [1920, 1080], mode: 'expand' }))).toEqual([]);
    expect(errs(docWith({ type: 'list', items: { bind: 'slots' }, itemKey: '$item.id', template: { type: 'text', text: 'x' } }, { reference: [1920, 1080], mode: 'stretch' })).map((e) => e.path).sort()).toEqual(['/root/itemKey', '/scale/mode']);
    expect(errs(docWith({ type: 'text', text: 'x', itemKey: 'id' })).map((e) => e.path)).toEqual(['/root/itemKey']);
  });
  it('any widget with an id may be draggable or a drop target', () => {
    expect(errs(docWith({ type: 'panel', children: [{ id: 'a', type: 'button', text: 'x', draggable: true, dropTarget: true }, { id: 'b', type: 'image', image: 'tex-a', draggable: false }] }))).toEqual([]);
    expect(errs(docWith({ type: 'panel', children: [{ type: 'panel', draggable: true }, { type: 'text', text: 'x', dropTarget: true }, { id: 'c', type: 'panel', draggable: 1 }] })).map((e) => e.path).sort()).toEqual(['/root/children/0/id', '/root/children/1/id', '/root/children/2/draggable']);
  });
  it('a panel, stack, grid or list clips; a clipped stack or list scrolls (a number or a binding) and may stick to its end', () => {
    const list = { type: 'list', items: { bind: 'log' }, template: { type: 'text', text: 'x' } };
    expect(errs(docWith({ type: 'panel', clip: true, children: [{ type: 'grid', columns: 2, clip: true }, { type: 'stack', clip: true, scroll: 40 }, { ...list, clip: true, stickToEnd: true, scroll: { bind: 'log.back' } }] }))).toEqual([]);
    expect(errs(docWith({ type: 'panel', children: [{ type: 'stack', scroll: 4 }, { ...list, stickToEnd: true }, { type: 'grid', columns: 2, clip: true, scroll: 4 }, { type: 'text', text: 'x', clip: true }, { type: 'stack', clip: 1, scroll: -1 }] })).map((e) => e.path).sort()).toEqual([
      '/root/children/0/scroll',
      '/root/children/1/stickToEnd',
      '/root/children/2/scroll',
      '/root/children/3/clip',
      '/root/children/4/clip',
      '/root/children/4/scroll',
      '/root/children/4/scroll',
    ]);
  });
});

describe('UI sounds', () => {
  it('a widget, a style (not its states) and the document name click, hover and focus sounds; each is an audio asset', () => {
    const d = {
      uiDocumentId: 'menu', name: 'Menu', sounds: { click: 'snd-click', focus: 'snd-move' },
      styles: { btn: { background: '#000000', sounds: { hover: 'snd-hover' }, hover: { background: '#111111' } } },
      root: { type: 'button', text: 'Go', style: 'btn', sounds: { click: 'snd-go' } },
    };
    expect(errs(d)).toEqual([]);
    expect(errs({ ...d, root: { type: 'button', sounds: { tap: 'x', click: 'Bad Id' } } }).map((e) => e.path).sort()).toEqual(['/root/sounds/click', '/root/sounds/tap']);
    expect(errs({ ...d, styles: { btn: { hover: { sounds: { click: 'snd-click' } } } } }).map((e) => e.path)).toEqual(['/styles/btn/hover/sounds']);
    expect(uiAssetRefs([d as UiDocument], []).sounds).toEqual(['snd-click', 'snd-go', 'snd-hover', 'snd-move']);
    const e: ModelErrorV2[] = [];
    validateUiReferences({ uiDocuments: [d] }, e, (id) => (id === 'snd-go' ? 'texture' : 'audio'));
    expect(e.map((x) => x.path)).toEqual(['/uiDocuments/0/root/sounds/click']);
  });
});

describe('UI quit engine action', () => {
  it('accepts quit as a non-deprecated engine action', () => {
    expect(errs({ uiDocumentId: 'quit-doc', name: 'Quit', root: { type: 'button', text: 'Quit', onClick: { do: 'engine', action: 'quit' } } })).toEqual([]);
  });
});

describe('UI preloadImages', () => {
  it('validates unique texture asset ids within limit, checks references, ships in uiAssetRefs, and preserves canonical form', () => {
    const d = doc({ preloadImages: ['atlas-a', 'atlas-b'] });
    expect(errs(d)).toEqual([]);
    expect(uiAssetRefs([d], []).textures).toEqual(['atlas-a', 'atlas-b', 'tex-star']);
    expect(JSON.parse(JSON.stringify(canonicalUiDocument(d))).preloadImages).toEqual(['atlas-a', 'atlas-b']);

    const refErrs: ModelErrorV2[] = [];
    validateUiReferences({ uiDocuments: [d] }, refErrs, (id) => (id === 'atlas-a' || id === 'tex-star' ? 'texture' : id === 'atlas-b' ? 'texture (KTX2)' : 'audio'));
    expect(refErrs.map((e) => e.path)).toEqual(['/uiDocuments/0/preloadImages/1']);

    const missingErrs: ModelErrorV2[] = [];
    validateUiReferences({ uiDocuments: [doc({ preloadImages: ['snd-a'] })] }, missingErrs, (id) => (id === 'tex-star' ? 'texture' : 'audio'));
    expect(missingErrs.map((e) => e.code)).toEqual(['asset_reference_missing']);

    expect(errs(doc({ preloadImages: 'not-array' as unknown as string[] })).map((e) => e.path)).toEqual(['/preloadImages']);
    expect(errs(doc({ preloadImages: ['Bad Id', 'ok-id', 'ok-id'] })).map((e) => e.code).sort()).toEqual(['id_duplicate', 'id_invalid']);
    const tooMany = Array.from({ length: UI_LIMITS.icons + 1 }, (_, i) => `tex-${i}`);
    expect(errs(doc({ preloadImages: tooMany })).map((e) => e.code)).toEqual(['limits_exceeded']);
  });
});

describe('a UI document for each player', () => {
  const one = { max: 4 };
  const split = { ...one, screen: { mode: 'split' as const } };
  const shows: UiDocument = { uiDocumentId: 'health', name: 'Health', root: { type: 'bar', value: { bind: 'hp' } } };

  it('a game with a picture for each player gives each of them what only shows something, and all of them once what somebody uses', () => {
    expect(uiDocumentPerPlayer(shows, split)).toBe(true);
    const used: Partial<UiDocument>[] = [
      { modal: true },
      { focus: true },
      { root: { type: 'panel', children: [{ type: 'button', text: 'OK' }] } },
      { root: { type: 'list', items: { bind: 'chat' }, template: { type: 'input' } } },
      { root: { type: 'panel', children: [{ type: 'text', text: 'Map', focusable: true }] } },
    ];
    for (const over of used) expect(uiDocumentPerPlayer({ ...shows, ...over }, split)).toBe(false);
  });

  it('one picture for all of them, or no players at all, has it once', () => {
    expect(uiDocumentPerPlayer(shows, one)).toBe(false);
    expect(uiDocumentPerPlayer(shows, undefined)).toBe(false);
  });

  it('the document may say so itself, where there are players', () => {
    const own = { ...shows, modal: true, perPlayer: true };
    expect(errs(own)).toEqual([]);
    expect(canonicalUiDocument(own).perPlayer).toBe(true);
    expect([uiDocumentPerPlayer(own, split), uiDocumentPerPlayer(own, one), uiDocumentPerPlayer(own, undefined)]).toEqual([true, true, false]);
    expect(uiDocumentPerPlayer({ ...shows, perPlayer: false }, split)).toBe(false);
    expect(errs({ ...shows, perPlayer: 'yes' }).map((e) => e.path)).toEqual(['/perPlayer']);
    expect(canonicalUiDocument({ ...own, mirror: true }).mirror).toBe(true);
    expect(errs({ ...own, mirror: 1 as never }).map((e) => e.path)).toEqual(['/mirror']);
    expect(uiDocumentsForRuntime([own], split)).toEqual([{ uiDocumentId: 'health', layer: 0, modal: true, perPlayer: true }]);
    expect(uiDocumentsForRuntime([own])).toEqual([{ uiDocumentId: 'health', layer: 0, modal: true }]);
  });
});
