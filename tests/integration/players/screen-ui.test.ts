/**
 * What two players at one machine see of the interface: each has a part of the page with their own HUD, and a bag one
 * of them opens is theirs alone, driven by their own buttons while the other plays on. Through the game host, with the
 * simulation in the page and in its worker, on a stand-in page.
 */
import { uiDocumentsForRuntime, type UiDocument } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { El, elementsOf, fakeDom } from '../../../packages/game-host/src/test-dom';
import { MODES } from '../m22-worker/harness';
import { level, start, stepOf, DT, type Any, type Level } from './kit';

/** Counts what they took, opens the bag at a press and closes it when they took something. */
const HERO = `
export default {
  instantiate() { return { taken: 0 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    ctx.ui.set('hud.name', ctx.entityId);
    ctx.ui.set('hud.wide', ctx.ui.view().width);
    if (ctx.input.pressed('jump')) ctx.ui.show('bag');
    const e = ctx.ui.event('take');
    if (e === null) return;
    s.taken += 1;
    ctx.ui.set('hud.has', String(e.value) + s.taken);
    ctx.ui.hide('bag');
  },
};
`;
const LEVEL = `
export default { instantiate() { return {}; }, step(_s, ctx) { if (ctx.phase === 'intent' && ctx.stepIndex === 5) { ctx.ui.show('hud'); ctx.ui.set('hud.has', 'nothing'); } } };
`;
const DOCUMENTS: readonly UiDocument[] = [
  { uiDocumentId: 'hud', name: 'HUD', root: { type: 'panel', children: [{ id: 'line', type: 'text', text: '{hud.name} has {hud.has}, {hud.wide} wide' }] } },
  { uiDocumentId: 'bag', name: 'Bag', perPlayer: true, modal: true, actionMap: 'ui', root: { type: 'panel', children: [{ id: 'sword', type: 'button', text: 'Sword', onClick: { do: 'event', name: 'take', value: 'sword' } }] } },
];
const PLAYERS = { max: 4, start: 2, screen: { mode: 'split' as const } };
/** One picture for both, and nothing in the interface that is one player's alone. */
const SHARED = { players: { ...PLAYERS, screen: { mode: 'shared' as const } }, documents: DOCUMENTS.filter((d) => d.perPlayer !== true) };
const LEFT = { left: 0, top: 0, width: 638, height: 720 };
const RIGHT = { left: 642, top: 0, width: 638, height: 720 };
const NONE = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

function screen({ players, documents }: { readonly players: Any; readonly documents: readonly UiDocument[] } = { players: PLAYERS, documents: DOCUMENTS }) {
  const container = new El('div');
  const maps: unknown[] = [];
  const now = { others: {} as Any, edges: NONE as Any };
  const input = {
    sample: (stepIndex: number) => ({ stepIndex, actions: {}, ...now.others }),
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    sampleUi: () => now.edges,
    markConfirmConsumed: () => undefined,
    setActiveMaps: (names: readonly string[] | null, player?: number) => void maps.push([names, player]),
    dispose: () => undefined,
  };
  const adapter = { renderFrame: () => ({ ok: true }), dispose: () => ({ ok: true }), pictureParts: () => (players.screen.mode === 'split' ? parts : null) };
  const parts = [{ view: 'main', part: LEFT, shown: LEFT }, { view: 'player-2', part: RIGHT, shown: RIGHT }];
  const game: Level = {
    entities: [
      ...level().map((e) => (e.components.controller !== undefined ? { ...e, components: { ...e.components, behavior: { behaviorId: 'hero', values: {} } } } : e)),
      { id: 'watcher', components: { transform: { position: [0, 0, 5], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, behavior: { behaviorId: 'level', values: {} } } },
    ],
    players,
    scripts: { hero: HERO, level: LEVEL },
    snapshot: { uiDocuments: uiDocumentsForRuntime(documents, players) },
    harness: { input, host: { container, document: fakeDom, ui: { documents }, adapter: () => adapter } },
  };
  /** What a player's part shows of a widget (null: nothing). */
  const says = (slot: number, id: string): string | null => {
    const part = elementsOf(container, (e) => e.attrs['data-tl-ui-player'] === String(slot))[0];
    return part === undefined ? null : (elementsOf(part, (e) => e.attrs['data-widget'] === id)[0]?.text() ?? null);
  };
  return { game, now, maps, says, container };
}

describe('the interface of two players at one machine', () => {
  for (const mode of MODES)
    it(`is each one's own, and a bag one opens leaves the other alone (${mode})`, async () => {
      const s = screen();
      const h = await start(mode, s.game);
      let at = 10;
      const until = async (done: () => boolean, what: string): Promise<void> => {
        for (let i = 0; i < 400; i += 1) {
          at += DT;
          await h.tick(at);
          if (done()) return;
        }
        throw new Error(`never: ${what} (at step ${stepOf(h)})`);
      };
      try {
        const lines = (): (string | null)[] => [1, 2].map((slot) => s.says(slot, 'line'));
        await until(() => lines()[1] === 'hero-2 has nothing, 638 wide', 'both have their HUD');
        expect(lines()[0]).toBe('hero-1 has nothing, 638 wide');
        expect(s.maps.filter((m) => (m as Any)[0] !== null)).toEqual([]);

        // The second opens their bag.
        s.now.others = { players: { 2: { actions: { jump: { v: 1, p: 'pressed' } } } } };
        await until(() => s.says(2, 'sword') !== null, 'the bag is open');
        s.now.others = {};
        await until(() => s.maps.length > 0, 'their input follows');
        expect(s.maps.at(-1)).toEqual([['ui'], 2]);
        expect(s.says(1, 'sword')).toBeNull();

        // The first one's button is nothing to it; the second one's is.
        s.now.edges = { ...NONE, submit: true };
        for (let i = 0; i < 6; i += 1) await until(() => true, 'a frame');
        expect(lines()).toEqual(['hero-1 has nothing, 638 wide', 'hero-2 has nothing, 638 wide']);
        s.now.edges = { ...NONE, submit: true, player: 2 };
        await until(() => true, 'a press');
        s.now.edges = NONE;
        await until(() => lines()[1] === 'hero-2 has sword1, 638 wide' && s.says(2, 'sword') === null, 'they took it');
        expect(lines()[0]).toBe('hero-1 has nothing, 638 wide');
        await until(() => (s.maps.at(-1) as Any)[0] === null, 'they play on');
        expect(s.maps.at(-1)).toEqual([null, 2]);

        // They leave, and their part goes.
        expect((h.rt as Any).players.queue({ op: 'leave', slot: 2 })).toBeNull();
        await until(() => (h.rt as Any).players.view().length === 1, 'they left');
        const o = h.host.observe();
        expect(o.ok && o.observation.ui?.players?.map((p) => [p.player, ...p.shown])).toEqual([[1, 'hud']]);
      } finally {
        await h.dispose();
      }
      expect(s.container.children).toEqual([]);
    }, 60_000);

  it('without a part of their own, each one\'s script reads the size of the one view', async () => {
    const wide = async (o?: Parameters<typeof screen>[0]): Promise<unknown[]> => {
      const h = await start('worker', screen(o).game);
      try {
        for (let at = 10; at < 12; at += DT) await h.tick(at);
        return (h.rt as Any).uiView().players.map((p: Any) => p.model.hud.wide);
      } finally {
        await h.dispose();
      }
    };
    expect(await wide()).toEqual([638, 638]);
    expect(await wide(SHARED)).toEqual([1280, 1280]);
  }, 60_000);
});
