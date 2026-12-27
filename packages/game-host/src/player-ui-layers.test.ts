/**
 * The project UI of several players at one machine: each has their part of the screen with the documents each of them
 * has, filled with their own values; what is there once lies over all of it. Drawn on a stand-in page.
 */
import type { PlayerView, UiDocument, UiEventRecord, UiOutput } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import type { UiEdges } from './dom';
import type { PlacedCharacters } from './host-players';
import { createPlayerUiLayers, type UiSeat, type ViewProjector } from './player-ui-layers';
import { El, elementsOf, fakeDom, lieAt, widgetOf } from './test-dom';
import type { UiHitTarget } from './ui-hit';

const HUD: UiDocument = {
  uiDocumentId: 'hud',
  name: 'HUD',
  root: {
    type: 'panel',
    children: [
      { id: 'hp', type: 'text', text: '{hp} of {best}' },
      { id: 'who', type: 'text', text: '{$flow.player.name} {$flow.health.ann.current}' },
      { id: 'jump', type: 'text', text: '{action:jump} {$flow.prompts}' },
      { id: 'tag', type: 'text', text: 'v', worldAnchor: { entity: 'ann' } },
      { id: 'chest', type: 'text', text: 'opens', worldAnchor: { entity: 'chest' } },
    ],
  },
};
const BAG: UiDocument = {
  uiDocumentId: 'bag',
  name: 'Bag',
  modal: true,
  actionMap: 'bag',
  onCancel: { do: 'hide', doc: 'bag' },
  root: { type: 'stack', direction: 'column', children: ['sword', 'potion'].map((id) => ({ id, type: 'button' as const, text: id, onClick: { do: 'event' as const, name: 'take', value: id } })) },
};
const MENU: UiDocument = {
  uiDocumentId: 'menu',
  name: 'Menu',
  layer: 5,
  modal: true,
  actionMap: 'ui',
  root: { type: 'panel', children: [{ id: 'go', type: 'button', text: '{who} goes', onClick: { do: 'event', name: 'go' } }, { id: 'mark', type: 'text', text: 'here', worldAnchor: { point: [1, 2, 3], clamp: true } }] },
};

const NONE: UiEdges = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
const LEFT = { left: 0, top: 0, width: 498, height: 500 };
const RIGHT = { left: 502, top: 0, width: 498, height: 500 };
const WHOLE = { left: 0, top: 0, width: 1000, height: 500 };

const who = (slot: number, name: string, entityId: string | null = name.toLowerCase()): PlayerView => ({ slot, id: name.toLowerCase(), name, local: true, entityId });

function screen(perPlayer: readonly string[] = ['hud', 'bag'], documents: readonly UiDocument[] = [HUD, BAG, MENU]) {
  const container = new El('div');
  const events: UiEventRecord[] = [];
  const maps: unknown[] = [];
  const now = {
    players: [who(1, 'Ann'), who(2, 'Bob')] as readonly PlayerView[],
    placed: { players: new Set(['ann', 'bob']), away: new Set() } as PlacedCharacters,
    seats: [{ slot: 1, view: 'main', part: LEFT }, { slot: 2, view: 'player-2', part: RIGHT }] as readonly UiSeat[],
    flow: { health: { ann: { current: 9, max: 10 }, bob: { current: 3, max: 10 } }, prompts: 'Space jumps' } as Record<string, unknown>,
    named: new Map([[1, { prompts: 'Space jumps' }], [2, { prompts: 'A jumps' }]]) as Map<number, Record<string, unknown>>,
  };
  const layers = createPlayerUiLayers(
    {
      dom: fakeDom as never,
      container: container as never,
      documents,
      readArtifact: async () => new ArrayBuffer(0),
      queueEvent: (e) => events.push(e),
      engineAction: () => undefined,
      viewport: () => ({ width: 1000, height: 500 }),
      setActiveMaps: (m) => maps.push(m),
      glyph: () => ({ label: 'Space', icon: '', url: '' }),
      glyphKey: () => '0',
      flowValues: () => now.flow,
    },
    {
      perPlayer: new Set(perPlayer),
      players: () => now.players,
      placed: () => now.placed,
      seats: () => now.seats,
      page: () => ({ width: 1000, height: 500 }),
      of: (slot) => ({ glyph: () => ({ label: slot === 1 ? 'Space' : 'A', icon: '', url: '' }), setActiveMaps: (m) => maps.push([slot, m]) }),
      flow: (slot) => now.named.get(slot) ?? {},
    },
  );
  const part = (slot: number | string): El | undefined => elementsOf(container, (e) => e.attrs['data-tl-ui-player'] === String(slot))[0];
  /** What each part shows of a widget, and what lies over the whole screen. */
  const says = (id: string): Record<string, string> =>
    Object.fromEntries(elementsOf(container, (e) => e.attrs['data-widget'] === id).map((e) => [elementsOf(container, (p) => p.attrs['data-tl-ui-player'] !== undefined && p.all().includes(e))[0]?.attrs['data-tl-ui-player'] ?? 'all', e.text()]));
  const apply = (o: Partial<UiOutput>): void => {
    layers.applyOutput({ set: [], commands: [], ...o });
    layers.frame();
  };
  return { layers, container, events, maps, now, part, says, apply };
}

const shown = (...docs: string[]) => docs.map((doc) => ({ doc, layer: doc === 'menu' ? 5 : 0, modal: doc !== 'hud' }));

describe('the interface of several players at one machine', () => {
  it('each has their own part, with their own values before everybody\'s, and what names a device named as on theirs', () => {
    const s = screen();
    s.apply({ set: [['best', 7], ['hp', 1]], shown: shown('hud'), players: [{ slot: 1, set: [['hp', 9]], shown: shown('hud'), commands: [] }, { slot: 2, set: [], shown: shown('hud'), commands: [] }] });
    expect(s.says('hp')).toEqual({ 1: '9 of 7', 2: '1 of 7' });
    expect([s.part(1)!.style['cssText'], s.part(2)!.style['cssText']]).toEqual([expect.stringContaining('left:0px;top:0px;width:498px;height:500px'), expect.stringContaining('left:502px;top:0px')]);
    // A document made for one player's character shows each their own.
    expect(s.says('who')).toEqual({ 1: 'Ann 9', 2: 'Bob 3' });
    const button = (slot: number): string | undefined => widgetOf(s.part(slot)!, 'jump').all().map((e) => e.attrs['data-glyph']).find((g) => g !== undefined);
    expect([s.says('jump'), button(1), button(2)]).toEqual([{ 1: ' Space jumps', 2: ' A jumps' }, 'Space', 'A']);
    s.apply({ set: [['best', 8]], players: [{ slot: 2, set: [['hp', 4]], commands: [] }] });
    expect(s.says('hp')).toEqual({ 1: '9 of 8', 2: '4 of 8' });
    // A gamepad of another make, another character: only what is named changes.
    s.now.named.set(2, { prompts: 'Cross jumps' });
    s.now.players = [who(1, 'Ann'), who(2, 'Bob', 'ann-2')];
    s.now.flow = { ...s.now.flow, health: { ann: { current: 8, max: 10 }, 'ann-2': { current: 2, max: 10 } } };
    s.layers.frame();
    expect([s.says('who'), s.says('jump')]).toEqual([{ 1: 'Ann 8', 2: 'Bob 2' }, { 1: ' Space jumps', 2: ' Cross jumps' }]);
    expect(s.layers.observe()).toMatchObject({ shown: [], players: [{ player: 1, shown: ['hud'] }, { player: 2, shown: ['hud'] }] });
    s.layers.dispose();
    expect(s.container.children).toEqual([]);
  });

  it('who comes begins with what shows, who leaves takes their part along, and the rest move over', () => {
    const s = screen();
    s.now.players = [who(1, 'Ann')];
    s.now.seats = [{ slot: 1, view: 'main', part: WHOLE }];
    s.apply({ set: [['hp', 5], ['best', 5]], shown: shown('hud'), players: [{ slot: 1, set: [], shown: shown('hud'), commands: [] }] });
    const first = s.part(1);
    expect(s.says('hp')).toEqual({ 1: '5 of 5' });
    s.apply({ players: [{ slot: 2, set: [['hp', 2]], shown: shown('hud', 'bag'), commands: [] }] });
    expect(s.part(2)).toBeUndefined();
    s.now.players = [who(1, 'Ann'), who(2, 'Bob')];
    s.now.seats = [{ slot: 1, view: 'main', part: LEFT }, { slot: 2, view: 'player-2', part: RIGHT }];
    s.layers.frame();
    expect(s.says('hp')).toEqual({ 1: '5 of 5', 2: '2 of 5' });
    expect(s.says('sword')).toEqual({ 2: 'sword' });
    expect(s.part(1)).toBe(first);
    expect(first!.style['cssText']).toContain('width:498px');
    s.now.players = [who(2, 'Bob')];
    s.now.seats = [{ slot: 2, view: 'main', part: WHOLE }];
    s.apply({ players: [{ slot: 1, gone: true, set: [], commands: [] }] });
    expect([s.part(1), s.says('hp')]).toEqual([undefined, { 2: '2 of 5' }]);
    // Somebody sits down with the number that is free: the one who stayed is the first now, and what is there once is about them.
    s.now.players = [who(1, 'Cat'), who(2, 'Bob')];
    s.now.seats = [{ slot: 2, view: 'main', part: LEFT }, { slot: 1, view: 'player-1', part: RIGHT }];
    s.apply({ shown: shown('hud', 'menu'), players: [{ slot: 1, set: [['who', 'Cat'], ['hp', 7]], shown: shown('hud'), commands: [] }, { slot: 2, set: [['who', 'Bob']], commands: [] }] });
    expect([s.says('hp'), s.says('go')]).toEqual([{ 1: '7 of 5', 2: '2 of 5' }, { all: 'Bob goes' }]);
    expect(s.part(2)!.style['cssText']).toContain('left:0px;top:0px;width:498px');
    // A press without a number is the first one's, and stays without (whoever hears it knows who that is); the other's says whose it is.
    s.layers.handleEdges({ ...NONE, submit: true });
    expect(s.events.at(-1)).toEqual({ kind: 'click', doc: 'menu', widget: 'go', name: 'go' });
    s.layers.handleEdges({ ...NONE, submit: true, player: 1 });
    expect(s.events.at(-1)).toMatchObject({ doc: 'menu', name: 'go', player: 1 });
    s.now.players = [who(2, 'Bob')];
    s.now.seats = [{ slot: 2, view: 'main', part: WHOLE }];
    s.apply({ shown: shown('hud'), players: [{ slot: 1, gone: true, set: [], commands: [] }] });
    // Nobody: the screen is the next one's, with everybody's.
    s.now.players = [];
    s.now.seats = [{ slot: null, view: 'main', part: WHOLE }];
    s.apply({ players: [{ slot: 2, gone: true, set: [], commands: [] }] });
    expect([s.part(2), s.says('hp')]).toEqual([undefined, { '': '5 of 5' }]);
  });

  it('a bag one of them opened is theirs alone: their buttons go to it, the others play on', () => {
    const s = screen();
    s.apply({ shown: shown('hud'), players: [{ slot: 1, set: [], shown: shown('hud'), commands: [] }, { slot: 2, set: [], shown: shown('hud', 'bag'), commands: [] }] });
    expect(s.maps.filter((m) => (Array.isArray(m) ? m[1] : m) !== null)).toEqual([[2, ['bag']]]);
    expect(s.layers.hasFocus()).toBe(true);
    // The first player's edges have no number: they are left, for the game's own menu.
    const theirs = { ...NONE, submit: true, pause: true };
    expect(s.layers.handleEdges(theirs)).toEqual(theirs);
    expect(s.events).toEqual([]);
    expect(s.layers.handleEdges({ ...NONE, down: true, player: 2 })).toMatchObject({ down: false });
    s.layers.handleEdges({ ...NONE, submit: true, player: 2 });
    const theirsIn = { doc: 'bag', widget: 'potion', player: 2, own: true };
    expect(s.events).toEqual([{ ...theirsIn, kind: 'focus', name: '' }, { ...theirsIn, kind: 'click', name: 'take', value: 'potion' }]);
    s.layers.handleEdges({ ...NONE, cancel: true, player: 2 });
    expect(s.events.at(-1)).toMatchObject({ kind: 'hide', doc: 'bag', player: 2, own: true });
    s.apply({ players: [{ slot: 2, set: [], shown: shown('hud'), commands: [] }] });
    expect([s.maps.at(-1), s.layers.hasFocus()]).toEqual([[2, null], false]);
  });

  it('what is there once is driven by whoever presses, before anybody\'s own', () => {
    const s = screen();
    s.apply({
      set: [['who', 'nobody']],
      shown: shown('menu'),
      players: [{ slot: 1, set: [], shown: [], commands: [] }, { slot: 2, set: [['who', 'Bob']], shown: shown('bag'), commands: [] }],
    });
    // It reads what one of them has where everybody's says something else.
    expect(s.says('go')).toEqual({ all: 'Bob goes' });
    expect(s.maps).toEqual(expect.arrayContaining([['ui'], [2, ['bag']]]));
    s.layers.handleEdges({ ...NONE, submit: true, player: 2 });
    s.layers.handleEdges({ ...NONE, submit: true });
    expect(s.events.map((e) => [e.doc, e.name, e.player, e.own])).toEqual([['menu', 'go', 2, undefined], ['menu', 'go', undefined, undefined]]);
  });

  it('the pointer finds what lies in a part, and a click there is that player\'s', () => {
    const s = screen();
    s.apply({ shown: [], players: [{ slot: 1, set: [], shown: [], commands: [] }, { slot: 2, set: [], shown: shown('bag'), commands: [] }] });
    lieAt(widgetOf(s.container, 'sword'), 600, 100, 200, 50);
    s.layers.frame();
    const [target, behind] = s.layers.hitTargets().filter((t) => t.rect[2] > 0) as [UiHitTarget, UiHitTarget];
    expect([target.key, behind.key]).toEqual([expect.stringMatching(/^2\/sim:bag#\d+$/), '2/sim:bag#backdrop']);
    // In fractions of the page; what lies behind a modal document of theirs is their part.
    expect([target.rect, behind.rect]).toEqual([[0.6, 0.2, 0.2, 0.1], [0.502, 0, 0.498, 1]]);
    expect(s.layers.click(target.key)).toBe(true);
    expect(s.events).toEqual([expect.objectContaining({ widget: 'sword', player: 2, own: true })]);
    expect(s.layers.elements().filter((e) => e.widget === 'sword')).toEqual([expect.objectContaining({ player: 2, doc: 'bag', rect: [0.6, 0.2, 0.2, 0.1] })]);
    expect(s.layers.click('9/sim:bag#1')).toBe(false);
  });

  it('what hangs in the world is where that player sees it; what is there once hangs where the first of them does', () => {
    const s = screen();
    s.apply({ shown: shown('menu'), players: [1, 2].map((slot) => ({ slot, set: [], shown: shown('hud'), commands: [] })) });
    const asked: unknown[] = [];
    /** Where each view has a place on the page. */
    const at: Record<string, [number, number, number, number]> = { main: [0.25, 0.5, 1, 1], 'player-2': [0.75, 0.2, 1, 1] };
    const project: ViewProjector = (target, out, view = 'main') => {
      asked.push([view, target.entityId ?? target.point]);
      out.splice(0, 4, ...at[view]!);
      return true;
    };
    s.layers.updateAnchors(project);
    const place = (slot: number): string[] => ((e) => [e.style['left']!, e.style['top']!, e.attrs['data-anchor']!])(widgetOf(s.part(slot)!, 'tag'));
    // In a part of their own: px from its corner. Each part's marker is over its own player's character.
    expect([place(1), place(2)]).toEqual([['250px', '250px', 'on'], ['248px', '100px', 'on']]);
    expect(asked.filter((a) => (a as unknown[])[1] !== 'chest')).toEqual([['main', [1, 2, 3]], ['main', 'ann'], ['player-2', 'bob']]);
    const mark = widgetOf(s.container, 'mark');
    expect([mark.style['left'], mark.style['top']]).toEqual(['250px', '250px']);
    // The first of them turned away, or it is where the other's picture lies over theirs: the other sees it.
    for (const away of [[0.25, 0.5, 0, 0], [0.8, 0.5, 1, 0]] as const) {
      at['main'] = [...away];
      s.layers.updateAnchors(project);
      expect([mark.style['left'], mark.style['top'], place(1)[2]]).toEqual(['750px', '100px', 'offscreen']);
    }
  });

  it('what is made for a character of a player who is away, or drives something else, is each other player\'s own all the same; nothing hangs on who is away', () => {
    const name: UiDocument = { uiDocumentId: 'name', name: 'Name', root: { type: 'panel', children: [{ id: 'over', type: 'text', text: 'Ann', worldAnchor: { entity: 'ann' } }, { id: 'left', type: 'text', text: '{$flow.health.ann.current}' }] } };
    const s = screen(['hud'], [HUD, name]);
    const project: ViewProjector = (target, out) => (out.splice(0, 4, ...(({ ann: [0.1, 0.1], bob: [0.3, 0.6], cart: [0.7, 0.2] } as Record<string, number[]>)[target.entityId ?? ''] ?? [0, 0]), 1, 1), true);
    const place = (id: string, of: El = s.container): string[] => ((e) => [e.style['left']!, e.style['top']!, e.attrs['data-anchor']!])(widgetOf(of, id));
    s.now.seats = [{ slot: 2, view: 'main', part: WHOLE }];
    s.now.players = [who(2, 'Bob')];
    s.now.placed = { players: new Set(['ann', 'bob']), away: new Set(['ann']) };
    s.apply({ shown: shown('name'), players: [{ slot: 2, set: [], shown: shown('hud'), commands: [] }] });
    s.layers.updateAnchors(project);
    expect([place('tag', s.part(2)), s.says('who')]).toEqual([['300px', '300px', 'on'], { 2: 'Bob 3' }]);
    // (What is there once is about the character it names.)
    expect([place('over')[2], s.says('left')]).toEqual(['offscreen', { all: '9' }]);
    // Ann is back, in a cart: her character stands where she left it.
    s.now.players = [who(2, 'Bob'), { ...who(1, 'Ann'), entityId: 'cart' }];
    s.now.placed = { players: new Set(['ann', 'bob']), away: new Set() };
    s.now.seats = [{ slot: 2, view: 'main', part: LEFT }, { slot: 1, view: 'player-1', part: RIGHT }];
    s.apply({ players: [{ slot: 1, set: [], shown: shown('hud'), commands: [] }] });
    s.layers.updateAnchors(project);
    expect([place('tag', s.part(2)), place('tag', s.part(1)), place('over')]).toEqual([['300px', '300px', 'on'], ['198px', '100px', 'on'], ['100px', '50px', 'on']]);
    // What somebody drives that is no character is itself for everybody.
    expect(s.says('who')).toEqual({ 1: 'Ann 9', 2: 'Bob 3' });
  });

  it('what hangs in the world leaves a player\'s part where their picture is not there: one for everybody, or a slanted half', () => {
    const s = screen();
    const hud = [1, 2].map((slot) => ({ slot, set: [], shown: shown('hud'), commands: [] }));
    const everybodys = { middle: [500, 250], outline: [[0, 0], [1000, 0], [1000, 500], [0, 500]] } as const;
    s.now.seats = [{ slot: 1, view: 'main', part: LEFT, seen: everybodys }, { slot: 2, view: 'player-2', part: RIGHT, seen: everybodys }];
    s.apply({ players: hud });
    /** Where a character is on the page. */
    const at: Record<string, [number, number]> = { ann: [0.8, 0.5], bob: [0.1, 0.2] };
    const project: ViewProjector = (target, out) => (out.splice(0, 4, ...(at[target.entityId ?? ''] ?? [0.5, 0.5]), 1, 1), true);
    const place = (slot: number, id = 'tag'): string[] => ((e) => [e.style['left']!, e.style['top']!, e.attrs['data-anchor']!])(widgetOf(s.part(slot)!, id));
    s.layers.updateAnchors(project);
    // (Px from the corner of the part the widget belongs to.)
    expect([place(1), place(2)]).toEqual([['800px', '250px', 'on'], ['-402px', '100px', 'on']]);
    // Seen all over the picture, and what is the player's part whatever is seen of it.
    expect(s.part(2)!.style['cssText']).toContain("clip-path:path('M0 0L498 0L498 500L0 500ZM-502 0L498 0L498 500L-502 500Z');");
    expect([s.part(2)!.style['cssText']!.includes('overflow'), s.part(2)!.attrs['data-tl-ui-leaves']]).toEqual([false, '1']);
    // Both have the same over the same place of the one picture: it is there once.
    expect([place(1, 'chest')[2], place(2, 'chest')[2]]).toEqual(['on', 'offscreen']);

    // The line turned: the first one's picture is the lower right half now.
    s.now.seats = [
      { slot: 1, view: 'main', part: LEFT, seen: { middle: [667, 333], outline: [[1000, 0], [1000, 500], [0, 500]] } },
      { slot: 2, view: 'player-2', part: RIGHT, seen: { middle: [333, 167], outline: [[0, 0], [1000, 0], [0, 500]] } },
    ];
    s.layers.updateAnchors(project);
    expect([place(1), place(2)]).toEqual([['800px', '250px', 'on'], ['-402px', '100px', 'on']]);
    expect(s.part(1)!.style['cssText']).toContain('M1000 0L1000 500L0 500Z');
    expect([place(1, 'chest')[2], place(2, 'chest')[2]]).toEqual(['on', 'on']);
    at['ann'] = [0.2, 0.2];
    s.layers.updateAnchors(project);
    expect(place(1)[2]).toBe('offscreen');
    // Back in parts of their own, nothing leaves them.
    s.now.seats = [{ slot: 1, view: 'main', part: LEFT }, { slot: 2, view: 'player-2', part: RIGHT }];
    s.apply({});
    expect([s.part(1)!.style['cssText']!.includes('overflow:hidden'), s.part(1)!.attrs['data-tl-ui-leaves']]).toEqual([true, '0']);
  });

  it('a mirrored HUD is in everybody\'s own corner, whoever comes or leaves', () => {
    const text = (id: string, rest: object): UiDocument['root'] => ({ id, type: 'text', text: id, ...rest });
    const doc: UiDocument = {
      uiDocumentId: 'hud',
      name: 'HUD',
      mirror: true,
      root: {
        type: 'panel', stretch: 'both', margin: [1, 2, 3, 4], children: [
          text('corner', { anchor: [0, 0], offset: [16, 8] }),
          text('low', { anchor: [0.25, 1], pivot: [0, 1], offset: [{ bind: 'x' }, -8] }),
          text('line', { stretch: 'x', margin: [10, 0, 30, 0], offset: [0, 5] }),
          text('turned', { anchor: [0.5, 0], rotation: 30 }),
          { id: 'piece', type: 'panel', size: [80, 20], anchor: [0, 0], offset: [4, 4], children: [text('inside', { anchor: [0, 0], offset: [3, 3] })] },
          text('over', { worldAnchor: { entity: 'ann' } }),
        ],
      },
    };
    const s = screen(['hud'], [doc, { ...doc, uiDocumentId: 'plain', mirror: false }]);
    /** From where it hangs: its place from the left or the right, from the top or the bottom, and what its pivot moves it by. */
    const at = (slot: number, id: string): string => {
      const { style } = widgetOf(s.part(slot)!, id);
      const from = (side: string): string => (style[side] === undefined || style[side] === '' ? '' : `${side} ${style[side]}`);
      return [...['left', 'right', 'top', 'bottom'].map(from), style['transform'] ?? '', style['transform-origin'] ?? ''].filter((x) => x !== '').join(', ').replaceAll('calc(0% + ', '(');
    };
    const all = ['corner', 'low', 'line', 'turned', 'piece', 'inside', 'over'];
    s.apply({ set: [['x', 5]], players: [1, 2].map((slot) => ({ slot, set: [], shown: shown('hud'), commands: [] })) });
    const ann = all.map((id) => at(1, id));
    expect(ann.slice(0, 5)).toEqual([
      'left (16px), top (8px), translate(0%, 0%)',
      'left calc(25% + 5px), top calc(100% + -8px), translate(0%, -100%)',
      'left 10px, right 30px, top (5px), translate(0px, 0%)',
      'left calc(50% + 0px), top (0px), translate(-50%, 0%), 0px 0px',
      'left (4px), top (4px), translate(0%, 0%)',
    ]);
    // Bob's part is at the right.
    expect(all.map((id) => at(2, id))).toEqual([
      'right (16px), top (8px), translate(0%, 0%)',
      'right calc(25% + 5px), top calc(100% + -8px), translate(0%, -100%)',
      'left 30px, right 10px, top (5px), translate(0px, 0%)',
      'right calc(50% + 0px), top (0px), translate(50%, 0%), 100% 0px',
      'right (4px), top (4px), translate(0%, 0%)',
      ann[5], // a piece is the same inside
      ann[6],
    ]);
    // Two more come: Bob's part is the one above at the right, and theirs are below.
    const part = (left: number, top: number): UiSeat['part'] => ({ left, top, width: 498, height: 248 });
    s.now.players = [who(1, 'Ann'), who(2, 'Bob'), who(3, 'Cid'), who(4, 'Dora')];
    s.now.seats = [part(0, 0), part(502, 0), part(0, 252), part(502, 252)].map((p, i) => ({ slot: i + 1, view: i === 0 ? 'main' : `player-${i + 1}`, part: p }));
    s.apply({ players: [3, 4].map((slot) => ({ slot, set: [['x', 7]], shown: shown('hud'), commands: [] })) });
    expect([1, 2, 3, 4].map((slot) => at(slot, 'corner').replace(/, translate.*/, ''))).toEqual(['left (16px), top (8px)', 'right (16px), top (8px)', 'left (16px), bottom (8px)', 'right (16px), bottom (8px)']);
    expect(at(4, 'low')).toBe('right calc(25% + 7px), bottom calc(100% + -8px), translate(0%, 100%)');
    // Bob is alone with Ann again, below her: from the left once more, and from the bottom.
    s.now.players = [who(1, 'Ann'), who(2, 'Bob')];
    s.now.seats = [{ slot: 1, view: 'main', part: { left: 0, top: 0, width: 1000, height: 248 } }, { slot: 2, view: 'player-2', part: { left: 0, top: 252, width: 1000, height: 248 } }];
    s.layers.updateAnchors(() => false);
    expect(at(2, 'corner')).toBe('left (16px), bottom (8px), translate(0%, 0%)'); // in the frame in which they go
    s.apply({ set: [['x', 6]] });
    expect([at(1, 'corner'), at(2, 'corner'), at(2, 'low')]).toEqual([
      ann[0],
      'left (16px), bottom (8px), translate(0%, 0%)',
      'left calc(25% + 6px), bottom calc(100% + -8px), translate(0%, 100%)',
    ]);
  });

  it('each document looks as it says, whatever the ones in the other parts and over all of them look like', () => {
    const styled = (uiDocumentId: string, css: { color?: string; fontSize?: number }): UiDocument => ({
      uiDocumentId,
      name: uiDocumentId,
      styles: { big: { fontSize: 40 } },
      root: { type: 'panel', children: [{ id: `${uiDocumentId}-own`, type: 'text', text: 'a', css }, { id: `${uiDocumentId}-named`, type: 'text', text: 'b', style: 'big' }] },
    });
    const { apply, container } = screen(['mine'], [styled('mine', { fontSize: 15 }), styled('ours', { color: '#ffdf6b' })]);
    apply({ shown: shown('ours'), players: [1, 2].map((slot) => ({ slot, set: [], shown: shown('mine'), commands: [] })) });
    // The page's stylesheets, one after the other: what each says of a class (a rule's own class is `.name`).
    const sheets = elementsOf(container, (e) => e.tag === 'style').map((e) => new Set((e.textContent ?? '').match(/\.tl-[cs]-[\w-]+/g) ?? []));
    const named = sheets.filter((s) => s.size > 0);
    expect(named).toHaveLength(3); // Ann's, Bob's and everybody's
    const all = named.flatMap((s) => [...s]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('a game with nothing of each player\'s own has no parts, and what hangs in the world is still where one of them sees it', () => {
    const s = screen([]);
    s.apply({ shown: shown('menu', 'hud') });
    expect([s.part(1), s.part(2), s.says('who')]).toEqual([undefined, undefined, { all: 'Ann 9' }]);
    s.layers.updateAnchors((_t, out, view) => (out.splice(0, 4, ...(view === 'player-2' ? [0.75, 0.2, 1, 1] : [0, 0, 0, 0])), true));
    expect(widgetOf(s.container, 'mark').style['left']).toBe('750px');
    // (Its events say who pressed all the same.)
    s.layers.handleEdges({ ...NONE, submit: true, player: 2 });
    expect(s.events).toEqual([expect.objectContaining({ doc: 'menu', name: 'go', player: 2 })]);
  });
});
